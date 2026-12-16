// Scan tab → Confluence: every Nifty 50 stock's Confluence reading, sorted by score. Runs on
// request (it reads about 70 price histories, cached afterwards). Describes today, not a forecast.
import React, { useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { dirColor } from './ConfluenceParts';
import { confluenceIO } from './confluenceData';
import { scanConfluence, type ScanResult, type ScanRow } from './confluence/scan';
import { scorecardShort } from './confluence/scorecard';
import { haptic } from './haptics';
import { NIFTY50, ticker } from './market';
import { C, EmptyState, Loading, Press, T, num, s } from './ui';

const TF_MARK = { up: '▲', down: '▼', mixed: '◆' } as const;

function Row({ row, rank, onOpen }: { row: ScanRow; rank: number; onOpen: (s: string) => void }) {
  const color = dirColor(row.direction);
  return (
    <Press
      onPress={() => onOpen(row.symbol)}
      accessibilityLabel={`${rank}. ${row.name}: Confluence ${row.score}, ${row.direction}, ${row.aligned} of ${row.of} aligned, coherence ${row.grade}${row.timeframes ? `, timeframes ${row.timeframes}` : ''}. ${row.headline}`}
      style={[s.row, { gap: 10, paddingVertical: 8, paddingHorizontal: 12, minHeight: 48, borderBottomWidth: 1, borderColor: C.line }]}
    >
      <Text style={[num, { color: C.faint, width: 22, fontSize: T.caption }]}>{rank}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontWeight: '700', fontSize: T.caption + 1 }}>{ticker(row.symbol)}</Text>
        <Text style={s.faint} numberOfLines={1}>{row.headline}</Text>
      </View>
      <Text style={[num, { color: C.dim, fontSize: T.caption, width: 40, textAlign: 'center' }]}>{row.timeframes ? TF_MARK[row.timeframes] : '·'}</Text>
      <Text style={[num, { color: C.dim, fontSize: T.caption, width: 28, textAlign: 'center' }]}>{row.grade}</Text>
      <Text style={[num, { color, fontSize: T.body, width: 32, textAlign: 'right', fontWeight: '700' }]}>{row.score}</Text>
    </Press>
  );
}

export function ConfluenceScanView({ onOpen }: { onOpen: (s: string) => void }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; result?: ScanResult; error?: string }>({ status: 'idle' });
  const run = () => {
    haptic.tap();
    setState({ status: 'loading' });
    scanConfluence([...NIFTY50], confluenceIO, { concurrency: 4 })
      .then((result) => setState({ status: 'done', result }))
      .catch((e: unknown) => setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }));
  };

  if (state.status === 'idle' || state.status === 'error')
    return (
      <View style={{ padding: 12 }}>
        <EmptyState
          icon="chart-bubble"
          title="Confluence across the Nifty 50"
          body={`Reads all 50 stocks (trend, market regime, breadth & sector, global backdrop) and sorts them by how strongly the readings agree. It describes today: ${scorecardShort()}${state.error ? `\n\n${state.error}` : ''}`}
          action={{ label: state.status === 'error' ? 'Try again' : 'Scan the Nifty 50', onPress: run, icon: 'radar' }}
        />
      </View>
    );
  if (state.status === 'loading' || !state.result) return <Loading label="Reading 50 stocks…" />;
  const { rows, failed, note } = state.result;
  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.symbol}
      renderItem={({ item, index }) => <Row row={item} rank={index + 1} onOpen={onOpen} />}
      ListHeaderComponent={
        <View style={[s.row, { paddingHorizontal: 12, paddingVertical: 6, gap: 10 }]}>
          <Text style={[s.faint, { width: 22 }]}>#</Text>
          <Text style={[s.faint, { flex: 1 }]}>{`${rows.length} stocks, highest score first`}</Text>
          <Text style={[s.faint, { width: 40, textAlign: 'center' }]} numberOfLines={1}>D·W·M</Text>
          <Text style={[s.faint, { width: 28, textAlign: 'center' }]} numberOfLines={1}>Coh</Text>
          <Text style={[s.faint, { width: 32, textAlign: 'right' }]}>Score</Text>
        </View>
      }
      ListFooterComponent={
        <Text style={[s.faint, { padding: 12, lineHeight: 16 }]}>
          {note}
          {failed.length ? ` Not read: ${failed.map(ticker).join(', ')}.` : ''}
        </Text>
      }
    />
  );
}
