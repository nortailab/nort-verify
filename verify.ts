// Re-checks a nort council record without asking nort. It needs only the record itself:
//   1. every payload hash, entry hash and link (keccak256 over RFC 8785 canonical JSON)
//   2. the EIP-712 signature over the head hash
//   3. the answer: the agents, the verdict and the trade check are run again on the logged inputs
import canonicalizeImport from "canonicalize";
import { keccak256, recoverTypedDataAddress, stringToBytes, type Hex } from "viem";
import { runAgents } from "./agents.js";
import { decide } from "./super-agent.js";
import { gateTrade, type TradeCheck } from "./trade-gate.js";
import {
  COUNCIL_SCHEMA,
  type AgentFinding,
  type CouncilAssetInput,
  type CouncilEntry,
  type CouncilEntryKind,
  type CouncilRun,
  type CouncilRunHeader,
  type SuperDecision,
} from "./types.js";

/** The address nort signs with, and the wallet that pays for its Solana memos. */
export const NORT_SIGNER = "0xef8fd175165ec752d6EC524D6d2606bf814F7Db7";
export const NORT_ANCHOR_PAYER = "A33Ga3DFJJCZE3HRoVFwo7oyravxMPaUp5qxiZinDRo7";

const EIP712_DOMAIN = { name: "NortAI", version: "1", chainId: 4663 } as const;
const hashModelText = (text: string): string => keccak256(stringToBytes(text));

const canonicalize: (input: unknown) => string | undefined =
  typeof canonicalizeImport === "function"
    ? canonicalizeImport
    : (canonicalizeImport as unknown as { default: (input: unknown) => string | undefined }).default;

export function canonicalHash(value: unknown): string {
  const canon = canonicalize(value);
  if (!canon) throw new Error("RFC 8785 canonicalization returned empty output");
  return keccak256(stringToBytes(canon));
}

export const COUNCIL_EIP712_TYPES = {
  CouncilAttestation: [
    { name: "schema", type: "string" },
    { name: "runId", type: "string" },
    { name: "checkedAt", type: "string" },
    { name: "headHash", type: "bytes32" },
  ],
} as const;

export function computeCouncilEntryHash(runId: string, e: Omit<CouncilEntry, "entry_hash" | "payload">): string {
  return canonicalHash({
    schema: COUNCIL_SCHEMA,
    run_id: runId,
    seq: e.seq,
    prev_hash: e.prev_hash,
    kind: e.kind,
    symbol: e.symbol,
    agent: e.agent,
    payload_hash: e.payload_hash,
  });
}

export interface CouncilCheck {
  name: string;
  passed: boolean;
  detail?: string;
}

export interface CouncilVerification {
  valid: boolean;
  run_id: string | null;
  head_hash: string | null;
  signer: string | null;
  checks: CouncilCheck[];
}

/** Re-checks a council record offline: hashes, links, signature, and a full re-run of agents and super agent. */
export async function verifyCouncilRun(run: CouncilRun, opts: { expectedSigner?: string } = {}): Promise<CouncilVerification> {
  const checks: CouncilCheck[] = [];
  const push = (name: string, passed: boolean, detail?: string) => checks.push({ name, passed, ...(detail ? { detail } : {}) });

  if (!run || run.schema !== COUNCIL_SCHEMA || !Array.isArray(run.entries) || run.entries.length === 0) {
    return { valid: false, run_id: null, head_hash: null, signer: null, checks: [{ name: "schema", passed: false, detail: `expected ${COUNCIL_SCHEMA} with entries` }] };
  }

  // 1. Entry hashes and links.
  let prev: string | null = (run.entries[0]?.prev_hash as string | null) ?? null;
  let linksOk = true;
  let payloadsOk = true;
  let entriesOk = true;
  run.entries.forEach((e, i) => {
    if (e.seq !== i || (i > 0 && e.prev_hash !== prev)) linksOk = false;
    if (canonicalHash(e.payload) !== e.payload_hash) payloadsOk = false;
    const { entry_hash, payload: _p, ...rest } = e;
    if (computeCouncilEntryHash(run.run_id, rest) !== entry_hash) entriesOk = false;
    prev = e.entry_hash;
  });
  push("payload_hashes", payloadsOk);
  push("entry_hashes", entriesOk);
  push("chain_links", linksOk);
  push("head_hash", prev === run.head_hash);

  // 2. The top-level findings/decisions/summary match what the record holds.
  const logged = (kind: CouncilEntryKind) => run.entries.filter((e) => e.kind === kind).map((e) => e.payload);
  push("findings_match_record", canonicalHash(logged("agent_finding")) === canonicalHash(run.findings ?? []));
  push("decisions_match_record", canonicalHash(logged("super_decision")) === canonicalHash(run.decisions ?? []));
  const loggedSummary = logged("ai_summary")[0] ?? null;
  push("summary_matches_record", canonicalHash({ s: loggedSummary }) === canonicalHash({ s: run.summary ?? null }));
  if (run.summary) push("summary_text_hash", hashModelText(run.summary.text) === run.summary.text_hash);

  // 3. Re-run the agents and the super agent from the logged inputs.
  const header = logged("run_header")[0] as CouncilRunHeader | undefined;
  if (!header) {
    push("recompute", false, "no run_header entry");
  } else {
    const nowMs = Date.parse(header.checked_at);
    const inputs = logged("agent_inputs") as CouncilAssetInput[];
    let findingsOk = true;
    let decisionsOk = true;
    const loggedFindings = logged("agent_finding") as AgentFinding[];
    const loggedDecisions = logged("super_decision") as SuperDecision[];
    for (const inp of inputs) {
      const recomputed = runAgents(inp, nowMs, header.thresholds);
      const mine = loggedFindings.filter((f) => f.symbol === inp.symbol);
      if (canonicalHash(recomputed) !== canonicalHash(mine)) findingsOk = false;
      const d = loggedDecisions.find((x) => x.symbol === inp.symbol);
      if (!d || canonicalHash(decide(inp.symbol, recomputed, inp.venues ?? [])) !== canonicalHash(d)) decisionsOk = false;
    }
    push("findings_recompute", findingsOk, findingsOk ? undefined : "an agent finding differs from a re-run over the logged inputs");
    push("decisions_recompute", decisionsOk, decisionsOk ? undefined : "a super agent decision differs from a re-run over the findings");
    push("header_matches_run", header.run_id === run.run_id && header.checked_at === run.checked_at);

    // A pre-trade check: re-run the guardrail over the same input and findings.
    const loggedTrade = (logged("trade_check")[0] ?? null) as TradeCheck | null;
    if (header.trade || loggedTrade || run.trade_check) {
      push("trade_check_matches_record", canonicalHash({ t: loggedTrade }) === canonicalHash({ t: run.trade_check ?? null }));
      const inp = inputs.find((i) => i.symbol === header.trade?.symbol);
      const sym = header.trade?.symbol;
      const recomputed = header.trade
        ? gateTrade(
            header.trade,
            inp,
            inp ? runAgents(inp, nowMs, header.thresholds) : [],
            loggedDecisions.find((d) => d.symbol === sym),
            header.trade_quote ?? null,
          )
        : null;
      const same = recomputed !== null && canonicalHash(recomputed) === canonicalHash(loggedTrade);
      push("trade_check_recompute", same, same ? undefined : "the guardrail's answer differs from a re-run over the logged inputs");
    }
  }

  // 4. Signature over the head hash.
  let signer: string | null = null;
  if (run.signature) {
    try {
      signer = await recoverTypedDataAddress({
        domain: EIP712_DOMAIN,
        types: COUNCIL_EIP712_TYPES,
        primaryType: "CouncilAttestation",
        message: { schema: COUNCIL_SCHEMA, runId: run.run_id, checkedAt: run.checked_at, headHash: run.head_hash as Hex },
        signature: run.signature.signature as Hex,
      });
      push("signature", signer.toLowerCase() === run.signature.signer.toLowerCase());
    } catch (err) {
      push("signature", false, err instanceof Error ? err.message : String(err));
    }
    if (opts.expectedSigner) push("expected_signer", (signer ?? "").toLowerCase() === opts.expectedSigner.toLowerCase());
  } else {
    push("signature", false, "record is unsigned");
  }

  return { valid: checks.every((c) => c.passed), run_id: run.run_id, head_hash: run.head_hash, signer, checks };
}
