// Markets → Market brief: a short cited summary of the Indian market (Nifty 50 regime, timeframes,
// breadth, global backdrop, sector rotation). Rules-written at once; an AI-written version (checked
// against the same facts on the server) on request when the server has a Groq key.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { CitedNarrative } from './ConfluenceParts';
import { buildConfluence } from './confluence/build';
import type { Narrative } from './confluence/narrative';
import { confluenceIO } from './confluenceData';
import { haptic } from './haptics';
import { marketBrief } from './marketBrief';
import { loadSectorRotation } from './rotationData';
import { fetchAiNarrative } from './server';
import { useAppStore } from './store';
import { C, Loading, Panel, T, TextButton, s } from './ui';

export async function loadMarketBrief(): Promise<Narrative> {
  const [nifty, rotation] = await Promise.all([buildConfluence('^NSEI', confluenceIO, { simulate: false, backtest: false }), loadSectorRotation().catch(() => [])]);
  return marketBrief(nifty, rotation);
}

export function MarketBriefPanel() {
  const { server } = useAppStore();
  const aiAvailable = Boolean(server.cfg && server.health?.ok && server.health.ai);
  const [rules, setRules] = useState<{ status: 'loading' | 'done' | 'error'; n?: Narrative; error?: string }>({ status: 'loading' });
  const [ai, setAi] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; n?: Narrative; error?: string }>({ status: 'idle' });
  useEffect(() => {
    let live = true;
    loadMarketBrief()
      .then((n) => live && setRules({ status: 'done', n }))
      .catch((e: unknown) => live && setRules({ status: 'error', error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, []);
  const shown = ai.status === 'done' && ai.n ? ai.n : rules.n;
  const writeAi = async () => {
    if (!rules.n) return;
    haptic.tap();
    setAi({ status: 'loading' });
    try {
      const r = await fetchAiNarrative('^NSEI', 'the Indian stock market (Nifty 50)', rules.n.facts);
      setAi({ status: 'done', n: { sentences: r.sentences, facts: rules.n.facts, method: 'llm', model: r.model } });
    } catch (e) {
      setAi({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <Panel title="Market brief" right={<Text style={s.faint}>cited</Text>}>
      {rules.status === 'loading' ? (
        <Loading label="Reading the market…" />
      ) : !shown ? (
        <Text style={{ color: C.down, fontSize: T.caption }}>{rules.error ?? 'Could not read the market right now.'}</Text>
      ) : (
        <View>
          <CitedNarrative narrative={shown} />
          {ai.status === 'error' ? <Text style={{ color: C.down, fontSize: T.caption }}>{ai.error}</Text> : null}
          {aiAvailable ? (
            <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
              {ai.status === 'done' ? (
                <TextButton icon="format-list-bulleted" label="Rules brief" onPress={() => setAi({ status: 'idle' })} />
              ) : (
                <TextButton icon="creation" label={ai.status === 'loading' ? 'Writing…' : 'AI cited brief'} disabled={ai.status === 'loading'} onPress={() => void writeAi()} />
              )}
            </View>
          ) : null}
        </View>
      )}
    </Panel>
  );
}
