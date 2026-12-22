// The four council agents. Each is a pure, deterministic function of the logged inputs and the run's
// checked_at time, so anyone holding a council record can re-run them and get the same findings.
// No agent gives financial advice: they report what the data shows and how sure they can be.
import { assetClass, PRIVATE_COMPANIES } from "./asset-class.js";
import {
  VENUE_LABEL,
  type AgentFinding,
  type CouncilAssetInput,
  type CouncilThresholds,
  type FindingTone,
  type Venue,
  type VenueQuote,
} from "./types.js";

const TONE_RANK: Record<FindingTone, number> = { no_data: -1, clear: 0, caution: 1, problem: 2 };

export function worstTone(tones: FindingTone[]): FindingTone {
  let worst: FindingTone = "no_data";
  for (const t of tones) if (TONE_RANK[t] > TONE_RANK[worst]) worst = t;
  return worst;
}

/** Rounds to keep logged numbers stable and readable (2 dp for USD, whole bps). */
const usd = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
const bpsOf = (a: number, b: number) => Math.round(((a - b) / b) * 10_000);
const pct = (bps: number) => `${(Math.abs(bps) / 100).toFixed(2)}%`;

export function formatUsdShort(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${Math.round(n / 1e3)}k`;
  return `$${Math.round(n)}`;
}

function formatAge(sec: number): string {
  if (sec < 120) return `${Math.round(sec)} s`;
  if (sec < 7200) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 86_400)} days`;
}

function finding(
  agent: AgentFinding["agent"],
  symbol: string,
  venue: AgentFinding["venue"],
  tone: FindingTone,
  headline: string,
  reasoning: string[],
  data: AgentFinding["data"],
  inputs: (string | null | undefined)[],
): AgentFinding {
  return { agent, symbol, venue, tone, headline, reasoning, data, inputs: inputs.filter((s): s is string => Boolean(s)) };
}

function notListed(agent: AgentFinding["agent"], symbol: string, venue: Venue): AgentFinding {
  return finding(agent, symbol, venue, "no_data", "not listed on CoinGecko", [
    `CoinGecko lists no ${symbol} stock token on ${VENUE_LABEL[venue]}, so there is nothing to check there.`,
  ], {}, []);
}

/** Robinhood Chain price converted to USD per share, so it can sit next to a 1:1 xStock. */
function perShare(q: VenueQuote, multiplier: number | null): number | null {
  if (q.price_usd === null) return null;
  if (q.venue === "solana") return q.price_usd;
  return multiplier && multiplier > 0 ? q.price_usd / multiplier : q.price_usd;
}

// ─── Price agent ────────────────────────────────────────────────────────────────────────────────────
// Is there a price on each chain, how old is it, and do the two chains agree?
export function priceAgent(input: CouncilAssetInput, nowMs: number, t: CouncilThresholds): AgentFinding[] {
  const out: AgentFinding[] = [];
  for (const venue of input.venues) {
    const q = input[venue];
    if (!q) {
      out.push(notListed("price", input.symbol, venue));
      continue;
    }
    if (q.price_usd === null) {
      out.push(finding("price", input.symbol, venue, "problem", "no price", [
        `CoinGecko lists ${q.symbol.toUpperCase()} on ${VENUE_LABEL[venue]} but returned no USD price.`,
      ], { price_usd: null }, [q.source_id]));
      continue;
    }
    const updated = q.onchain?.last_trade_at ?? q.last_updated;
    const updatedMs = updated ? Date.parse(updated) : NaN;
    if (!Number.isFinite(updatedMs)) {
      out.push(finding("price", input.symbol, venue, "caution", "price age unknown", [
        `${VENUE_LABEL[venue]} price is $${usd(q.price_usd)}, but CoinGecko gave no update time.`,
      ], { price_usd: usd(q.price_usd), age_sec: null }, [q.source_id, q.onchain?.source_id]));
      continue;
    }
    const ageSec = Math.max(0, Math.round((nowMs - updatedMs) / 1000));
    const tone: FindingTone = ageSec > t.priceStaleAgeSec ? "problem" : ageSec > t.priceCautionAgeSec ? "caution" : "clear";
    const headline = tone === "clear" ? "price fresh" : tone === "caution" ? `price ${formatAge(ageSec)} old` : `price stale (${formatAge(ageSec)} old)`;
    out.push(finding("price", input.symbol, venue, tone, headline, [
      `${VENUE_LABEL[venue]} price is $${usd(q.price_usd)}, last updated ${formatAge(ageSec)} before this check.`,
      tone === "clear"
        ? `That is within the ${formatAge(t.priceCautionAgeSec)} freshness window.`
        : `That is past the ${formatAge(tone === "problem" ? t.priceStaleAgeSec : t.priceCautionAgeSec)} limit.`,
    ], { price_usd: usd(q.price_usd), updated_at: updated, age_sec: ageSec }, [q.source_id, q.onchain?.source_id]));
  }

  // Cross-chain agreement, compared per share (only when both chains are checked).
  const both = input.venues.includes("solana") && input.venues.includes("robinhood_chain");
  const sol = both ? input.solana : null;
  const rh = both ? input.robinhood_chain : null;
  const mult = input.reference?.multiplier ?? null;
  if (sol && rh && sol.price_usd !== null && rh.price_usd !== null) {
    const solShare = perShare(sol, mult) as number;
    const rhShare = perShare(rh, mult) as number;
    const gap = bpsOf(solShare, rhShare);
    const abs = Math.abs(gap);
    const tone: FindingTone = abs >= t.crossChainProblemBps ? "problem" : abs >= t.crossChainCautionBps ? "caution" : "clear";
    const headline = tone === "clear" ? `chains agree within ${pct(gap)}` : `chains ${pct(gap)} apart`;
    out.push(finding("price", input.symbol, "both", tone, headline, [
      `Per share, Solana is $${usd(solShare)} and Robinhood Chain is $${usd(rhShare)}${mult ? ` (token price divided by its ${mult} multiplier)` : " (no multiplier known, so 1 token is treated as 1 share)"}.`,
      `Solana is ${gap >= 0 ? "above" : "below"} Robinhood Chain by ${pct(gap)}.`,
    ], { solana_per_share_usd: usd(solShare), robinhood_per_share_usd: usd(rhShare), gap_bps: gap, multiplier: mult }, [
      sol.source_id,
      rh.source_id,
      input.reference?.source_id,
    ]));
  }
  return out;
}

// ─── Peg agent ──────────────────────────────────────────────────────────────────────────────────────
// How far does each chain's token trade from the real stock that nortAI proves?
export function pegAgent(input: CouncilAssetInput, _nowMs: number, t: CouncilThresholds): AgentFinding[] {
  const out: AgentFinding[] = [];
  const ref = input.reference;
  const marketOpen = ref ? ["regular", "pre_market", "after_hours"].includes(ref.session) : false;
  const isPrivate = assetClass(input.symbol) === "private";
  for (const venue of input.venues) {
    const q = input[venue];
    if (!q) {
      out.push(notListed("peg", input.symbol, venue));
      continue;
    }
    if (isPrivate) {
      // A private company has no public share price, so there is nothing to measure the token against.
      out.push(finding("peg", input.symbol, venue, "caution", "price set only by trading", [
        `${PRIVATE_COMPANIES[input.symbol]} is a private company, so there is no public share price to compare the token with.`,
        "The token's price comes only from people trading it, and can move far from what the company is worth.",
      ], { asset_class: "private", token_price_usd: usd(q.price_usd) }, [q.source_id]));
      continue;
    }
    if (!ref || ref.share_price_usd === null) {
      out.push(finding("peg", input.symbol, venue, "no_data", "no stock reference", [
        `nortAI had no proven ${input.symbol} stock price for this check, so the peg can't be measured.`,
      ], {}, [q.source_id, ref?.source_id]));
      continue;
    }
    if (q.price_usd === null) {
      out.push(finding("peg", input.symbol, venue, "no_data", "no token price", [
        `There is no ${VENUE_LABEL[venue]} price to compare with the stock.`,
      ], {}, [q.source_id, ref.source_id]));
      continue;
    }
    const target = venue === "solana" ? ref.share_price_usd : ref.token_price_usd ?? ref.share_price_usd * (ref.multiplier ?? 1);
    const gap = bpsOf(q.price_usd, target);
    const abs = Math.abs(gap);
    let tone: FindingTone = abs >= t.pegProblemBps ? "problem" : abs >= t.pegCautionBps ? "caution" : "clear";
    const reasoning = [
      venue === "solana"
        ? `The xStock trades at $${usd(q.price_usd)} and one ${input.symbol} share is $${usd(ref.share_price_usd)} in nortAI's signed proof (1 token compared to 1 share).`
        : `The Robinhood Chain token trades at $${usd(q.price_usd)} and its proven value is $${usd(target)} per token (share price times multiplier).`,
      `That is ${pct(gap)} ${gap >= 0 ? "above" : "below"} the stock.`,
    ];
    if (!marketOpen && tone === "problem") {
      tone = "caution";
      reasoning.push(`The stock market is ${ref.session.replace("_", " ")}, so the stock price is not moving and some gap is expected; this is a caution, not a failure.`);
    }
    const headline = tone === "clear" ? `on peg (${pct(gap)})` : `${pct(gap)} ${gap >= 0 ? "over" : "under"} the stock`;
    out.push(finding("peg", input.symbol, venue, tone, headline, reasoning, {
      token_price_usd: usd(q.price_usd),
      reference_usd: usd(target),
      gap_bps: gap,
      market_open: marketOpen,
    }, [q.source_id, ref.source_id]));
  }
  return out;
}

// ─── Liquidity agent ────────────────────────────────────────────────────────────────────────────────
// Is there enough trading and pool depth for the price to mean something?
export function liquidityAgent(input: CouncilAssetInput, _nowMs: number, t: CouncilThresholds): AgentFinding[] {
  const out: AgentFinding[] = [];
  for (const venue of input.venues) {
    const q = input[venue];
    if (!q) {
      out.push(notListed("liquidity", input.symbol, venue));
      continue;
    }
    const reserve = q.onchain?.total_reserve_usd ?? null;
    const volume = q.onchain?.volume_24h_usd ?? q.volume_24h_usd;
    const tones: { tone: FindingTone; text: string }[] = [];
    const reasoning: string[] = [];
    if (reserve !== null) {
      const tone: FindingTone = reserve < t.reserveProblemUsd ? "problem" : reserve < t.reserveCautionUsd ? "caution" : "clear";
      tones.push({ tone, text: tone === "clear" ? `${formatUsdShort(reserve)} in pools` : `thin pools (${formatUsdShort(reserve)})` });
      reasoning.push(`On-chain pools hold ${formatUsdShort(reserve)} in total.`);
    } else {
      reasoning.push(
        venue === "solana"
          ? "CoinGecko gave no on-chain pool total for this token, so only trading volume is checked."
          : "Pool depth isn't read for Robinhood Chain yet, so only trading volume is checked.",
      );
    }
    if (volume !== null) {
      const tone: FindingTone = volume < t.volumeProblemUsd ? "problem" : volume < t.volumeCautionUsd ? "caution" : "clear";
      tones.push({ tone, text: tone === "clear" ? `${formatUsdShort(volume)} traded in 24h` : `low volume (${formatUsdShort(volume)} in 24h)` });
      reasoning.push(`${formatUsdShort(volume)} traded in the last 24 hours.`);
    }
    if (tones.length === 0) {
      out.push(finding("liquidity", input.symbol, venue, "no_data", "no volume or pool data", reasoning, {}, [q.source_id, q.onchain?.source_id]));
      continue;
    }
    const tone = worstTone(tones.map((x) => x.tone));
    const headline = tone === "clear" ? tones.map((x) => x.text).join(", ") : tones.filter((x) => x.tone === tone).map((x) => x.text).join(", ");
    reasoning.push(
      tone === "clear"
        ? "That is deep enough for the quoted price to hold for ordinary trade sizes."
        : "Thin markets are where long-tail prices drift, so treat the quoted price with care.",
    );
    out.push(finding("liquidity", input.symbol, venue, tone, headline, reasoning, {
      total_reserve_usd: usd(reserve),
      volume_24h_usd: usd(volume),
    }, [q.source_id, q.onchain?.source_id]));
  }
  return out;
}

// ─── Market agent ───────────────────────────────────────────────────────────────────────────────────
// Is the real stock market open, is trading halted, and is a split or dividend pending? Reuses nortAI's
// signed signals through the plain verdict line, so it never says more than those signals show.
export function marketAgent(input: CouncilAssetInput): AgentFinding[] {
  if (assetClass(input.symbol) === "private") {
    return [finding("market", input.symbol, "both", "caution", "private company, no public stock", [
      `${PRIVATE_COMPANIES[input.symbol]} isn't listed on a stock exchange, so there are no market hours, halts or public filings to check.`,
      "Treat this token as a bet on the company's private value, with no public market to keep its price in line.",
    ], { asset_class: "private" }, [])];
  }
  const ref = input.reference;
  if (!ref) {
    return [finding("market", input.symbol, "both", "no_data", "market not checked", [
      `nortAI could not build a signed ${input.symbol} evidence package for this check, so market hours, halts and corporate actions are unknown.`,
    ], {}, [])];
  }
  if (ref.trading_halt === true) {
    return [finding("market", input.symbol, "both", "problem", "trading halted", [
      `Robinhood reports a trading halt on ${input.symbol}.`,
    ], { session: ref.session, trading_halt: true }, [ref.source_id])];
  }
  const parts = ref.verdict.parts.filter((p) => p.topic === "market" || p.topic === "corporate_action" || p.topic === "identity");
  const tone = worstTone(parts.map((p) => p.tone));
  const effective: FindingTone = parts.length === 0 ? "caution" : tone === "no_data" ? "clear" : tone;
  const headline =
    parts.length === 0
      ? "market state unclear"
      : effective === "clear"
        ? parts.map((p) => p.text).join(", ")
        : parts.filter((p) => p.tone === effective).map((p) => p.text).join(", ");
  return [finding("market", input.symbol, "both", effective, headline, [
    `nortAI's signed ${input.symbol} proof reads: "${ref.verdict.line}"`,
    `Robinhood's session clock says ${ref.session.replace("_", " ")}.`,
  ], { session: ref.session, trading_halt: ref.trading_halt, proof_verdict: ref.verdict.line }, [ref.source_id])];
}

/** Runs every agent for one ticker, in a fixed order. */
export function runAgents(input: CouncilAssetInput, nowMs: number, t: CouncilThresholds): AgentFinding[] {
  return [...priceAgent(input, nowMs, t), ...pegAgent(input, nowMs, t), ...liquidityAgent(input, nowMs, t), ...marketAgent(input)];
}
