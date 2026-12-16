// Who supplies Glintick's data. EquityPandit and Investing.com allow their historical data to be used
// for Glintick's research (the Confluence track record) on condition that they are credited here.
export type DataCredit = { name: string; url: string; what: string };

export const DATA_CREDITS: DataCredit[] = [
  { name: 'Yahoo Finance', url: 'https://finance.yahoo.com', what: 'Prices, charts, company data and history (NSE/BSE prices can be up to 15 minutes delayed)' },
  { name: 'EquityPandit', url: 'https://www.equitypandit.com', what: 'Historical NSE stock prices used to check and repair price history in the Confluence track record' },
  { name: 'Investing.com', url: 'https://in.investing.com', what: 'Historical NSE index data (sector indices, India VIX) used in the Confluence track record' },
  { name: 'Google News', url: 'https://news.google.com', what: 'Headlines' },
];

/** One line for tight spaces. */
export const RESEARCH_CREDIT = 'Track-record data: Yahoo Finance, with stock prices checked against EquityPandit and index history from Investing.com.';
