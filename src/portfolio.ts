import type { Snapshot } from './api';
import { isIndia } from './market';

export type HoldingLot = {
  id: string;
  symbol: string;
  qty: number;
  avgCost: number;
  currency: 'INR' | 'USD';
  buyDate: string; // YYYY-MM-DD
  note?: string;
};

export type Position = {
  symbol: string;
  name: string;
  currency: 'INR' | 'USD';
  qty: number;
  avgCost: number;
  investedNative: number;
  valueNative: number;
  dayPnlNative: number;
  totalPnlNative: number;
  totalPnlPct: number;
  price: number;
  changePct: number;
  xirr: number | null;
  lots: HoldingLot[];
  hasLiveQuote: boolean;
  valueDisplay: number;
  investedDisplay: number;
  dayPnlDisplay: number;
  totalPnlDisplay: number;
};

export type PortfolioSummary = {
  displayCurrency: 'INR' | 'USD';
  usdInrRate: number | null;
  positions: Position[];
  totalInvested: number;
  totalValue: number;
  dayPnl: number;
  dayPnlPct: number;
  totalPnl: number;
  totalPnlPct: number;
  xirr: number | null;
  missingFx: boolean;
};

const YEAR_MS = 365.25 * 24 * 3600 * 1000;

export function parseDateMs(isoDate: string): number {
  const ts = Date.parse(isoDate);
  return Number.isFinite(ts) ? ts : Date.now();
}

/**
 * Computes annualized XIRR from dated cashflows (buys negative, valuation positive).
 * Returns fractional rate (e.g. 0.18 for 18%) or null if span < 1 day or unsolvable.
 */
export function calcXirr(cashflows: { amount: number; dateMs: number }[]): number | null {
  if (cashflows.length < 2) return null;
  const hasPos = cashflows.some((c) => c.amount > 0);
  const hasNeg = cashflows.some((c) => c.amount < 0);
  if (!hasPos || !hasNeg) return null;

  const t0 = Math.min(...cashflows.map((c) => c.dateMs));
  const tMax = Math.max(...cashflows.map((c) => c.dateMs));
  if (tMax - t0 < 24 * 3600 * 1000) return null;

  const flows = cashflows.map((c) => ({ a: c.amount, t: (c.dateMs - t0) / YEAR_MS }));
  const npv = (r: number) => flows.reduce((acc, f) => acc + f.a * Math.pow(1 + r, -f.t), 0);
  const dnpv = (r: number) => flows.reduce((acc, f) => acc - f.t * f.a * Math.pow(1 + r, -f.t - 1), 0);

  let r = 0.12;
  for (let i = 0; i < 40; i++) {
    const y = npv(r);
    if (Math.abs(y) < 1e-6) return r;
    const dy = dnpv(r);
    if (!Number.isFinite(dy) || Math.abs(dy) < 1e-12) break;
    const next = r - y / dy;
    if (!Number.isFinite(next) || next <= -0.99 || next > 25) break;
    if (Math.abs(next - r) < 1e-7) return next;
    r = next;
  }

  // Fallback bracketed bisection for robust convergence
  let lo = -0.95;
  let hi = 10.0;
  let fLo = npv(lo);
  let fHi = npv(hi);
  if (fLo * fHi > 0) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-6 || hi - lo < 1e-7) return mid;
    if (fLo * fMid <= 0) {
      hi = mid;
      fHi = fMid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

export function inferCurrency(symbol: string, snap?: Snapshot): 'INR' | 'USD' {
  if (snap?.currency === 'INR' || snap?.currency === 'USD') return snap.currency;
  return isIndia(symbol) ? 'INR' : 'USD';
}

export function convertAmount(
  amount: number,
  from: 'INR' | 'USD',
  to: 'INR' | 'USD',
  usdInrRate: number | null,
): { value: number; ok: boolean } {
  if (from === to) return { value: amount, ok: true };
  if (!usdInrRate || !(usdInrRate > 0)) return { value: amount, ok: false };
  return {
    value: from === 'USD' && to === 'INR' ? amount * usdInrRate : amount / usdInrRate,
    ok: true,
  };
}

export function computePortfolio(
  lots: HoldingLot[],
  snapshots: Record<string, Snapshot>,
  usdInrRate: number | null,
  displayCurrency: 'INR' | 'USD',
  nowMs = Date.now(),
): PortfolioSummary {
  const bySymbol = new Map<string, HoldingLot[]>();
  for (const lot of lots) {
    if (!(lot.qty > 0) || !(lot.avgCost >= 0)) continue;
    const list = bySymbol.get(lot.symbol) ?? [];
    list.push(lot);
    bySymbol.set(lot.symbol, list);
  }

  let missingFx = false;
  const allCashflows: { amount: number; dateMs: number }[] = [];
  const positions: Position[] = [];

  for (const [symbol, symLots] of bySymbol.entries()) {
    const snap = snapshots[symbol];
    const currency = symLots[0]?.currency ?? inferCurrency(symbol, snap);
    const qty = symLots.reduce((a, l) => a + l.qty, 0);
    const investedNative = symLots.reduce((a, l) => a + l.qty * l.avgCost, 0);
    const avgCost = qty > 0 ? investedNative / qty : 0;
    const hasLiveQuote = Boolean(snap && Number.isFinite(snap.price));
    const price = hasLiveQuote ? snap!.price : avgCost;
    const valueNative = qty * price;
    const dayPnlNative = hasLiveQuote ? qty * (snap!.change ?? 0) : 0;
    const totalPnlNative = valueNative - investedNative;
    const totalPnlPct = investedNative > 0 ? (totalPnlNative / investedNative) * 100 : 0;

    const symFlows = symLots.map((l) => ({ amount: -(l.qty * l.avgCost), dateMs: parseDateMs(l.buyDate) }));
    symFlows.push({ amount: valueNative, dateMs: nowMs });
    const xirr = calcXirr(symFlows);

    const invConv = convertAmount(investedNative, currency, displayCurrency, usdInrRate);
    const valConv = convertAmount(valueNative, currency, displayCurrency, usdInrRate);
    const dayConv = convertAmount(dayPnlNative, currency, displayCurrency, usdInrRate);
    const totConv = convertAmount(totalPnlNative, currency, displayCurrency, usdInrRate);
    if (!invConv.ok || !valConv.ok) missingFx = true;

    for (const l of symLots) {
      const c = convertAmount(l.qty * l.avgCost, l.currency, displayCurrency, usdInrRate);
      allCashflows.push({ amount: -c.value, dateMs: parseDateMs(l.buyDate) });
    }

    positions.push({
      symbol,
      name: snap?.name ?? symbol,
      currency,
      qty,
      avgCost,
      investedNative,
      valueNative,
      dayPnlNative,
      totalPnlNative,
      totalPnlPct,
      price,
      changePct: snap?.changePct ?? 0,
      xirr,
      lots: symLots,
      hasLiveQuote,
      investedDisplay: invConv.value,
      valueDisplay: valConv.value,
      dayPnlDisplay: dayConv.value,
      totalPnlDisplay: totConv.value,
    });
  }

  positions.sort((a, b) => b.valueDisplay - a.valueDisplay);
  const totalInvested = positions.reduce((a, p) => a + p.investedDisplay, 0);
  const totalValue = positions.reduce((a, p) => a + p.valueDisplay, 0);
  const dayPnl = positions.reduce((a, p) => a + p.dayPnlDisplay, 0);
  const prevValue = totalValue - dayPnl;
  const dayPnlPct = prevValue > 0 ? (dayPnl / prevValue) * 100 : 0;
  const totalPnl = totalValue - totalInvested;
  const totalPnlPct = totalInvested > 0 ? (totalPnl / totalInvested) * 100 : 0;

  if (totalValue > 0) allCashflows.push({ amount: totalValue, dateMs: nowMs });
  const xirr = calcXirr(allCashflows);

  return {
    displayCurrency,
    usdInrRate,
    positions,
    totalInvested,
    totalValue,
    dayPnl,
    dayPnlPct,
    totalPnl,
    totalPnlPct,
    xirr,
    missingFx,
  };
}

/**
 * Parses CSV lines into HoldingLots.
 * Expected format: symbol,qty,avgCost[,buyDate,currency,note] (header optional).
 */
export function parsePortfolioCsv(csv: string): { lots: HoldingLot[]; skipped: number } {
  const lots: HoldingLot[] = [];
  let skipped = 0;
  const today = new Date().toISOString().slice(0, 10);
  const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  lines.forEach((line, idx) => {
    const cols = line.split(',').map((c) => c.trim().replace(/^["']|["']$/g, ''));
    if (idx === 0 && /^(symbol|ticker|stock)/i.test(cols[0] ?? '')) return;
    const symbol = (cols[0] ?? '').toUpperCase();
    const qty = Number(cols[1]);
    const avgCost = Number(cols[2]);
    if (!symbol || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(avgCost) || avgCost < 0) {
      skipped++;
      return;
    }
    const rawDate = cols[3] && !Number.isNaN(Date.parse(cols[3])) ? cols[3].slice(0, 10) : today;
    const curCol = (cols[4] ?? '').toUpperCase();
    const currency: 'INR' | 'USD' = curCol === 'USD' || curCol === 'INR' ? curCol : inferCurrency(symbol);
    lots.push({
      id: `${Date.now().toString(36)}_${idx}`,
      symbol,
      qty,
      avgCost,
      currency,
      buyDate: rawDate,
      note: cols[5] || undefined,
    });
  });

  return { lots, skipped };
}

export function exportPortfolioCsv(lots: HoldingLot[]): string {
  const header = 'symbol,qty,avgCost,buyDate,currency,note';
  const rows = lots.map((l) => [l.symbol, l.qty, l.avgCost, l.buyDate, l.currency, l.note ?? ''].join(','));
  return [header, ...rows].join('\n');
}
