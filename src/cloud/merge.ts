// Pure sync logic for cloud backup: no React, no network, so it is unit-tested in tests/cloud.test.ts.
import type { Alert, WatchlistGroup } from '../alertsEngine';
import type { HoldingLot } from '../portfolio';

export type SyncSettings = { displayCurrency?: 'INR' | 'USD' };
export type SyncData = { watchlists: WatchlistGroup[]; lots: HoldingLot[]; alerts: Alert[]; settings: SyncSettings };

/** Stable fingerprint of what gets synced: equal data gives an equal string. */
export function fingerprint(d: SyncData): string {
  return stableStringify({ w: d.watchlists, l: d.lots, a: d.alerts, s: d.settings });
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

/**
 * Three-way merge of id-keyed lists. `base` is what both sides last agreed on.
 * - changed on one side only: take that side
 * - changed on both: this phone wins
 * - deleted on one side and untouched on the other: stays deleted
 * - added on either side: kept
 * With an empty base (first sync of this phone) it is a union, so nothing is lost.
 */
export function merge3<T extends { id: string }>(base: T[], local: T[], remote: T[]): T[] {
  const b = new Map(base.map((x) => [x.id, x]));
  const r = new Map(remote.map((x) => [x.id, x]));
  const l = new Map(local.map((x) => [x.id, x]));
  const order = [...local.map((x) => x.id), ...remote.map((x) => x.id).filter((id) => !l.has(id))];
  const out: T[] = [];
  for (const id of order) {
    const bi = b.get(id);
    const li = l.get(id);
    const ri = r.get(id);
    if (li && ri) out.push(bi && same(li, bi) ? ri : li);
    else if (li) {
      if (!(bi && same(li, bi))) out.push(li); // in base and untouched here, so the other phone deleted it
    } else if (ri) {
      if (!(bi && same(ri, bi))) out.push(ri);
    }
  }
  return out;
}

/** Merge whole documents. Watchlists whose symbols changed on both phones get both sets of symbols. */
export function mergeData(base: SyncData | null, local: SyncData, remote: SyncData): SyncData {
  const b = base ?? { watchlists: [], lots: [], alerts: [], settings: {} };
  const remoteById = new Map(remote.watchlists.map((w) => [w.id, w]));
  const baseById = new Map(b.watchlists.map((w) => [w.id, w]));
  const watchlists = merge3(b.watchlists, local.watchlists, remote.watchlists).map((w) => {
    const r = remoteById.get(w.id);
    const bw = baseById.get(w.id);
    if (!r || same(r, w) || (bw && same(r, bw))) return w;
    // Both edited the same list: keep this phone's name and order, add symbols only the other phone added.
    const removedHere = new Set((bw?.symbols ?? []).filter((s) => !w.symbols.includes(s)));
    const extra = r.symbols.filter((s) => !w.symbols.includes(s) && !removedHere.has(s));
    return { ...w, symbols: [...w.symbols, ...extra] };
  });
  return {
    watchlists: watchlists.length ? watchlists : local.watchlists,
    lots: merge3(b.lots, local.lots, remote.lots),
    alerts: merge3(b.alerts, local.alerts, remote.alerts),
    settings: { ...remote.settings, ...(same(local.settings, b.settings) ? {} : local.settings) },
  };
}

export type SyncMeta = {
  userId: string;
  /** Server version of the last read or write that this phone fully applied. */
  version: number;
  /** The data both sides agreed on at that version: the base for the next merge. */
  base: SyncData;
};

export type Plan =
  | { kind: 'upload' } // no cloud copy yet
  | { kind: 'download' } // cloud changed, this phone didn't
  | { kind: 'push' } // this phone changed, cloud didn't
  | { kind: 'merge' } // both changed, or first sync of this phone into an existing account
  | { kind: 'none' };

/**
 * What to do when this phone and the cloud meet.
 * `fresh` = this phone has no data of the user's own yet (first run, not set up), so the cloud copy
 * simply replaces it instead of being merged with the starter lists.
 */
export function planSync(args: { meta: SyncMeta | null; userId: string; local: SyncData; remote: (SyncData & { version: number }) | null; fresh: boolean }): Plan {
  const { meta, userId, local, remote, fresh } = args;
  // A brand-new account: upload once this phone has real data (after first-run setup), not the starter lists.
  if (!remote) return fresh ? { kind: 'none' } : { kind: 'upload' };
  const known = meta && meta.userId === userId ? meta : null;
  if (!known) return fresh ? { kind: 'download' } : { kind: 'merge' };
  const localChanged = fingerprint(local) !== fingerprint(known.base);
  const remoteChanged = remote.version !== known.version;
  if (localChanged && remoteChanged) return { kind: 'merge' };
  if (remoteChanged) return { kind: 'download' };
  if (localChanged) return { kind: 'push' };
  return { kind: 'none' };
}

/** Keeps only fields the app understands, so a bad cloud row can't crash the screens. */
export function sanitize(row: { [K in keyof SyncData]?: unknown }): SyncData {
  const arr = <T,>(v: unknown, ok: (x: any) => boolean): T[] => (Array.isArray(v) ? (v.filter(ok) as T[]) : []);
  return {
    watchlists: arr<WatchlistGroup>(row.watchlists, (w) => w && typeof w.id === 'string' && typeof w.name === 'string' && Array.isArray(w.symbols)),
    lots: arr<HoldingLot>(row.lots, (x) => x && typeof x.id === 'string' && typeof x.symbol === 'string' && typeof x.qty === 'number'),
    alerts: arr<Alert>(row.alerts, (a) => a && typeof a.id === 'string' && typeof a.symbol === 'string' && typeof a.value === 'number'),
    settings: row.settings && typeof row.settings === 'object' ? (row.settings as SyncSettings) : {},
  };
}
