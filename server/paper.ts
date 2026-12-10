// Paper trading: practice orders filled at the live price, with no real money and no broker.
// One local JSON file (default ~/.glintick/paper.json). Cash is kept per currency (INR for Indian
// listings, USD for US ones), no shorting, no brokerage or taxes. Pure apart from the file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type PaperTrade = { at: string; symbol: string; side: 'buy' | 'sell'; qty: number; price: number; currency: string; realized?: number };
export type PaperPosition = { qty: number; avgPrice: number; currency: string };
type Book = { version: 1; createdAt: string; start: Record<string, number>; cash: Record<string, number>; positions: Record<string, PaperPosition>; trades: PaperTrade[] };

export const DEFAULT_START = { INR: 1_000_000, USD: 10_000 };
const r2 = (n: number) => Math.round(n * 100) / 100;

export const paperFile = () => process.env.GLINTICK_PAPER_FILE || path.join(os.homedir(), '.glintick', 'paper.json');

export class PaperBook {
  private file: string;
  private book: Book;

  constructor(file = paperFile()) {
    this.file = file;
    try {
      this.book = JSON.parse(fs.readFileSync(file, 'utf8')) as Book;
    } catch {
      this.book = PaperBook.fresh(DEFAULT_START);
    }
  }

  static fresh(start: Record<string, number>): Book {
    return { version: 1, createdAt: new Date().toISOString(), start: { ...start }, cash: { ...start }, positions: {}, trades: [] };
  }

  /** Fills a market order at `price`. Throws a readable error if it isn't possible. */
  order(o: { symbol: string; side: 'buy' | 'sell'; qty: number; price: number; currency: string; at?: Date }): PaperTrade {
    if (!Number.isInteger(o.qty) || o.qty <= 0) throw new Error('Quantity must be a whole number above 0.');
    if (!(o.price > 0)) throw new Error(`No usable price for ${o.symbol}.`);
    const cur = o.currency;
    const cash = this.book.cash[cur];
    if (cash == null) throw new Error(`The paper account has no ${cur} cash. Reset it with a ${cur} balance (glintick_paper_reset).`);
    const pos = this.book.positions[o.symbol];
    const value = o.qty * o.price;
    const trade: PaperTrade = { at: (o.at ?? new Date()).toISOString(), symbol: o.symbol, side: o.side, qty: o.qty, price: r2(o.price), currency: cur };

    if (o.side === 'buy') {
      if (value > cash + 1e-9) {
        const max = Math.floor(cash / o.price);
        throw new Error(`Not enough ${cur} cash: ${o.qty} × ${o.price.toFixed(2)} = ${value.toFixed(2)}, cash is ${cash.toFixed(2)}. You can buy up to ${max}.`);
      }
      const qty = (pos?.qty ?? 0) + o.qty;
      const avgPrice = ((pos?.qty ?? 0) * (pos?.avgPrice ?? 0) + value) / qty;
      this.book.positions[o.symbol] = { qty, avgPrice, currency: cur };
      this.book.cash[cur] = r2(cash - value);
    } else {
      if (!pos || pos.qty < o.qty) throw new Error(`You hold ${pos?.qty ?? 0} ${o.symbol} in the paper account; you can't sell ${o.qty} (no short selling).`);
      trade.realized = r2((o.price - pos.avgPrice) * o.qty);
      const left = pos.qty - o.qty;
      if (left) this.book.positions[o.symbol] = { ...pos, qty: left };
      else delete this.book.positions[o.symbol];
      this.book.cash[cur] = r2(cash + value);
    }
    this.book.trades.push(trade);
    this.save();
    return trade;
  }

  reset(start: Record<string, number>) {
    this.book = PaperBook.fresh(start);
    this.save();
  }

  symbols() {
    return Object.keys(this.book.positions);
  }

  /** Holdings marked to the given prices, with cash, equity and P&L per currency. */
  summary(prices: Record<string, number | undefined>) {
    const positions = Object.entries(this.book.positions).map(([symbol, p]) => {
      const price = prices[symbol];
      const value = price != null ? price * p.qty : undefined;
      const unrealized = price != null ? (price - p.avgPrice) * p.qty : undefined;
      return {
        symbol,
        qty: p.qty,
        currency: p.currency,
        avgPrice: r2(p.avgPrice),
        price: price != null ? r2(price) : null,
        value: value != null ? r2(value) : null,
        unrealized: unrealized != null ? r2(unrealized) : null,
        unrealizedPct: price != null ? r2(((price - p.avgPrice) / p.avgPrice) * 100) : null,
      };
    });
    const accounts = Object.keys(this.book.start).map((currency) => {
      const held = positions.filter((p) => p.currency === currency);
      const invested = held.reduce((a, p) => a + (p.value ?? p.avgPrice * p.qty), 0);
      const equity = this.book.cash[currency] + invested;
      const realized = this.book.trades.filter((t) => t.currency === currency).reduce((a, t) => a + (t.realized ?? 0), 0);
      return {
        currency,
        start: this.book.start[currency],
        cash: r2(this.book.cash[currency]),
        invested: r2(invested),
        equity: r2(equity),
        realized: r2(realized),
        returnPct: r2(((equity - this.book.start[currency]) / this.book.start[currency]) * 100),
      };
    });
    return { since: this.book.createdAt, accounts, positions, recentTrades: this.book.trades.slice(-10).reverse(), tradeCount: this.book.trades.length };
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.book, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
