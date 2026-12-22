// The Jupiter quote as it is logged in a record.
export type TradeQuote =
  | {
      source: "jupiter";
      ok: true;
      endpoint: string;
      observed_at: string;
      swap_mode: "ExactIn" | "ExactOut";
      in_amount: string;
      out_amount: string;
      /** Price impact in percent (Jupiter reports a fraction). */
      price_impact_pct: number;
      /** The pools the route goes through, e.g. ["Raydium CLMM", "Meteora DLMM"]. */
      route: string[];
      raw_hash: string;
    }
  | { source: "jupiter"; ok: false; endpoint: string; observed_at: string; error: string };
