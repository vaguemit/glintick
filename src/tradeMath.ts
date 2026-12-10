// Trade planning maths: position size from the risk you choose, reward-to-risk, and checks
// against the stock's own volatility and calendar. A calculator; the user makes the decisions.
// Pure and unit-tested.

export type Side = 'long' | 'short';

export type PositionSize = {
  side: Side;
  quantity: number;
  riskPerShare: number;
  riskAmount: number;
  positionValue: number;
  pctOfCapital: number;
  /** Prices at 1R, 2R and 3R (R = the distance from entry to stop). */
  targets: { r1: number; r2: number; r3: number };
};

export function positionSize(args: { capital: number; riskPct: number; entry: number; stop: number; side?: Side; lotSize?: number }): PositionSize {
  const side = args.side ?? (args.stop < args.entry ? 'long' : 'short');
  if (!(args.capital > 0)) throw new Error('capital must be more than 0');
  if (!(args.riskPct > 0 && args.riskPct <= 100)) throw new Error('risk_pct must be between 0 and 100 (e.g. 1 for 1%)');
  if (!(args.entry > 0) || !(args.stop > 0)) throw new Error('entry and stop must be positive prices');
  if (side === 'long' && args.stop >= args.entry) throw new Error('For a long (buy) trade the stop must be below the entry');
  if (side === 'short' && args.stop <= args.entry) throw new Error('For a short (sell) trade the stop must be above the entry');
  const riskPerShare = Math.abs(args.entry - args.stop);
  const budget = (args.capital * args.riskPct) / 100;
  const lot = args.lotSize && args.lotSize > 1 ? args.lotSize : 1;
  // Also never more shares than the capital can pay for.
  const byRisk = Math.floor(budget / riskPerShare / lot) * lot;
  const byCash = Math.floor(args.capital / args.entry / lot) * lot;
  const quantity = Math.max(0, Math.min(byRisk, byCash));
  const dir = side === 'long' ? 1 : -1;
  const at = (r: number) => Math.round((args.entry + dir * r * riskPerShare) * 100) / 100;
  return {
    side,
    quantity,
    riskPerShare: Math.round(riskPerShare * 100) / 100,
    riskAmount: Math.round(quantity * riskPerShare * 100) / 100,
    positionValue: Math.round(quantity * args.entry * 100) / 100,
    pctOfCapital: Math.round(((quantity * args.entry) / args.capital) * 1000) / 10,
    targets: { r1: at(1), r2: at(2), r3: at(3) },
  };
}

export type PlanCheck = { level: 'warning' | 'info'; text: string };
const px = (n: number) => (Math.round(n * 100) / 100).toString();

/** Sanity checks for a planned trade against the stock's own data. */
export function checkPlan(args: {
  side: Side;
  entry: number;
  stop: number;
  target?: number;
  atr?: number;
  daysToEarnings?: number;
  support?: number;
  resistance?: number;
  pctOfCapital?: number;
  avgVolume?: number;
  quantity?: number;
}): { rewardToRisk?: number; stopInAtr?: number; checks: PlanCheck[] } {
  const checks: PlanCheck[] = [];
  const risk = Math.abs(args.entry - args.stop);
  const rr = args.target != null && risk > 0 ? Math.abs(args.target - args.entry) / risk : undefined;
  const stopInAtr = args.atr ? risk / args.atr : undefined;

  if (args.target != null) {
    const wrongWay = args.side === 'long' ? args.target <= args.entry : args.target >= args.entry;
    if (wrongWay) checks.push({ level: 'warning', text: `The target is on the wrong side of the entry for a ${args.side} trade.` });
    else if (rr != null && rr < 1.5) checks.push({ level: 'warning', text: `Reward-to-risk is ${rr.toFixed(2)}: the possible gain is less than 1.5× the possible loss.` });
  }
  if (stopInAtr != null && stopInAtr < 0.75)
    checks.push({ level: 'warning', text: `The stop is only ${stopInAtr.toFixed(2)}× the typical daily range (ATR) away; ordinary daily movement could hit it.` });
  if (stopInAtr != null && stopInAtr > 4) checks.push({ level: 'info', text: `The stop is ${stopInAtr.toFixed(1)}× the typical daily range away: a wide stop means a smaller position for the same risk.` });
  if (args.daysToEarnings != null && args.daysToEarnings <= 7)
    checks.push({ level: 'warning', text: `Results are due in ${args.daysToEarnings} day(s): prices can gap past a stop on results day.` });
  if (args.pctOfCapital != null && args.pctOfCapital > 25) checks.push({ level: 'warning', text: `This position would be ${args.pctOfCapital.toFixed(0)}% of your capital in one stock.` });
  if (args.side === 'long' && args.resistance && args.target && args.target > args.resistance && args.entry < args.resistance)
    checks.push({ level: 'info', text: `The target is beyond the resistance level near ${px(args.resistance)}.` });
  if (args.side === 'long' && args.support && args.stop > args.support && args.entry > args.support)
    checks.push({ level: 'info', text: `The stop sits above the support level near ${px(args.support)}.` });
  if (args.avgVolume && args.quantity && args.quantity > args.avgVolume * 0.01)
    checks.push({ level: 'warning', text: 'The quantity is over 1% of an average day’s volume: fills may move the price.' });
  return { rewardToRisk: rr != null ? Math.round(rr * 100) / 100 : undefined, stopInAtr: stopInAtr != null ? Math.round(stopInAtr * 100) / 100 : undefined, checks };
}
