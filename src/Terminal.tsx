// Terminal mode: a dense, dark, keyboard-first view of one stock's Confluence reading for the web
// and desktop (it also works on a tablet). Command line at the top: type a name or symbol and press
// Enter. Keys: / command line, R refresh, A AI cited summary, J/K next/previous watchlist stock,
// ? key list, Esc close. Data, not advice: no buy/sell/avoid labels anywhere.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fmt, searchSymbols } from './api';
import { rangeSentence } from './confluence/montecarlo';
import { SCORECARD } from './confluence/scorecard';
import type { ConfluenceResult, StreamReading } from './confluence/types';
import { CitedNarrative, CoherenceLine, ResonanceLanes, ScoreHistoryChart, TimeframeStrip, TrackRecord, dirColor } from './ConfluenceParts';
import { useConfluence, useConfluenceHistory, useNarrative } from './confluenceData';
import { pickSearchHit } from './market';
import { useSectorRotation } from './rotationData';
import { RotationList, RotationMap } from './SectorRotation';
import { DataCheckLine } from './DataCheckLine';
import { useModelReading } from './modelData';
import { MODEL_RECORD } from './model/reading';
import { loadMarketBrief } from './MarketBriefPanel';
import type { Narrative } from './confluence/narrative';
import { useAppStore } from './store';
import { C, FONT, IconButton, T, num, s } from './ui';

const MONO = { fontFamily: FONT.mono } as const;
const MONO_B = { fontFamily: FONT.monoBold } as const;
const SHORT: Record<string, string> = { trend: 'TREND', news: 'NEWS', regime: 'REGIME', breadth: 'BREADTH', global: 'GLOBAL' };
const DIR: Record<string, string> = { bullish: 'BULL', bearish: 'BEAR', neutral: 'NEUT' };
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ' '}${String(Math.abs(Math.round(n))).padStart(2, ' ')}`;
const cur = (c: string) => (c === 'INR' ? '₹' : c === 'USD' ? '$' : '');

export async function resolveSymbol(q: string): Promise<string | null> {
  const t = q.trim();
  if (!t) return null;
  if (/[.^=]/.test(t) || /-USD$/i.test(t)) return t.toUpperCase();
  return pickSearchHit(t, await searchSymbols(t).catch(() => []));
}

function Box({ title, right, children, onWidth }: { title: string; right?: string; children: React.ReactNode; onWidth?: (w: number) => void }) {
  return (
    <View style={{ borderWidth: 1, borderColor: C.line, backgroundColor: C.panel, marginBottom: 8 }}>
      <View style={[s.between, { paddingHorizontal: 8, paddingVertical: 4, borderBottomWidth: 1, borderColor: C.line, backgroundColor: C.card }]}>
        <Text accessibilityRole="header" style={[MONO_B, { color: C.amber, fontSize: T.label, letterSpacing: 1 }]}>{title}</Text>
        {right ? <Text style={[MONO, { color: C.faint, fontSize: T.label }]}>{right}</Text> : null}
      </View>
      <View style={{ padding: 8 }} onLayout={onWidth ? (e) => onWidth(Math.round(e.nativeEvent.layout.width) - 16) : undefined}>
        {children}
      </View>
    </View>
  );
}

/** −100..+100 as a bar growing from the centre. */
function CentreBar({ score, color, width = 80 }: { score: number; color: string; width?: number }) {
  const half = width / 2;
  const len = (Math.min(100, Math.abs(score)) / 100) * half;
  return (
    <View style={{ width, height: 8, backgroundColor: C.card, justifyContent: 'center' }}>
      <View style={{ position: 'absolute', left: half - 0.5, width: 1, top: 0, bottom: 0, backgroundColor: C.lineStrong }} />
      <View style={{ position: 'absolute', left: score >= 0 ? half : half - len, width: len, height: 8, backgroundColor: color }} />
    </View>
  );
}

function StreamLine({ st }: { st: StreamReading }) {
  const color = st.available ? dirColor(st.direction) : C.faint;
  return (
    <View
      accessible
      accessibilityLabel={`${st.label}: ${st.available ? `${st.direction}, score ${Math.round(st.score)}` : 'no data'}. ${st.reason}`}
      style={{ paddingVertical: 5, borderBottomWidth: 1, borderColor: C.line }}
    >
      <View style={[s.row, { gap: 8 }]}>
        <Text style={[MONO_B, { color: C.text, fontSize: T.caption, width: 64 }]}>{SHORT[st.key] ?? st.key}</Text>
        <Text style={[MONO_B, { color, fontSize: T.caption, width: 36 }]}>{st.available ? DIR[st.direction] : '----'}</Text>
        <Text style={[MONO, { color, fontSize: T.caption, width: 30, textAlign: 'right' }]}>{st.available ? signed(st.score) : ' —'}</Text>
        {st.available ? <CentreBar score={st.score} color={color} /> : <View style={{ width: 80 }} />}
      </View>
      <Text style={[MONO, { color: C.dim, fontSize: T.label + 1, lineHeight: 16, marginTop: 3 }]}>{st.reason}</Text>
    </View>
  );
}

const KEYS: [string, string][] = [
  ['/', 'command line: type a name or symbol, Enter to open'],
  ['R', 'refresh the reading'],
  ['A', 'AI cited summary (needs a server with a Groq key)'],
  ['J / K', 'next / previous stock in your watchlist'],
  ['M', 'market view: the Nifty 50 with the cited market brief'],
  ['vs X', 'compare with another stock (vs off to stop)'],
  ['?', 'show or hide this list'],
  ['Esc', 'leave the command line, close this list'],
];

export default function Terminal({ symbol, onSymbol, onExit }: { symbol: string; onSymbol: (s: string) => void; onExit: () => void }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { activeSymbols, server } = useAppStore();
  const reading = useConfluence(symbol);
  const r: ConfluenceResult | undefined = reading.value;
  const hist = useConfluenceHistory(symbol, reading.status === 'done');
  const aiAvailable = Boolean(server.cfg && server.health?.ok && server.health.ai);
  const story = useNarrative(r, hist.value, aiAvailable);
  const [cmd, setCmd] = useState('');
  const [cmdMsg, setCmdMsg] = useState('');
  const [help, setHelp] = useState(false);
  const [histW, setHistW] = useState(0);
  const [rotW, setRotW] = useState(0);
  const [vs, setVs] = useState<string | null>(null);
  const model = useModelReading(symbol);
  const [marketLoaded, setMarketLoaded] = useState<{ key: string; status: 'done' | 'error'; n?: Narrative } | null>(null);
  useEffect(() => {
    if (symbol !== '^NSEI') return;
    let live = true;
    loadMarketBrief()
      .then((n) => live && setMarketLoaded({ key: symbol, status: 'done', n }))
      .catch(() => live && setMarketLoaded({ key: symbol, status: 'error' }));
    return () => {
      live = false;
    };
  }, [symbol]);
  const market: { status: 'idle' | 'loading' | 'done' | 'error'; n?: Narrative } =
    symbol !== '^NSEI' ? { status: 'idle' } : marketLoaded && marketLoaded.key === symbol ? marketLoaded : { status: 'loading' };
  const other = useConfluence(vs && vs !== symbol ? vs : '');
  const rotation = useSectorRotation(reading.status === 'done');
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);

  const cols = width >= 1200 ? 3 : width >= 760 ? 2 : 1;

  const submit = useCallback(async () => {
    const q = cmd.trim();
    if (!q) return;
    if (q === '?' || q.toLowerCase() === 'help') {
      setHelp(true);
      setCmd('');
      input.current?.blur();
      return;
    }
    const cmp = q.match(/^vs\s+(.+)$/i);
    if (/^vs(\s+off)?$/i.test(q)) {
      setVs(null);
      setCmd('');
      setCmdMsg('');
      input.current?.blur();
      return;
    }
    if (cmp) {
      setCmdMsg(`resolving ${cmp[1]}…`);
      const other = await resolveSymbol(cmp[1]);
      if (!other) {
        setCmdMsg(`no match for "${cmp[1]}"`);
        return;
      }
      setVs(other);
      setCmdMsg('');
      setCmd('');
      input.current?.blur();
      return;
    }
    setCmdMsg(`resolving ${q}…`);
    const sym = await resolveSymbol(q);
    if (!sym) {
      setCmdMsg(`no match for "${q}"`);
      return;
    }
    setCmdMsg('');
    setCmd('');
    input.current?.blur(); // hand the keys back to the shortcuts
    onSymbol(sym);
  }, [cmd, onSymbol]);

  const step = useCallback(
    (d: 1 | -1) => {
      if (!activeSymbols.length) return;
      const i = activeSymbols.indexOf(symbol);
      const next = activeSymbols[(i + d + activeSymbols.length) % activeSymbols.length];
      if (next && next !== symbol) onSymbol(next);
    },
    [activeSymbols, symbol, onSymbol],
  );

  // Keyboard shortcuts (web/desktop). Ignored while typing in the command line, except Esc.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.tagName === 'INPUT' || (e.target as HTMLElement | null)?.tagName === 'TEXTAREA';
      if (e.key === 'Escape') {
        setHelp(false);
        input.current?.blur();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === '/') {
        e.preventDefault();
        input.current?.focus();
      } else if (k === 'r') reading.reload();
      else if (k === 'a') void story.writeAi();
      else if (k === 'j') step(1);
      else if (k === 'k') step(-1);
      else if (k === 'm') onSymbol('^NSEI');
      else if (e.key === '?') setHelp((h) => !h);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reading, story, step, onSymbol]);

  let range = '';
  if (r?.range) {
    try {
      range = rangeSentence(r.range, r.currency);
    } catch {
      range = '';
    }
  }

  // ---- panes
  const quote = r ? (
    <Box title="QUOTE" right={new Date(r.asOf).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}>
      <Text style={[MONO_B, { color: C.amber, fontSize: T.caption }]}>{r.symbol}</Text>
      <Text style={[MONO, { color: C.dim, fontSize: T.caption }]} numberOfLines={1}>{r.name}</Text>
      <View style={[s.row, { alignItems: 'flex-end', gap: 10, marginTop: 4 }]}>
        <Text style={[num, { color: C.text, fontSize: 26 }]}>{`${cur(r.currency)}${fmt(r.price)}`}</Text>
        <Text style={[num, { color: r.changePct >= 0 ? C.up : C.down, fontSize: T.body, marginBottom: 3 }]}>{`${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(2)}%`}</Text>
      </View>
      <DataCheckLine symbol={r.symbol} mono />
    </Box>
  ) : null;

  const confluence = r ? (
    <Box title="CONFLUENCE" right={`${r.summary.aligned}/${r.summary.of} ALIGNED`}>
      <View style={[s.row, { gap: 12 }]}>
        <Text style={[num, { color: dirColor(r.summary.direction), fontSize: 40, lineHeight: 44 }]}>{r.summary.score}</Text>
        <View style={{ flex: 1 }}>
          <Text style={[MONO_B, { color: dirColor(r.summary.direction), fontSize: T.caption }]}>{`${r.summary.direction.toUpperCase()} · /100 · 50 = NO EDGE`}</Text>
          <Text style={[MONO, { color: C.text, fontSize: T.caption, lineHeight: 17, marginTop: 2 }]}>{r.summary.headline}</Text>
        </View>
      </View>
      <View style={{ marginTop: 8 }}>
        <CoherenceLine c={r.summary.coherence} />
      </View>
      {r.timeframes?.readings.length ? (
        <View style={{ marginTop: 8 }}>
          <TimeframeStrip tf={r.timeframes} compact />
        </View>
      ) : null}
      {hist.value?.stabilitySentence ? <Text style={[MONO, { color: C.dim, fontSize: T.label + 1, lineHeight: 16, marginTop: 6 }]}>{hist.value.stabilitySentence}</Text> : null}
      {r.regime ? <Text style={[MONO, { color: C.dim, fontSize: T.label + 1, lineHeight: 16, marginTop: 6 }]}>{`REGIME ${r.regime.label.toUpperCase()}: ${r.regime.description}`}</Text> : null}
    </Box>
  ) : null;

  const streams = r ? (
    <Box title="STREAMS" right="−100 … +100">
      {r.streams.map((st) => (
        <StreamLine key={st.key} st={st} />
      ))}
    </Box>
  ) : null;

  const history = (
    <Box title="HISTORY · 180 SESSIONS" right="PRICE-BASED SCORE" onWidth={setHistW}>
      {hist.status === 'done' && hist.value ? (
        <>
          {histW ? <ScoreHistoryChart history={hist.value} width={histW} currency={r?.currency} /> : null}
          {histW ? (
            <View style={{ marginTop: 8 }}>
              <ResonanceLanes history={hist.value} width={histW} />
            </View>
          ) : null}
          <Text style={[MONO, { color: C.faint, fontSize: T.label, lineHeight: 15, marginTop: 6 }]}>{hist.value.note}</Text>
        </>
      ) : hist.status === 'error' ? (
        <Text style={[MONO, { color: C.down, fontSize: T.caption }]}>{hist.error}</Text>
      ) : (
        <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>replaying 180 sessions…</Text>
      )}
    </Box>
  );

  const rangeBox = r?.range ? (
    <Box title="SIMULATED RANGE · T+30D" right={`${r.range.paths.toLocaleString('en-IN')} PATHS`}>
      {(['p5', 'p25', 'p50', 'p75', 'p95'] as const).map((k) => (
        <View key={k} style={[s.between, { paddingVertical: 2 }]}>
          <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>{k.toUpperCase()}</Text>
          <Text style={[num, { color: k === 'p50' ? C.text : C.dim, fontSize: T.caption }]}>{`${cur(r.currency)}${fmt(r.range!.percentiles[k])}`}</Text>
        </View>
      ))}
      {range ? <Text style={[MONO, { color: C.faint, fontSize: T.label, lineHeight: 15, marginTop: 6 }]}>{range}</Text> : null}
      {r.calibration ? (
        <View style={{ marginTop: 6 }}>
          <View style={[s.between, { paddingVertical: 2 }]}>
            <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>HELD IN 90% BAND</Text>
            <Text style={[num, { color: r.calibration.inside90 >= 85 && r.calibration.inside90 <= 95 ? C.up : C.amber, fontSize: T.caption }]}>{`${r.calibration.inside90}% of ${r.calibration.tests}`}</Text>
          </View>
          <Text style={[MONO, { color: C.faint, fontSize: T.label, lineHeight: 15 }]}>{r.calibration.sentence}</Text>
        </View>
      ) : null}
    </Box>
  ) : null;

  const modelBox = model ? (
    <Box title="LEARNED MODEL" right={`${model.horizon}D VS NIFTY 50`}>
      <View style={[s.between, { paddingVertical: 2 }]}>
        <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>MODEL SEES</Text>
        <Text style={[num, { color: model.excessPct > 0 ? C.up : model.excessPct < 0 ? C.down : C.dim, fontSize: T.caption }]}>{`${model.excessPct >= 0 ? '+' : ''}${model.excessPct.toFixed(2)}%`}</Text>
      </View>
      {model.drivers.slice(0, 3).map((d) => (
        <View key={d.feature} style={[s.between, { paddingVertical: 2 }]}>
          <Text style={[MONO, { color: C.dim, fontSize: T.caption }]} numberOfLines={1}>{d.short.toUpperCase()}</Text>
          <Text style={[num, { color: C.dim, fontSize: T.caption }]}>{`${d.z >= 0 ? '+' : ''}${d.z.toFixed(1)}σ ${d.contribution >= 0 ? '+' : ''}${d.contribution.toFixed(2)}%`}</Text>
        </View>
      ))}
      <Text style={[MONO, { color: C.faint, fontSize: T.label, lineHeight: 15, marginTop: 6 }]}>
        {`OUT OF SAMPLE: IC ${MODEL_RECORD.ic.toFixed(3)} (t ${MODEL_RECORD.icT.toFixed(1)}) OVER ${MODEL_RECORD.dates} DAYS${Math.abs(MODEL_RECORD.icT) < 2 ? ' · NO RELIABLE EDGE' : ''}. TRAINED ON EQUITYPANDIT + INVESTING.COM.`}
      </Text>
    </Box>
  ) : null;

  const marketMode = symbol === '^NSEI';
  const brief = marketMode && market.status === 'done' && market.n ? (
    <Box title="MARKET BRIEF · CITED" right="RULES">
      <CitedNarrative narrative={market.n} mono sourcesOpen />
    </Box>
  ) : marketMode && market.status === 'loading' ? (
    <Box title="MARKET BRIEF">
      <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>reading the market…</Text>
    </Box>
  ) : null;

  const summary = brief ?? (story.narrative ? (
    <Box title={story.narrative.method === 'llm' ? 'SUMMARY · AI, CITED' : 'SUMMARY · CITED'} right={aiAvailable ? (story.aiStatus === 'loading' ? 'WRITING…' : 'A = AI') : 'RULES'}>
      <CitedNarrative narrative={story.narrative} mono sourcesOpen />
      {story.aiError ? <Text style={[MONO, { color: C.down, fontSize: T.label + 1, marginTop: 4 }]}>{story.aiError}</Text> : null}
    </Box>
  ) : null);

  const record = (
    <Box title="TRACK RECORD" right={`${SCORECARD.from.slice(0, 4)}–${SCORECARD.to.slice(0, 4)}`}>
      <TrackRecord mono />
    </Box>
  );

  const rotationBox = (
    <Box title="SECTOR ROTATION" right="VS NIFTY 50" onWidth={setRotW}>
      {rotation.status === 'done' && rotation.value?.length ? (
        <>
          {rotW ? <RotationMap data={rotation.value} width={rotW} height={200} /> : null}
          <RotationList data={rotation.value} mono />
        </>
      ) : rotation.status === 'error' ? (
        <Text style={[MONO, { color: C.down, fontSize: T.caption }]}>{rotation.error}</Text>
      ) : (
        <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>reading sector histories…</Text>
      )}
    </Box>
  );

  const o = other.value;
  const compareBox =
    vs && r ? (
      <Box title={`COMPARE · ${r.symbol} VS ${vs}`} right="VS OFF TO CLOSE">
        {other.status === 'error' ? (
          <Text style={[MONO, { color: C.down, fontSize: T.caption }]}>{other.error}</Text>
        ) : !o ? (
          <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>{`reading ${vs}…`}</Text>
        ) : (
          (
            [
              ['', r.symbol.replace(/\.NS$/, ''), o.symbol.replace(/\.NS$/, '')],
              ['score', String(r.summary.score), String(o.summary.score)],
              ['reading', `${r.summary.direction} ${r.summary.aligned}/${r.summary.of}`, `${o.summary.direction} ${o.summary.aligned}/${o.summary.of}`],
              ['coherence', `${r.summary.coherence.grade} ${r.summary.coherence.value}`, `${o.summary.coherence.grade} ${o.summary.coherence.value}`],
              ['timeframes', r.timeframes?.direction ?? '—', o.timeframes?.direction ?? '—'],
              ...r.streams.map((st, i): [string, string, string] => {
                const ot = o.streams[i];
                const v = (x: StreamReading | undefined) => (x && x.available ? signed(x.score) : ' —');
                return [SHORT[st.key]?.toLowerCase() ?? st.key, v(st), v(ot)];
              }),
              ['today', `${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(2)}%`, `${o.changePct >= 0 ? '+' : ''}${o.changePct.toFixed(2)}%`],
              ['90% band held', r.calibration ? `${r.calibration.inside90}%` : '—', o.calibration ? `${o.calibration.inside90}%` : '—'],
            ] as [string, string, string][]
          ).map(([k, a, b], i) => (
            <View key={k || 'head'} style={[s.row, { paddingVertical: 2, borderBottomWidth: i ? 0 : 1, borderColor: C.line }]}>
              <Text style={[MONO, { color: C.dim, fontSize: T.caption, flex: 1 }]}>{k}</Text>
              <Text style={[i ? MONO : MONO_B, { color: i ? C.text : C.amber, fontSize: T.caption, width: 110, textAlign: 'right' }]}>{a}</Text>
              <Text style={[i ? MONO : MONO_B, { color: i ? C.text : C.amber, fontSize: T.caption, width: 110, textAlign: 'right' }]}>{b}</Text>
            </View>
          ))
        )}
      </Box>
    ) : null;

  const panes = [quote, confluence, compareBox, streams, history, rangeBox, modelBox, rotationBox, summary, record].filter(Boolean) as React.ReactElement[];
  // Column order: quote + confluence + streams | history + range | summary + track record.
  const columns: React.ReactElement[][] =
    cols === 3 ? [[quote, confluence, compareBox, streams], [history, rangeBox, modelBox, rotationBox], [summary, record]].map((c) => c.filter(Boolean) as React.ReactElement[])
    : cols === 2 ? [[quote, confluence, compareBox, streams, rangeBox], [history, modelBox, rotationBox, summary, record]].map((c) => c.filter(Boolean) as React.ReactElement[])
    : [panes];

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      {/* command bar */}
      <View style={[s.row, { gap: 8, paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: 1, borderColor: C.line, backgroundColor: C.panel }]}>
        <IconButton name="arrow-left" label="Leave terminal" onPress={onExit} size={20} />
        <Text style={[MONO_B, { color: C.amber, fontSize: T.caption, letterSpacing: 1 }]}>GLINTICK</Text>
        <Text style={[MONO, { color: C.faint, fontSize: T.caption }]}>{'›'}</Text>
        <View style={[s.row, { flex: 1, borderWidth: 1, borderColor: C.lineStrong, backgroundColor: C.bg, paddingHorizontal: 8, minHeight: 32 }]}>
          <Text style={[MONO_B, { color: C.amber, fontSize: T.caption }]}>{'> '}</Text>
          <TextInput
            ref={input}
            value={cmd}
            onChangeText={setCmd}
            onSubmitEditing={() => void submit()}
            placeholder={`${symbol}   (type a name or symbol, Enter)`}
            placeholderTextColor={C.faint}
            autoCapitalize="characters"
            autoCorrect={false}
            accessibilityLabel="Command line: type a company name or symbol and press Enter"
            style={[MONO, { flex: 1, color: C.text, fontSize: T.caption, paddingVertical: 6, outlineStyle: 'none' } as object]}
          />
        </View>
        {width >= 760 ? <Text style={[MONO, { color: C.faint, fontSize: T.label }]}>/ cmd · R refresh · A ai · J/K list · M market · ? keys</Text> : null}
        <IconButton name="keyboard-outline" label="Show keyboard shortcuts" onPress={() => setHelp((h) => !h)} size={20} />
      </View>
      {cmdMsg ? <Text style={[MONO, { color: C.dim, fontSize: T.label + 1, paddingHorizontal: 12, paddingTop: 4 }]}>{cmdMsg}</Text> : null}

      <ScrollView contentContainerStyle={{ padding: 8, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        {help ? (
          <Box title="KEYS" right="ESC TO CLOSE">
            {KEYS.map(([k, d]) => (
              <View key={k} style={[s.row, { gap: 10, paddingVertical: 2 }]}>
                <Text style={[MONO_B, { color: C.amber, fontSize: T.caption, width: 52 }]}>{k}</Text>
                <Text style={[MONO, { color: C.text, fontSize: T.caption, flex: 1 }]}>{d}</Text>
              </View>
            ))}
          </Box>
        ) : null}

        {reading.status === 'error' ? (
          <Box title="ERROR">
            <Text style={[MONO, { color: C.down, fontSize: T.caption, lineHeight: 18 }]}>{reading.error}</Text>
            <Text style={[MONO, { color: C.dim, fontSize: T.caption, marginTop: 4 }]}>Press R to try again, or / to open another symbol.</Text>
          </Box>
        ) : !r ? (
          <Box title="LOADING">
            <Text style={[MONO, { color: C.dim, fontSize: T.caption }]}>{`reading five streams for ${symbol}…`}</Text>
          </Box>
        ) : (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
            {columns.map((col, i) => (
              <View key={i} style={{ flex: 1, minWidth: 0 }}>
                {col.map((el, j) => (
                  <React.Fragment key={j}>{el}</React.Fragment>
                ))}
              </View>
            ))}
          </View>
        )}
        {r ? <Text style={[MONO, { color: C.faint, fontSize: T.label, lineHeight: 15, marginTop: 4 }]}>{r.disclaimer}</Text> : null}
      </ScrollView>
    </View>
  );
}
