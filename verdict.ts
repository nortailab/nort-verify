// The shape of nort's one-line read of a signed stock proof. Only the types: the council reads this as an input.
export const VERDICT_RULES_VERSION = "verdict-rules@1.0.0";

export type VerdictTone = "clear" | "caution" | "problem";

export interface VerdictPart {
  /** Which signal family this phrase comes from. */
  topic: "identity" | "price" | "agreement" | "market" | "corporate_action" | "infrastructure";
  /** Short lower-case phrase, e.g. "price fresh". */
  text: string;
  tone: VerdictTone;
  /** IDs of the signals this phrase was read from. */
  signal_ids: string[];
}

export interface Verdict {
  tone: VerdictTone;
  /** One sentence, e.g. "Price fresh, sources agree, regular session open, no corporate action pending." */
  line: string;
  parts: VerdictPart[];
  rules_version: typeof VERDICT_RULES_VERSION;
}
