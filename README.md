# nort-verify

**Don't take nort's word for it.** This checks a record from nort's [Solana app](https://solana.nortai.xyz) on your own
machine.

> Checking a stock signal instead? See [how to check the answer](https://github.com/nortailab/nort/blob/main/stock-signals.md#check-the-answer).

Every time the Solana app checks a stock token it writes down what it read, what each agent found and what it decided. The record
is hashed, signed, and its fingerprint is written to Solana. This tool re-checks all of that, then **runs the same rules
again** on the logged inputs to see if they give the same answer.

## Use it

Node 22 or newer.

```bash
git clone https://github.com/nortailab/nort-verify && cd nort-verify
npm install

npm run verify -- example-trade-check.json     # a real record, included here
npm run verify -- <run id>                      # any saved record, e.g. cr_1a2b...
```

```
record  cr_b440d444c206b7d2
says    NVDA: Solana needs care: corporate action in progress.
trade   Caution: NVDAx on Solana, buy $10k. Corporate action in progress.

ok    payload_hashes
ok    entry_hashes
ok    chain_links
...
ok    trade_check_recompute
ok    signature
ok    expected_signer

This record checks out (its Solana memo was not checked).
```

That run used `--no-chain`, which skips the Solana lookup. Solana's public endpoint limits how often you can ask. The exit code is 0 when the record checks out, 1 when it doesn't and 2 when it
couldn't be read.

**Where to get a record:** the `run` field of any `check-trade` answer, or `https://nortai.xyz/v1/council/runs/<run id>`.
Keep the ones you care about, because nort stores them for 30 days.

## What it checks

| Check | Catches |
|---|---|
| Payload and entry hashes | Any changed number, reason or verdict |
| Chain links and head hash | Entries added, removed or moved |
| Findings, decisions and trade check, run again | An answer that doesn't follow from its inputs |
| Signature | A record nort didn't sign |
| Solana memo | A record that isn't the one nort wrote on chain |

nort signs with `0xef8fd175165ec752d6EC524D6d2606bf814F7Db7` and pays for its memos from
`A33Ga3DFJJCZE3HRoVFwo7oyravxMPaUp5qxiZinDRo7`. Both are pinned in [verify.ts](verify.ts).

## What it can't tell you

That the source data was right. It proves nort logged these inputs, that they give this answer, and that nothing changed
since. It can't prove CoinGecko or Jupiter had the correct price at that moment.

## In your own code

```ts
import { verifyCouncilRun, checkAnchor, NORT_SIGNER } from "./index.js";

const report = await verifyCouncilRun(run, { expectedSigner: NORT_SIGNER });
const onChain = await checkAnchor(run, { rpcUrl: process.env.SOLANA_RPC_URL });
if (!report.valid || onChain.status !== "confirmed") throw new Error("don't trust this record");
```

The rules nort uses to judge a token are open too: [the four agents](agents.ts), [the verdict](super-agent.ts) and [the trade check](trade-gate.ts).

MIT licensed. Not financial advice.
