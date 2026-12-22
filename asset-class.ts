// What kind of asset a stock token follows. Most xStocks follow a listed company's shares, but some follow
// an ETF or fund, and a few follow a private company that has no public stock at all. The council treats
// them differently:
//   - stock:   market hours, halts and company events (splits, dividends) all apply.
//   - fund:    an ETF, index or commodity fund. Market hours and halts apply; there's no single company.
//   - private: no stock market, no public share price. The price is set only by trading the token.
//
// These lists are curated by hand from the xStocks list on CoinGecko (December 2026). A ticker that isn't on
// either list is treated as a listed stock. Pure module: the site, the bot and the agents share it.

export type AssetClass = "stock" | "fund" | "private";

/** Private companies with a stock token on Solana, and their names. */
export const PRIVATE_COMPANIES: Readonly<Record<string, string>> = {
  ANT: "Anthropic",
  SPCX: "SpaceX",
  BSP: "Bending Spoons",
  JMKE: "Jersey Mike's",
  SHEIN: "SHEIN",
};

/** ETFs, index funds and commodity funds with a stock token on Solana. */
export const FUNDS: ReadonlySet<string> = new Set([
  "SPY",
  "QQQ",
  "TQQQ",
  "IWM",
  "VTI",
  "VT",
  "IEMG",
  "SCHF",
  "XLE",
  "GLD",
  "SLV",
  "PPLT",
  "PALL",
  "COPX",
  "URA",
  "TBLL",
  "VCX",
]);

export function assetClass(ticker: string): AssetClass {
  // Takes the stock ticker ("SPCX", "COPX"), not the token symbol: several real tickers end in X.
  const t = ticker.trim().toUpperCase();
  if (PRIVATE_COMPANIES[t]) return "private";
  if (FUNDS.has(t)) return "fund";
  return "stock";
}

export const ASSET_CLASS_LABEL: Readonly<Record<AssetClass, string>> = {
  stock: "Stocks",
  fund: "ETFs & funds",
  private: "Private companies",
};
