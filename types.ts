// Shared types for the stock token council: four small agents that each check one thing about a stock
// token on Solana (xStocks) and Robinhood Chain, and a super agent that turns their findings into one
// plain verdict. Every input, finding and decision is logged in a hash-linked, signed record (record.ts).
import type { Verdict } from "./verdict.js";
import type { TradeQuote } from "./jupiter.js";
import type { TradeCheck, TradeIntent } from "./trade-gate.js";

export const COUNCIL_SCHEMA = "nortai/stock-token-council@0.1";
export const COUNCIL_RULES_VERSION = "council-rules@1.0.0";

export type Venue = "solana" | "robinhood_chain";
export const VENUES: readonly Venue[] = ["solana", "robinhood_chain"];
export const VENUE_LABEL: Record<Venue, string> = { solana: "Solana", robinhood_chain: "Robinhood Chain" };

export type AgentName = "price" | "peg" | "liquidity" | "market";
export const AGENTS: readonly AgentName[] = ["price", "peg", "liquidity", "market"];

export type FindingTone = "clear" | "caution" | "problem" | "no_data";

export interface OnchainQuote {
  address: string;
  price_usd: number | null;
  volume_24h_usd: number | null;
  total_reserve_usd: number | null;
  last_trade_at: string | null;
  source_id: string;
}

/** One stock token's CoinGecko market data on one chain. */
export interface VenueQuote {
  venue: Venue;
  coin_id: string;
  symbol: string;
  name: string;
  price_usd: number | null;
  volume_24h_usd: number | null;
  market_cap_usd: number | null;
  change_24h_pct: number | null;
  last_updated: string | null;
  source_id: string;
  onchain: OnchainQuote | null;
}

/** The real-stock reference nortAI already proves for the Robinhood Chain token (from a signed evidence package). */
export interface StockReference {
  symbol: string;
  /** content_hash of the signed nortAI evidence package this reference was read from. */
  evidence_hash: string;
  signer: string | null;
  /** USD per underlying share (Robinhood quote mid, or Chainlink-implied when that is missing). */
  share_price_usd: number | null;
  /** USD per Robinhood Chain token (share price times multiplier). */
  token_price_usd: number | null;
  /** Shares per Robinhood Chain token. */
  multiplier: number | null;
  /** Robinhood end-user session name, e.g. "regular" or "closed". */
  session: string;
  trading_halt: boolean | null;
  verdict: Verdict;
  source_id: string;
}

/** Everything the agents read about one ticker. Logged whole, so any finding can be recomputed. */
export interface CouncilAssetInput {
  symbol: string;
  /** Chains this run checks (Solana first; Robinhood Chain is opt-in). */
  venues: Venue[];
  solana: VenueQuote | null;
  robinhood_chain: VenueQuote | null;
  reference: StockReference | null;
}

export interface AgentFinding {
  agent: AgentName;
  symbol: string;
  venue: Venue | "both";
  tone: FindingTone;
  /** Short lower-case phrase, e.g. "price fresh" or "thin pools ($42k)". */
  headline: string;
  /** The agent's reasoning, one plain sentence per step. */
  reasoning: string[];
  data: Record<string, number | string | boolean | null>;
  /** Source ids this finding read. */
  inputs: string[];
}

export type VenueStatus = "pass" | "care" | "fail" | "unlisted";

export interface VenueDecision {
  venue: Venue;
  status: VenueStatus;
  /** Headlines of the findings that set the status. */
  reasons: string[];
}

export interface SuperDecision {
  symbol: string;
  tone: "clear" | "caution" | "problem" | "unavailable";
  /** One plain sentence, e.g. "Solana checks out; Robinhood Chain needs care: price 40 min old." */
  line: string;
  venues: VenueDecision[];
  rules_version: typeof COUNCIL_RULES_VERSION;
}

export interface CouncilThresholds {
  /** Price older than this is a caution. */
  priceCautionAgeSec: number;
  /** Price older than this is a problem. */
  priceStaleAgeSec: number;
  /** Cross-chain gap (bps) that is a caution / a problem. */
  crossChainCautionBps: number;
  crossChainProblemBps: number;
  /** Gap to the real stock (bps) that is a caution / a problem. */
  pegCautionBps: number;
  pegProblemBps: number;
  /** Pool reserves (USD) below which liquidity is a caution / a problem. */
  reserveCautionUsd: number;
  reserveProblemUsd: number;
  /** 24h volume (USD) below which liquidity is a caution / a problem. */
  volumeCautionUsd: number;
  volumeProblemUsd: number;
}

export const DEFAULT_COUNCIL_THRESHOLDS: CouncilThresholds = {
  priceCautionAgeSec: 15 * 60,
  priceStaleAgeSec: 2 * 3600,
  crossChainCautionBps: 100,
  crossChainProblemBps: 300,
  pegCautionBps: 50,
  pegProblemBps: 200,
  reserveCautionUsd: 250_000,
  reserveProblemUsd: 50_000,
  volumeCautionUsd: 100_000,
  volumeProblemUsd: 10_000,
};

export interface CouncilSourceRef {
  id: string;
  name: string;
  endpoint: string;
  observed_at: string;
  /** keccak256 of the exact response bytes (or the evidence content_hash for nortAI packages). */
  raw_hash: string | null;
  ok: boolean;
  error?: string;
}

export interface CouncilSummary {
  labelled: "model_interpretation";
  provider: string;
  model: string;
  text: string;
  input_hash: string;
  text_hash: string;
  receipt_id: string | null;
  privacy_note: string;
  generated_at: string;
}

export type CouncilEntryKind = "run_header" | "agent_inputs" | "agent_finding" | "super_decision" | "trade_check" | "ai_summary";

export interface CouncilEntry {
  seq: number;
  prev_hash: string | null;
  kind: CouncilEntryKind;
  symbol: string | null;
  agent: AgentName | "super" | null;
  payload: unknown;
  payload_hash: string;
  entry_hash: string;
}

export interface CouncilRunHeader {
  schema: typeof COUNCIL_SCHEMA;
  run_id: string;
  checked_at: string;
  symbols: string[];
  rules_version: typeof COUNCIL_RULES_VERSION;
  thresholds: CouncilThresholds;
  sources: CouncilSourceRef[];
  /** head_hash of the previous council run on this server, linking runs into one chain. */
  prev_run_head: string | null;
  /** Set when the run answers a pre-trade check: the trade another agent asked about. */
  trade?: TradeIntent;
  /** Jupiter's quote for that trade, read before the guardrail answered. */
  trade_quote?: TradeQuote | null;
}

export interface CouncilSignature {
  scheme: "eip712";
  domain: { name: string; version: string; chainId: number };
  signer: string;
  signature: string;
}

export interface CouncilRun {
  schema: typeof COUNCIL_SCHEMA;
  run_id: string;
  checked_at: string;
  symbols: string[];
  decisions: SuperDecision[];
  findings: AgentFinding[];
  summary: CouncilSummary | null;
  /** Why there's no AI summary, when there isn't one. */
  summary_note: string | null;
  entries: CouncilEntry[];
  head_hash: string;
  signature: CouncilSignature | null;
  /** The guardrail's answer, when the run was a pre-trade check. Also sealed in the record. */
  trade_check?: TradeCheck | null;
  /** Where this run's head hash was written on Solana. Sits outside the hashed entries: it points at them. */
  anchor?: CouncilAnchor | null;
  /** Why the run isn't anchored, when it isn't. */
  anchor_note?: string | null;
}

export type CouncilCluster = "mainnet-beta" | "devnet";

export interface CouncilAnchor {
  chain: "solana";
  cluster: CouncilCluster;
  /** The SPL Memo program. */
  program: string;
  /** "nortai:council:v1 run=<run_id> head=<head_hash>" */
  memo: string;
  tx_signature: string;
  payer: string;
  sent_at: string;
  explorer_url: string;
}

export interface CouncilAnchorCheck {
  status: "confirmed" | "pending" | "missing" | "failed" | "mismatch" | "unreachable";
  detail: string;
  tx_signature: string;
  cluster: CouncilCluster;
  explorer_url: string;
  slot: number | null;
  block_time: string | null;
}
