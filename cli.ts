// npm run verify -- <record.json | run id> [--no-chain] [--signer 0x…]
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { checkAnchor } from "./anchor.js";
import type { CouncilRun } from "./types.js";
import { NORT_SIGNER, verifyCouncilRun } from "./verify.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "no-chain": { type: "boolean", default: false }, signer: { type: "string", default: NORT_SIGNER } },
});
const target = positionals[0];
if (!target) {
  console.error("Usage: npm run verify -- <record.json | run id> [--no-chain] [--signer 0x…]");
  process.exit(2);
}

async function load(arg: string): Promise<CouncilRun> {
  let body: unknown;
  if (/^cr_[0-9a-f]{16}$/.test(arg)) {
    const res = await fetch(`https://nortai.xyz/v1/council/runs/${arg}`);
    if (!res.ok) throw new Error(`nort has no record ${arg} (HTTP ${res.status})`);
    body = await res.json();
  } else {
    body = JSON.parse(readFileSync(arg, "utf8"));
  }
  // A check-trade answer carries the record in `run`.
  const obj = body as { run?: CouncilRun };
  return obj.run ?? (body as CouncilRun);
}

try {
  const run = await load(target);
  const report = await verifyCouncilRun(run, { expectedSigner: values.signer });
  console.log(`record  ${report.run_id ?? "unknown"}`);
  for (const d of run.decisions ?? []) console.log(`says    ${d.symbol}: ${d.line}`);
  if (run.trade_check) console.log(`trade   ${run.trade_check.line}`);
  console.log("");
  for (const c of report.checks) console.log(`${c.passed ? "ok  " : "FAIL"}  ${c.name}${c.detail ? `: ${c.detail}` : ""}`);

  let anchorBad = false;
  let confirmed = false;
  if (!values["no-chain"]) {
    const a = await checkAnchor(run);
    anchorBad = a.status === "mismatch" || a.status === "failed" || a.status === "missing";
    confirmed = a.status === "confirmed";
    const mark = a.status === "confirmed" ? "ok  " : anchorBad ? "FAIL" : "--  ";
    console.log(`${mark}  solana: ${a.detail}`);
    if (a.explorer_url) console.log(`      ${a.explorer_url}`);
  }
  const good = report.valid && !anchorBad;
  console.log(`\n${good ? `This record checks out${confirmed ? "" : " (its Solana memo was not checked)"}.` : "This record does NOT check out."}`);
  process.exit(good ? 0 : 1);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
