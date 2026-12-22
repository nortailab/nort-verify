// The pre-trade guardrail: another agent says what it wants to do ("buy $500 of NVDAx on Solana") and gets
// back allow, caution or block, with the reasons. It reads the council's findings for the token and adds one
// check of its own: how far a trade of that size would move the pool's price.
//
// It's a pure function of the logged inputs and findings, so a verifier recomputes it like any other agent,
// and the answer is sealed in the run's signed record (entry kind "trade_check").
import type { TradeQuote } from "./jupiter.js";
import type { AgentFinding, AgentName, CouncilAssetInput, FindingTone, SuperDecision } from "./types.js";

export const TRADE_GATE_RULES_VERSION = "trade-gate@1.1.0";

export type TradeSide = "buy" | "sell";
export type TradeAction = "allow" | "caution" | "block";

export interface TradeIntent {
  symbol: string;
  side: TradeSide;
  amount_usd: number;
  venue: "solana";
}

export const TRADE_GATE_THRESHOLDS = {
  /** Estimated price impact (%) that needs care / that blocks the trade. */
  impactCautionPct: 1,
  impactBlockPct: 3,
  /** A trade bigger than this share of a day's volume (%) needs care. */
  volumeShareCautionPct: 25,
} as const;

export const MIN_TRADE_USD = 1;
export const MAX_TRADE_USD = 10_000_000;
const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;

export interface TradeReason {
  /** The agent whose finding this is, or "size" for the guardrail's own price-impact check. */
  source: AgentName | "size";
  tone: FindingTone;
  text: string;
}

export interface TradeCheck {
  rules_version: typeof TRADE_GATE_RULES_VERSION;
  intent: TradeIntent;
  action: TradeAction;
  /** One plain sentence, e.g. "Block: TSLAx on Solana: thin pools ($42k); about 4.1% price impact." */
  line: string;
  reasons: TradeReason[];
  estimate: {
    quoted_price_usd: number | null;
    token_amount: number | null;
    pool_reserve_usd: number | null;
    /** Price impact for this trade: Jupiter's quote when there is one, else a pool-depth estimate. */
    price_impact_pct: number | null;
    price_impact_source: "jupiter" | "pool_estimate" | null;
    /** The pools Jupiter's route goes through. */
    route: string[];
    share_of_24h_volume_pct: number | null;
  };
}

/** Checks and tidies a trade request from an agent or a form. */
export function normaliseTradeIntent(raw: unknown): { ok: true; intent: TradeIntent } | { ok: false; message: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const symbol = String(o.symbol ?? "")
    .trim()
    .toUpperCase()
    .replace(/^\$/, "");
  // Accept the token's own symbol too (NVDAx -> NVDA), but never strip the X of a ticker that is just "X".
  const ticker = symbol.length > 1 && symbol.endsWith("X") && /x$/.test(String(o.symbol ?? "").trim()) ? symbol.slice(0, -1) : symbol;
  if (!TICKER_RE.test(ticker)) return { ok: false, message: "symbol must be a stock ticker, e.g. NVDA (or the token, NVDAx)." };
  const side = String(o.side ?? "buy").toLowerCase();
  if (side !== "buy" && side !== "sell") return { ok: false, message: 'side must be "buy" or "sell".' };
  const amount = typeof o.amount_usd === "number" ? o.amount_usd : Number(o.amount_usd);
  if (!Number.isFinite(amount) || amount < MIN_TRADE_USD || amount > MAX_TRADE_USD) {
    return { ok: false, message: `amount_usd must be a number from ${MIN_TRADE_USD} to ${MAX_TRADE_USD}.` };
  }
  const venue = String(o.venue ?? "solana").toLowerCase();
  if (venue !== "solana") return { ok: false, message: 'venue must be "solana".' };
  return { ok: true, intent: { symbol: ticker, side, amount_usd: Math.round(amount * 100) / 100, venue: "solana" } };
}

const RANK: Record<FindingTone, number> = { clear: 0, no_data: 1, caution: 1, problem: 2 };

function round(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

function usd(n: number): string {
  if (n >= 1e6) return `$${round(n / 1e6, 1)}M`;
  if (n >= 1e3) return `$${round(n / 1e3, 1)}k`;
  return `$${round(n, 2)}`;
}

function capitalise(text: string): string {
  return text ? text[0]!.toUpperCase() + text.slice(1) : text;
}

/** Answers one trade request from the council's logged input and findings for that token. */
export function gateTrade(
  intent: TradeIntent,
  input: CouncilAssetInput | undefined,
  findings: AgentFinding[],
  decision: SuperDecision | undefined,
  quote: TradeQuote | null = null,
): TradeCheck {
  const t = TRADE_GATE_THRESHOLDS;
  const token = `${intent.symbol}x`;
  const q = input?.solana ?? null;
  const reasons: TradeReason[] = [];

  const price = q?.onchain?.price_usd ?? q?.price_usd ?? null;
  const reserve = q?.onchain?.total_reserve_usd ?? null;
  const volume = q?.onchain?.volume_24h_usd ?? q?.volume_24h_usd ?? null;
  // One constant-product pool holds about half its value on each side; a trade of S against a side of R/2
  // moves the price by roughly S / (R/2 + S). Real pools differ, so this is a conservative estimate.
  const estimated = reserve !== null && reserve > 0 ? round((intent.amount_usd / (reserve / 2 + intent.amount_usd)) * 100, 2) : null;
  const jup = quote?.ok ? quote : null;
  const impact = jup ? jup.price_impact_pct : estimated;
  const impactSource = jup ? ("jupiter" as const) : estimated !== null ? ("pool_estimate" as const) : null;
  const share = volume !== null && volume > 0 ? round((intent.amount_usd / volume) * 100, 1) : null;
  const estimate = {
    quoted_price_usd: price,
    token_amount: price ? round(intent.amount_usd / price, 6) : null,
    pool_reserve_usd: reserve,
    price_impact_pct: impact,
    price_impact_source: impactSource,
    route: jup?.route ?? [],
    share_of_24h_volume_pct: share,
  };

  if (!q) {
    reasons.push({ source: "price", tone: "problem", text: `${token} isn't listed on Solana` });
  } else {
    for (const f of findings) {
      if (f.symbol !== intent.symbol || (f.venue !== "solana" && f.venue !== "both")) continue;
      reasons.push({ source: f.agent, tone: f.tone, text: f.headline });
    }
    if (impact === null) {
      reasons.push({ source: "size", tone: "caution", text: "pool depth unknown, so the trade's price impact can't be estimated" });
    } else {
      const tone: FindingTone = impact >= t.impactBlockPct ? "problem" : impact >= t.impactCautionPct ? "caution" : "clear";
      const how = jup ? ` on Jupiter's best route${jup.route.length ? ` (${jup.route.join(", ")})` : ""}` : " (estimated from pool depth)";
      reasons.push({ source: "size", tone, text: `about ${impact}% price impact for ${usd(intent.amount_usd)}${how}` });
    }
    if (share !== null && share >= t.volumeShareCautionPct) {
      reasons.push({ source: "size", tone: "caution", text: `${share}% of a day's volume in one trade` });
    }
  }

  const worst = reasons.reduce<FindingTone>((w, r) => (RANK[r.tone] > RANK[w] ? r.tone : w), "clear");
  const action: TradeAction = worst === "problem" ? "block" : worst === "clear" ? "allow" : "caution";
  const verb = intent.side === "buy" ? "buy" : "sell";
  const lead = `${token} on Solana, ${verb} ${usd(intent.amount_usd)}`;
  const flagged = reasons.filter((r) => (action === "block" ? r.tone === "problem" : r.tone === "caution" || r.tone === "no_data")).map((r) => (r.tone === "no_data" ? `${r.source} agent: ${r.text}` : r.text));
  const line =
    action === "allow"
      ? `Allow: ${lead}. ${decision?.line ?? "Every check passes."}${impact !== null ? ` About ${impact}% price impact.` : ""}`
      : `${action === "block" ? "Block" : "Caution"}: ${lead}. ${capitalise(flagged.join("; "))}.`;

  return { rules_version: TRADE_GATE_RULES_VERSION, intent, action, line, reasons, estimate };
}
