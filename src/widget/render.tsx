// Home-screen watchlist widget (Android). Widget primitives only: no hooks, View or Text.
// Loaded lazily through ./index.ts so Expo Go (no native widget module) never imports it.
import React from 'react';
import { FlexWidget, TextWidget, registerWidgetTaskHandler, requestWidgetUpdate, type WidgetTaskHandlerProps } from 'react-native-android-widget';
import { WIDGET_NAME, type WidgetRow, loadWidgetRows, refreshWidgetRows } from './data';

const BG = '#0d1116';
const TEXT = '#e7ebf0';
const DIM = '#8b95a1';
const AMBER = '#ffb000';
const UP = '#00c176';
const DOWN = '#ff4d4f';
const MONO = 'monospace';

const fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function WatchlistWidget({ rows, updatedAt, compact }: { rows: WidgetRow[]; updatedAt: number; compact: boolean }) {
  const time = updatedAt ? new Date(updatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <FlexWidget
      clickAction="OPEN_APP"
      style={{ height: 'match_parent', width: 'match_parent', backgroundColor: BG, borderRadius: 18, padding: 12, flexDirection: 'column' }}
    >
      <FlexWidget style={{ width: 'match_parent', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 6 }}>
        <TextWidget text="StockPulse" style={{ fontSize: 13, color: AMBER, fontWeight: '700' }} />
        <TextWidget text={time} style={{ fontSize: 11, color: DIM, fontFamily: MONO }} />
      </FlexWidget>
      {rows.length === 0 ? (
        <TextWidget text="Open StockPulse to load your watchlist" style={{ fontSize: 12, color: DIM }} />
      ) : (
        rows.slice(0, compact ? 3 : 6).map((r) => (
          <FlexWidget
            key={r.symbol}
            clickAction="OPEN_URI"
            clickActionData={{ uri: `stockpulse://stock/${encodeURIComponent(r.symbol)}` }}
            style={{ width: 'match_parent', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 5 }}
          >
            <TextWidget text={r.label} style={{ fontSize: 13, color: TEXT, fontWeight: '700' }} maxLines={1} truncate="END" />
            <FlexWidget style={{ flexDirection: 'row', alignItems: 'center' }}>
              <TextWidget text={fmt(r.price)} style={{ fontSize: 13, color: TEXT, fontFamily: MONO }} />
              <TextWidget
                text={`  ${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(2)}%`}
                style={{ fontSize: 12, color: r.changePct >= 0 ? UP : DOWN, fontFamily: MONO, fontWeight: '700' }}
              />
            </FlexWidget>
          </FlexWidget>
        ))
      )}
    </FlexWidget>
  );
}

const view = (rows: WidgetRow[], updatedAt: number, height: number) => <WatchlistWidget rows={rows} updatedAt={updatedAt} compact={height < 180} />;

async function handler({ widgetAction, widgetInfo, renderWidget }: WidgetTaskHandlerProps) {
  if (widgetAction === 'WIDGET_DELETED') return;
  if (widgetAction === 'WIDGET_RESIZED' || widgetAction === 'WIDGET_CLICK') {
    const cached = await loadWidgetRows();
    renderWidget(view(cached.rows, cached.updatedAt, widgetInfo.height));
    return;
  }
  // ADDED / periodic UPDATE (Android allows at most every 30 min): fetch fresh prices.
  const fresh = await refreshWidgetRows().catch(() => loadWidgetRows());
  renderWidget(view(fresh.rows, fresh.updatedAt, widgetInfo.height));
}

export function register() {
  registerWidgetTaskHandler(handler);
}

/** Called by the app after each market refresh so the widget mirrors what you see. */
export async function pushToWidget(rows: WidgetRow[], updatedAt: number) {
  await requestWidgetUpdate({ widgetName: WIDGET_NAME, renderWidget: (info) => view(rows, updatedAt, info.height) });
}
