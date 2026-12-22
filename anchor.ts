// Reads a record's memo back from Solana and compares it with the record.
import { NORT_ANCHOR_PAYER } from "./verify.js";
import type { CouncilRun } from "./types.js";

const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const RPC = { "mainnet-beta": "https://api.mainnet-beta.solana.com", devnet: "https://api.devnet.solana.com" } as const;

export type AnchorStatus = "confirmed" | "mismatch" | "failed" | "missing" | "unreachable" | "none";
export interface AnchorResult {
  status: AnchorStatus;
  detail: string;
  explorer_url: string | null;
}

interface ParsedTx {
  slot: number;
  meta: { err: unknown } | null;
  transaction: {
    message: {
      accountKeys: ({ pubkey: string } | string)[];
      instructions: { programId?: string; parsed?: unknown }[];
    };
  };
}

export const memoFor = (run: Pick<CouncilRun, "run_id" | "head_hash">): string => `nortai:council:v1 run=${run.run_id} head=${run.head_hash}`;

/** `rpcUrl` defaults to Solana's public endpoint, which limits how often you can ask. */
export async function checkAnchor(run: CouncilRun, opts: { rpcUrl?: string; payer?: string; fetch?: typeof fetch } = {}): Promise<AnchorResult> {
  const anchor = run.anchor;
  if (!anchor) return { status: "none", detail: "this record has no Solana memo", explorer_url: null };
  const explorer_url = anchor.explorer_url;
  let tx: ParsedTx | null;
  try {
    const res = await (opts.fetch ?? fetch)(opts.rpcUrl ?? RPC[anchor.cluster], {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: [anchor.tx_signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { result?: ParsedTx | null; error?: { message?: string } };
    if (body.error) throw new Error(body.error.message ?? "RPC error");
    tx = body.result ?? null;
  } catch (err) {
    return { status: "unreachable", detail: `couldn't ask Solana: ${err instanceof Error ? err.message : String(err)}`, explorer_url };
  }
  if (!tx) return { status: "missing", detail: "Solana has no such transaction", explorer_url };
  if (tx.meta?.err) return { status: "failed", detail: "the transaction failed on Solana", explorer_url };
  const first = tx.transaction.message.accountKeys[0];
  const paidBy = typeof first === "string" ? first : first?.pubkey;
  if (paidBy !== (opts.payer ?? NORT_ANCHOR_PAYER)) return { status: "mismatch", detail: `paid by ${paidBy}, not nort's wallet`, explorer_url };
  const memos = tx.transaction.message.instructions.filter((ix) => ix.programId === MEMO_PROGRAM_ID).map((ix) => ix.parsed);
  if (!memos.includes(memoFor(run))) return { status: "mismatch", detail: "the memo on Solana names a different record", explorer_url };
  return { status: "confirmed", detail: `the memo matches, slot ${tx.slot}`, explorer_url };
}
