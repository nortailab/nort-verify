// The super agent: weighs the four agents' findings into one decision per chain and one plain sentence
// per ticker. The decision itself is deterministic (anyone can recompute it from the logged findings);
// the optional AI summary is written on top of it by a swappable model and hashed into the record.
import { worstTone } from "./agents.js";
import {
  COUNCIL_RULES_VERSION,
  VENUE_LABEL,
  type AgentFinding,
  type FindingTone,
  type SuperDecision,
  type Venue,
  type VenueDecision,
  type VenueStatus,
} from "./types.js";

const STATUS_FROM_TONE: Record<Exclude<FindingTone, "no_data">, VenueStatus> = { clear: "pass", caution: "care", problem: "fail" };

function decideVenue(findings: AgentFinding[], venue: Venue): VenueDecision {
  const own = findings.filter((f) => f.venue === venue);
  const price = own.find((f) => f.agent === "price");
  if (!price || (price.tone === "no_data" && price.headline === "not listed on CoinGecko")) {
    return { venue, status: "unlisted", reasons: ["not listed on CoinGecko"] };
  }
  const relevant = findings.filter((f) => f.venue === venue || f.venue === "both");
  // A check that could not run is a caution: the super agent never calls something clear that wasn't checked.
  const tones = relevant.map((f) => (f.tone === "no_data" ? "caution" : f.tone));
  const worst = worstTone(tones);
  const status = worst === "no_data" ? "care" : STATUS_FROM_TONE[worst];
  const reasons =
    status === "pass"
      ? []
      : relevant
          .filter((f) => (f.tone === "no_data" ? "caution" : f.tone) === worst)
          .map((f) => f.headline)
          .filter((h, i, all) => all.indexOf(h) === i)
          .slice(0, 2);
  return { venue, status, reasons };
}

function phrase(d: VenueDecision): string {
  const label = VENUE_LABEL[d.venue];
  switch (d.status) {
    case "pass":
      return `${label} checks out`;
    case "care":
      return `${label} needs care: ${d.reasons.join(", ")}`;
    case "fail":
      return `${label} fails checks: ${d.reasons.join(", ")}`;
    case "unlisted":
      return `${label} not listed`;
  }
}

/** Deterministic decision for one ticker from its findings. */
export function decide(symbol: string, findings: AgentFinding[], checked: readonly Venue[]): SuperDecision {
  const mine = findings.filter((f) => f.symbol === symbol);
  const venues = checked.map((v) => decideVenue(mine, v));
  const listed = venues.filter((v) => v.status !== "unlisted");
  const rank: Record<VenueStatus, number> = { unlisted: -1, pass: 0, care: 1, fail: 2 };
  const worst = listed.reduce<VenueStatus>((acc, v) => (rank[v.status] > rank[acc] ? v.status : acc), "unlisted");
  const tone: SuperDecision["tone"] = worst === "unlisted" ? "unavailable" : worst === "pass" ? "clear" : worst === "care" ? "caution" : "problem";
  const line =
    listed.length === 0
      ? `${symbol} has no stock token listed on CoinGecko on ${checked.map((v) => VENUE_LABEL[v]).join(" or ")}.`
      : `${venues.map(phrase).join("; ")}.`;
  return { symbol, tone, line, venues, rules_version: COUNCIL_RULES_VERSION };
}

export const SUPER_AGENT_SYSTEM_PROMPT = `You are the super agent of a stock token council. Four agents (price, peg, liquidity, market) checked tokenized stocks on Solana (xStocks) and, when asked, Robinhood Chain, and a deterministic rule already decided each chain's status.
Write the council's summary for a developer or trader in plain English.
Strict rules:
- Use ONLY the decisions and findings in the JSON input. Never invent prices, percentages or times.
- Lead with the tokens that fail or need care, and say which chain and why. Then name the ones that check out in one sentence.
- Never recommend buying, selling or holding anything, and never say a token is safe.
- 3 to 5 short sentences, no lists, no headings.`;

/** The exact user prompt the super agent sends; logged via its hash so the summary's input can be checked. */
export function superAgentPrompt(decisions: SuperDecision[], findings: AgentFinding[]): string {
  const compact = {
    decisions: decisions.map((d) => ({ symbol: d.symbol, line: d.line, venues: d.venues })),
    findings: findings
      .filter((f) => f.tone !== "clear")
      .map((f) => ({ agent: f.agent, symbol: f.symbol, venue: f.venue, tone: f.tone, headline: f.headline })),
  };
  return `Summarize this council run:\n${JSON.stringify(compact)}`;
}
