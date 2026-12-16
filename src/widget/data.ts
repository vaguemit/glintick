// Data for the home-screen widget: the first watchlist's top symbols, cached in AsyncStorage
// so the widget can draw instantly, refreshed from the network when Android asks.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchQuotes } from '../api';
import { label } from '../market';
import { KEYS } from '../storageKeys';

export const WIDGET_NAME = 'Watchlist';
const KEY = KEYS.widget;

export type WidgetRow = { symbol: string; label: string; price: number; changePct: number };
export type WidgetData = { rows: WidgetRow[]; updatedAt: number };

export async function loadWidgetRows(): Promise<WidgetData> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as WidgetData;
  } catch {}
  return { rows: [], updatedAt: 0 };
}

export async function saveWidgetRows(data: WidgetData) {
  await AsyncStorage.setItem(KEY, JSON.stringify(data));
}

/** Headless refresh: read the saved watchlist and fetch prices (no app UI running). */
export async function refreshWidgetRows(): Promise<WidgetData> {
  const raw = await AsyncStorage.getItem(KEYS.watchlists);
  const lists = raw ? (JSON.parse(raw) as { symbols: string[] }[]) : [];
  const symbols = (lists[0]?.symbols ?? []).slice(0, 6);
  const quotes = await fetchQuotes(symbols);
  const rows: WidgetRow[] = symbols.flatMap((s) => {
    const q = quotes[s];
    return q && !(q instanceof Error) ? [{ symbol: s, label: label(s), price: q.last, changePct: q.changePct }] : [];
  });
  const data = { rows, updatedAt: Date.now() };
  if (rows.length) await saveWidgetRows(data);
  return rows.length ? data : loadWidgetRows();
}
