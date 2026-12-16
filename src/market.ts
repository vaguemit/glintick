// Symbol universes for the Markets dashboard.

export type Named = { symbol: string; label: string };

export const INDIA_INDICES: Named[] = [
  { symbol: '^NSEI', label: 'NIFTY 50' },
  { symbol: '^BSESN', label: 'SENSEX' },
  { symbol: '^NSEBANK', label: 'BANK NIFTY' },
  { symbol: '^CNXIT', label: 'NIFTY IT' },
  { symbol: '^INDIAVIX', label: 'INDIA VIX' },
];

export const INDIA_SECTORS: Named[] = [
  { symbol: '^NSEBANK', label: 'Bank' },
  { symbol: '^CNXIT', label: 'IT' },
  { symbol: '^CNXAUTO', label: 'Auto' },
  { symbol: '^CNXPHARMA', label: 'Pharma' },
  { symbol: '^CNXMETAL', label: 'Metal' },
  { symbol: '^CNXFMCG', label: 'FMCG' },
  { symbol: '^CNXENERGY', label: 'Energy' },
  { symbol: '^CNXFIN', label: 'Fin Svcs' },
  { symbol: '^CNXREALTY', label: 'Realty' },
  { symbol: '^CNXPSUBANK', label: 'PSU Bank' },
];

export const GLOBAL_INDICES: Named[] = [
  { symbol: '^GSPC', label: 'S&P 500' },
  { symbol: '^IXIC', label: 'Nasdaq' },
  { symbol: '^DJI', label: 'Dow Jones' },
  { symbol: '^FTSE', label: 'FTSE 100' },
  { symbol: '^GDAXI', label: 'DAX' },
  { symbol: '^N225', label: 'Nikkei 225' },
  { symbol: '^HSI', label: 'Hang Seng' },
];

export const MACRO: { group: string; items: Named[] }[] = [
  {
    group: 'Currencies',
    items: [
      { symbol: 'USDINR=X', label: 'USD/INR' },
      { symbol: 'EURINR=X', label: 'EUR/INR' },
      { symbol: 'GBPINR=X', label: 'GBP/INR' },
      { symbol: 'DX-Y.NYB', label: 'Dollar Index' },
    ],
  },
  {
    group: 'Commodities',
    items: [
      { symbol: 'GC=F', label: 'Gold' },
      { symbol: 'SI=F', label: 'Silver' },
      { symbol: 'CL=F', label: 'WTI Crude' },
      { symbol: 'BZ=F', label: 'Brent' },
      { symbol: 'NG=F', label: 'Natural Gas' },
    ],
  },
  {
    group: 'Crypto & rates',
    items: [
      { symbol: 'BTC-USD', label: 'Bitcoin' },
      { symbol: 'ETH-USD', label: 'Ethereum' },
      { symbol: '^TNX', label: 'US 10Y yield' },
    ],
  },
];

/** Nifty 50 constituents (Dec 2026). Used for the heatmap, breadth, screener and India movers. */
export const NIFTY50 = [
  'ADANIENT', 'ADANIPORTS', 'APOLLOHOSP', 'ASIANPAINT', 'AXISBANK', 'BAJAJ-AUTO', 'BAJFINANCE', 'BAJAJFINSV', 'BEL', 'BHARTIARTL',
  'CIPLA', 'COALINDIA', 'DRREDDY', 'EICHERMOT', 'ETERNAL', 'GRASIM', 'HCLTECH', 'HDFCBANK', 'HDFCLIFE', 'HINDALCO',
  'HINDUNILVR', 'ICICIBANK', 'INDIGO', 'INFY', 'ITC', 'JIOFIN', 'JSWSTEEL', 'KOTAKBANK', 'LT', 'M&M',
  'MARUTI', 'MAXHEALTH', 'NESTLEIND', 'NTPC', 'ONGC', 'POWERGRID', 'RELIANCE', 'SBILIFE', 'SBIN', 'SHRIRAMFIN',
  'SUNPHARMA', 'TATACONSUM', 'TATASTEEL', 'TCS', 'TECHM', 'TITAN', 'TMPV', 'TRENT', 'ULTRACEMCO', 'WIPRO',
].map((s) => `${s}.NS`);

/** Listings the server's Indian broker feed can price live (stocks plus Nifty, Bank Nifty, Sensex). */
export const isIndianListing = (sym: string) => /\.(NS|BO)$/.test(sym) || sym === '^NSEI' || sym === '^NSEBANK' || sym === '^BSESN';

export const isIndia = (sym: string) => /\.(NS|BO)$|^\^(NSEI|BSESN|NSEBANK|CNX|INDIAVIX)/.test(sym);

/** Short display ticker: RELIANCE.NS -> RELIANCE, ^NSEI -> NSEI. */
export const ticker = (sym: string) => sym.replace(/\.(NS|BO)$/, '').replace(/^\^/, '');

const LABELS: Record<string, string> = Object.fromEntries(
  [...INDIA_INDICES, ...INDIA_SECTORS, ...GLOBAL_INDICES, ...MACRO.flatMap((g) => g.items)].map((n) => [n.symbol, n.label]),
);
export const label = (sym: string) => LABELS[sym] ?? ticker(sym);

/** IST market-hours check for NSE/BSE (Mon-Fri 09:15-15:30 IST); ignores exchange holidays. */
export function indiaSession(now = new Date()): 'Pre-open' | 'Open' | 'Closed' {
  const ist = new Date(now.getTime() + (now.getTimezoneOffset() + 330) * 60000);
  const d = ist.getDay();
  const mins = ist.getHours() * 60 + ist.getMinutes();
  if (d === 0 || d === 6) return 'Closed';
  if (mins >= 540 && mins < 555) return 'Pre-open';
  if (mins >= 555 && mins < 930) return 'Open';
  return 'Closed';
}

/**
 * A name or symbol typed at the command line -> a market symbol. A bare ticker prefers its NSE
 * listing (INFY -> INFY.NS), then an exact match (AAPL); a name prefers the first NSE hit, then the
 * first BSE hit, then whatever the search ranks first ("infosys" -> INFY.NS, "apple" -> AAPL).
 */
export function pickSearchHit(q: string, hits: { symbol: string }[]): string | null {
  const t = q.trim().toUpperCase();
  if (!t) return null;
  if (/[.^=]/.test(t) || /-USD$/.test(t)) return t;
  const exact = hits.find((h) => h.symbol === `${t}.NS`) ?? hits.find((h) => h.symbol === t);
  return (exact ?? hits.find((h) => h.symbol.endsWith('.NS')) ?? hits.find((h) => h.symbol.endsWith('.BO')) ?? hits[0])?.symbol ?? null;
}

/** NSE indices whose long daily history the Glintick server supplies from Investing.com. */
export const SERVER_HISTORY_INDICES = ['^NSEI', '^INDIAVIX', '^CNXIT', '^CNXPHARMA', '^CNXFMCG', '^CNXAUTO', '^CNXMETAL', '^CNXENERGY', '^CNXREALTY', '^CNXFIN'] as const;

/**
 * Where Yahoo's live quote for a symbol is a different index than its name says, the label to show
 * next to that quote. Yahoo's ^CNXFIN is NIFTY FINSRV25 50, not NIFTY FIN SERVICE.
 */
export const YAHOO_QUOTE_LABEL: Record<string, string> = { '^CNXFIN': 'FinSrv 25/50' };
