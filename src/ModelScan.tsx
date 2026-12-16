// Scan tab → Model: the Nifty 50 ranked by the learned model, with its out-of-sample record on top so
// nobody mistakes the order for a forecast. Runs on request (51 price histories, cached afterwards).
import React, { useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { fetchCandlesCached } from './cache';
import { haptic } from './haptics';
import { NIFTY50, ticker } from './market';
import { rankByModel, type RankedStock } from './model/rank';
import { MODEL_RECORD, modelRecordSentence } from './model/reading';
import { TRAINED } from './model/trained';
import { C, EmptyState, Loading, Press, T, num, s } from './ui';

async function mapLimit<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i]);
    }
  }));
  return out;
}

function Row({ row, onOpen }: { row: RankedStock; onOpen: (s: string) => void }) {
  return (
    <Press
      onPress={() => onOpen(row.symbol)}
      accessibilityLabel={`${row.rank}. ${ticker(row.symbol)}: model ${row.excessPct.toFixed(2)}% vs the Nifty 50 average over ${TRAINED.horizon} days, mainly ${row.topDriver}`}
      style={[s.row, { gap: 10, paddingVertical: 8, paddingHorizontal: 12, minHeight: 44, borderBottomWidth: 1, borderColor: C.line }]}
    >
      <Text style={[num, { color: C.faint, width: 22, fontSize: T.caption }]}>{row.rank}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontWeight: '700', fontSize: T.caption + 1 }} numberOfLines={1}>{ticker(row.symbol)}</Text>
        <Text style={s.faint} numberOfLines={1}>{`Driver: ${row.topDriver}`}</Text>
      </View>
      <Text style={[num, { width: 58, textAlign: 'right', fontSize: T.caption, color: row.excessPct > 0 ? C.up : row.excessPct < 0 ? C.down : C.dim }]}>
        {`${row.excessPct >= 0 ? '+' : ''}${row.excessPct.toFixed(2)}%`}
      </Text>
    </Press>
  );
}

export function ModelScanView({ onOpen }: { onOpen: (s: string) => void }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; rows?: RankedStock[]; error?: string }>({ status: 'idle' });
  const record = modelRecordSentence(MODEL_RECORD);
  const run = () => {
    haptic.tap();
    setState({ status: 'loading' });
    Promise.all([
      fetchCandlesCached('^NSEI', '2y'),
      mapLimit([...NIFTY50], 4, (sym) => fetchCandlesCached(sym, '2y').then((r) => [sym, r.candles] as const).catch(() => [sym, []] as const)),
    ])
      .then(([ix, pairs]) => setState({ status: 'done', rows: rankByModel(Object.fromEntries(pairs), ix.candles) }))
      .catch((e: unknown) => setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }));
  };
  if (state.status === 'idle' || state.status === 'error')
    return (
      <View style={{ padding: 12 }}>
        <EmptyState
          icon="brain"
          title="The Nifty 50, ranked by the learned model"
          body={`A model trained on EquityPandit's stock history and Investing.com's Nifty 50 ranks each stock on 13 price and volume features. ${record}${state.error ? `\n\n${state.error}` : ''}`}
          action={{ label: state.status === 'error' ? 'Try again' : 'Rank the Nifty 50', onPress: run, icon: 'sort' }}
        />
      </View>
    );
  if (state.status === 'loading' || !state.rows) return <Loading label="Scoring 50 stocks…" />;
  return (
    <FlatList
      data={state.rows}
      keyExtractor={(r) => r.symbol}
      renderItem={({ item }) => <Row row={item} onOpen={onOpen} />}
      ListHeaderComponent={
        <View>
          <Text style={[s.dim, { padding: 12, lineHeight: 18 }]}>{record}</Text>
          <View style={[s.row, { paddingHorizontal: 12, paddingVertical: 6, gap: 10 }]}>
            <Text style={[s.faint, { width: 22 }]}>#</Text>
            <Text style={[s.faint, { flex: 1 }]} numberOfLines={1}>{`${state.rows.length} stocks, model's top first`}</Text>
            <Text style={[s.faint, { width: 58, textAlign: 'right' }]}>{`${TRAINED.horizon}d vs avg`}</Text>
          </View>
        </View>
      }
      ListFooterComponent={
        <Text style={[s.faint, { padding: 12, lineHeight: 16 }]}>
          {`Trained ${TRAINED.trainedAt} on ${TRAINED.period.rows.toLocaleString('en-IN')} stock-days. Stock history: EquityPandit. Nifty 50: Investing.com. Not investment advice.`}
        </Text>
      }
    />
  );
}
