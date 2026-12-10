// "Why it's moving" panel: the free rules-based briefing right away, and an AI-written
// summary on request when the StockPulse server has a (free) Groq key.
import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import type { NewsItem, Snapshot } from './api';
import { briefingFacts } from './briefing';
import { fetchNewsCached } from './cache';
import { haptic } from './haptics';
import { isIndia } from './market';
import { fetchAiBriefing } from './server';
import { useAppStore } from './store';
import { C, Icon, IconName, Panel, T, TextButton, s } from './ui';

const ICON: Record<string, IconName> = { move: 'swap-vertical', volume: 'chart-bar', range: 'arrow-expand-vertical', catalyst: 'calendar-clock', news: 'newspaper-variant-outline' };

export function WhyMoving({ symbol, snap, avgVolume, nextEarnings }: { symbol: string; snap: Snapshot; avgVolume?: number; nextEarnings?: number }) {
  const { snapshots, server } = useAppStore();
  const [news, setNews] = useState<NewsItem[]>([]);
  const [ai, setAi] = useState<{ state: 'idle' | 'loading' | 'done' | 'error'; text?: string; model?: string }>({ state: 'idle' });
  const india = isIndia(symbol);
  const bench = india ? '^NSEI' : '^GSPC';
  const benchSnap = snapshots[bench];
  const isIndex = symbol.startsWith('^');

  useEffect(() => {
    let live = true;
    const q = `${snap.name.replace(/\b(Ltd|Limited|Inc|Corp|Corporation)\.?$/i, '').trim()} ${isIndex ? '' : 'stock'}`;
    fetchNewsCached(q, india ? 'IN' : 'US', 5)
      .then((n) => live && setNews(n))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [snap.name, india, isIndex]);

  const facts = useMemo(
    () =>
      briefingFacts({
        symbol,
        name: snap.name,
        snap,
        index: benchSnap && symbol !== bench ? { label: india ? 'Nifty 50' : 'S&P 500', changePct: benchSnap.changePct } : undefined,
        avgVolume,
        nextEarnings,
        news,
      }),
    [symbol, snap, benchSnap, bench, india, avgVolume, nextEarnings, news],
  );

  const aiAvailable = Boolean(server.cfg && server.health?.ok && server.health.ai);

  return (
    <Panel title="Why it's moving" right={<Text style={s.faint}>{ai.state === 'done' ? 'AI summary' : 'from today’s data'}</Text>}>
      {ai.state === 'done' && ai.text ? (
        <>
          <Text style={{ color: C.text, fontSize: T.body, lineHeight: 21 }}>{ai.text}</Text>
          <Text style={[s.faint, { marginTop: 8 }]}>Written by {ai.model ?? 'AI'} from prices and headlines. Not advice; check the sources.</Text>
        </>
      ) : (
        facts.map((f, i) => (
          <View key={i} style={[s.row, { alignItems: 'flex-start', gap: 10, paddingVertical: 6 }]}>
            <Icon name={ICON[f.kind] ?? 'circle-small'} size={16} color={f.kind === 'move' ? C.amber : C.dim} style={{ marginTop: 2 }} />
            <Text style={{ color: C.text, fontSize: T.caption + 1, lineHeight: 19, flex: 1 }}>{f.text}</Text>
          </View>
        ))
      )}
      {ai.state === 'error' ? <Text style={{ color: C.down, fontSize: T.caption, marginTop: 6 }}>{ai.text}</Text> : null}
      {aiAvailable && ai.state !== 'done' ? (
        <View style={{ alignSelf: 'flex-start', marginLeft: -10, marginTop: 2 }}>
          <TextButton
            icon="creation"
            label={ai.state === 'loading' ? 'Writing summary…' : 'AI summary'}
            disabled={ai.state === 'loading'}
            a11y="Write an AI summary of why this stock is moving"
            onPress={async () => {
              haptic.tap();
              setAi({ state: 'loading' });
              try {
                const r = await fetchAiBriefing(symbol);
                setAi({ state: 'done', text: r.text, model: r.model });
              } catch (e) {
                setAi({ state: 'error', text: (e as Error).message });
              }
            }}
          />
        </View>
      ) : null}
    </Panel>
  );
}
