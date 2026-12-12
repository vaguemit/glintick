// "Confluence" panel: five independent readings of the stock's situation (trend, news, market
// regime, breadth & sector, global backdrop), how many agree, a simulated 30-day range and a
// small historical check. Built from the app's own cached data; data, not advice.
import React, { useEffect, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { fetchCandlesCached, fetchNewsCached, fetchSnapshotsCached, fetchSummaryCached } from './cache';
import { buildConfluence } from './confluence/build';
import { rangeSentence } from './confluence/montecarlo';
import type { ConfluenceBacktest, ConfluenceIO, ConfluenceResult, Direction, StreamReading } from './confluence/types';
import { haptic } from './haptics';
import { C, Dot, Loading, Panel, Press, T, TextButton, num, s } from './ui';

const io: ConfluenceIO = {
  quotes: (symbols) => fetchSnapshotsCached(symbols),
  daily: async (symbol) => (await fetchCandlesCached(symbol, '1y')).candles,
  history: async (symbol) => (await fetchCandlesCached(symbol, '2y')).candles,
  news: async (query, region) => (await fetchNewsCached(query, region, 15)).map((n) => ({ title: n.title, source: n.source, link: n.link, time: n.time })),
  sector: async (symbol) => {
    try {
      return (await fetchSummaryCached(symbol)).profile?.sector;
    } catch {
      return undefined;
    }
  },
};

const dirColor = (d: Direction) => (d === 'bullish' ? C.up : d === 'bearish' ? C.down : C.faint);
const signed = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n)}`;

function agreeLine(r: ConfluenceResult) {
  const { aligned, of, direction } = r.summary;
  if (!of) return 'No stream could be read right now';
  if (direction === 'neutral' || !aligned) return 'Streams are split';
  return `${aligned} of ${of} streams lean ${direction}`;
}

function backtestSentence(bt: ConfluenceBacktest): string {
  const p = (x: number | null) => (x == null ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(1)}%`);
  const share = (x: number | null) => (x == null ? '—' : `${x.toFixed(0)}%`);
  if (!bt.signals)
    return `Historical check (${bt.rule}): ${bt.caveat} For reference, the stock's ordinary ${bt.horizonDays}-day return averaged ${p(bt.baselineAvgPct)} and was positive ${share(bt.baselineUpPct)} of the time.`;
  return `Historical check (${bt.rule}): ${bt.signals} past signals averaged ${p(bt.avgReturnPct)} over ${bt.horizonDays} days and rose ${share(bt.upPct)} of the time, vs ${p(bt.baselineAvgPct)} and ${share(bt.baselineUpPct)} on all days. ${bt.caveat}`;
}

function StreamRow({ st }: { st: StreamReading }) {
  const [open, setOpen] = useState(false);
  const color = st.available ? dirColor(st.direction) : C.faint;
  const reading = st.available ? st.direction : 'no data';
  const headlines = st.key === 'news' && st.available ? (st.evidence ?? []) : [];
  return (
    <View style={{ paddingVertical: 8 }}>
      <View
        accessible
        accessibilityLabel={`${st.label}: ${reading}${st.available ? `, score ${signed(st.score)}` : ''}. ${st.reason}`}
        style={[s.row, { alignItems: 'flex-start', gap: 10, minHeight: 44 }]}
      >
        <View style={{ marginTop: 6 }}>
          <Dot color={color} size={9} hollow={!st.available} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={s.between}>
            <Text style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '700' }}>{st.label}</Text>
            <Text style={[num, { color, fontSize: T.caption }]}>{st.available ? `${reading} ${signed(st.score)}` : reading}</Text>
          </View>
          <Text style={[s.dim, { lineHeight: 18, marginTop: 2 }]}>{st.reason}</Text>
        </View>
      </View>
      {headlines.length ? (
        <View style={{ marginLeft: 19 }}>
          <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
            <TextButton
              icon={open ? 'chevron-up' : 'chevron-down'}
              label={open ? 'Hide headlines' : 'Show headlines'}
              a11y={open ? 'Hide the headlines behind the news reading' : `Show ${headlines.length} headlines behind the news reading`}
              onPress={() => {
                haptic.tap();
                setOpen(!open);
              }}
            />
          </View>
          {open
            ? headlines.map((h, i) => {
                const body = (
                  <Text style={{ color: C.text, fontSize: T.caption, lineHeight: 18 }}>
                    {h.text}
                    {h.source ? <Text style={s.faint}>{`  ${h.source}`}</Text> : null}
                  </Text>
                );
                return h.link ? (
                  <Press
                    key={i}
                    accessibilityRole="link"
                    accessibilityLabel={`Open headline: ${h.text}`}
                    onPress={() => void Linking.openURL(h.link!).catch(() => undefined)}
                    style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 4 }}
                  >
                    {body}
                  </Press>
                ) : (
                  <View key={i} style={{ paddingVertical: 4 }}>
                    {body}
                  </View>
                );
              })
            : null}
        </View>
      ) : null}
    </View>
  );
}

export function ConfluencePanel({ symbol }: { symbol: string }) {
  const [attempt, setAttempt] = useState(0);
  // Results are keyed by what they were built for; a different key means this symbol/attempt is
  // still loading (derived during render, so the effect never sets state synchronously).
  const key = `${symbol}#${attempt}`;
  const [loaded, setLoaded] = useState<{ key: string; status: 'done' | 'error'; result?: ConfluenceResult; error?: string } | null>(null);
  const state: { status: 'loading' | 'done' | 'error'; result?: ConfluenceResult; error?: string } =
    loaded && loaded.key === key ? loaded : { status: 'loading' };

  useEffect(() => {
    let live = true;
    buildConfluence(symbol, io, { simulate: true, backtest: true })
      .then((result) => live && setLoaded({ key, status: 'done', result }))
      .catch((e: unknown) => live && setLoaded({ key, status: 'error', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [symbol, key]);

  const r = state.result;
  let range = '';
  if (r?.range) {
    try {
      range = rangeSentence(r.range, r.currency);
    } catch {
      range = '';
    }
  }
  const scoreColor = r ? dirColor(r.summary.direction) : C.text;

  return (
    <Panel title="Confluence" right={<Text style={s.faint}>{r ? `${r.summary.of} of ${r.streams.length} readable` : 'five readings'}</Text>}>
      {state.status === 'loading' ? (
        <Loading label="Reading five streams…" />
      ) : state.status === 'error' || !r ? (
        <View style={{ paddingVertical: 6 }}>
          <Text style={{ color: C.down, fontSize: T.caption, lineHeight: 18 }}>{state.error ?? 'Could not read Confluence right now.'}</Text>
          <View style={{ alignSelf: 'flex-start', marginLeft: -10, marginTop: 2 }}>
            <TextButton
              icon="refresh"
              label="Try again"
              a11y="Try reading Confluence again"
              onPress={() => {
                haptic.tap();
                setAttempt((n) => n + 1);
              }}
            />
          </View>
        </View>
      ) : (
        <>
          <View
            accessible
            accessibilityLabel={`Confluence score ${r.summary.score} out of 100. ${agreeLine(r)}. ${r.summary.headline}`}
            style={[s.row, { gap: 14, paddingVertical: 4 }]}
          >
            <Text style={[num, { color: scoreColor, fontSize: T.display, lineHeight: 38 }]}>{r.summary.score}</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontSize: T.body, fontWeight: '700' }}>{agreeLine(r)}</Text>
              <Text style={[s.faint, { marginTop: 2 }]}>Score out of 100 · 50 means no edge</Text>
            </View>
          </View>

          <View style={[s.row, { gap: 4, marginTop: 10, marginBottom: 6 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {r.streams.map((st) => (
              <View
                key={st.key}
                style={{
                  flex: 1,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: st.available ? dirColor(st.direction) : 'transparent',
                  borderWidth: st.available ? 0 : 1,
                  borderColor: C.lineStrong,
                }}
              />
            ))}
          </View>

          {r.streams.map((st, i) => (
            <View key={st.key}>
              {i ? <View style={s.sep} /> : null}
              <StreamRow st={st} />
            </View>
          ))}

          {range ? (
            <View style={{ marginTop: 8 }}>
              <Text style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '700' }}>Simulated 30-day range</Text>
              <Text style={[s.dim, { lineHeight: 18, marginTop: 2 }]}>{range}</Text>
            </View>
          ) : null}
          {r.backtest ? <Text style={[s.dim, { lineHeight: 18, marginTop: 8 }]}>{backtestSentence(r.backtest)}</Text> : null}
          <Text style={[s.faint, { marginTop: 10, lineHeight: 16 }]}>{r.disclaimer}</Text>
        </>
      )}
    </Panel>
  );
}
