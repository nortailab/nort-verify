import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAnchor, memoFor, NORT_ANCHOR_PAYER, NORT_SIGNER, verifyCouncilRun, type CouncilRun } from "./index.js";

const load = (name: string): CouncilRun => JSON.parse(readFileSync(new URL(`./example-${name}`, import.meta.url), "utf8")) as CouncilRun;
const failed = async (run: CouncilRun) => (await verifyCouncilRun(run, { expectedSigner: NORT_SIGNER })).checks.filter((c) => !c.passed).map((c) => c.name);

test("real nort records check out", async () => {
  assert.deepEqual(await failed(load("council-run.json")), []);
  assert.deepEqual(await failed(load("trade-check.json")), []);
});

test("a changed verdict is caught", async () => {
  const run = load("trade-check.json");
  run.trade_check!.action = "allow";
  run.entries.find((e) => e.kind === "trade_check")!.payload = run.trade_check!;
  const names = await failed(run);
  assert.ok(names.includes("payload_hashes"));
  assert.ok(names.includes("trade_check_recompute"));
});

test("a changed input is caught", async () => {
  const run = load("council-run.json");
  const input = run.entries.find((e) => e.kind === "agent_inputs")!.payload as { solana: { price_usd: number } };
  input.solana.price_usd *= 2;
  assert.ok((await failed(run)).includes("payload_hashes"));
});

test("a removed entry is caught", async () => {
  const run = load("council-run.json");
  run.entries.splice(3, 1);
  assert.ok((await failed(run)).includes("chain_links"));
});

test("a record signed by someone else is caught", async () => {
  const report = await verifyCouncilRun(load("council-run.json"), { expectedSigner: "0x0000000000000000000000000000000000000001" });
  assert.equal(report.valid, false);
});

test("the Solana memo must name this record and be paid by nort", async () => {
  const run = load("trade-check.json");
  const rpc = (memo: string, payer = NORT_ANCHOR_PAYER) =>
    (async () =>
      Response.json({
        result: {
          slot: 1,
          meta: { err: null },
          transaction: { message: { accountKeys: [{ pubkey: payer }], instructions: [{ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: memo }] } },
        },
      })) as unknown as typeof fetch;
  assert.equal((await checkAnchor(run, { fetch: rpc(memoFor(run)) })).status, "confirmed");
  assert.equal((await checkAnchor(run, { fetch: rpc("something else") })).status, "mismatch");
  assert.equal((await checkAnchor(run, { fetch: rpc(memoFor(run), "someone") })).status, "mismatch");
});
