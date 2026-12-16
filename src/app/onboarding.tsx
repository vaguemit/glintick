import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SearchHit, searchSymbols } from '../api';
import { ensureNotificationPermission } from '../alerts';
import { haptic } from '../haptics';
import { label } from '../market';
import { useAppStore } from '../store';
import { cloudConfigured } from '../cloud/supabase';
import { C, Chip, Icon, IconName, Press, T, num, s } from '../ui';
import { KEYS } from '../storageKeys';

export const ONBOARDED_KEY = KEYS.onboarded;

type MarketKey = 'india' | 'us' | 'macro';
const MARKETS: { key: MarketKey; title: string; body: string; icon: IconName; picks: string[]; defaults: string[] }[] = [
  {
    key: 'india',
    title: 'India',
    body: 'NSE and BSE stocks, Nifty, Sensex, Bank Nifty, sectors',
    icon: 'flag-variant-outline',
    picks: ['^NSEI', '^BSESN', '^NSEBANK', 'RELIANCE.NS', 'HDFCBANK.NS', 'TCS.NS', 'INFY.NS', 'ICICIBANK.NS', 'SBIN.NS', 'BHARTIARTL.NS', 'ITC.NS', 'LT.NS', 'TMPV.NS', 'ETERNAL.NS', 'ADANIENT.NS', 'TATASTEEL.NS'],
    defaults: ['^NSEI', '^BSESN', 'RELIANCE.NS', 'HDFCBANK.NS', 'TCS.NS'],
  },
  {
    key: 'us',
    title: 'United States',
    body: 'NYSE and Nasdaq stocks, S&P 500, Nasdaq Composite, options',
    icon: 'chart-line-variant',
    picks: ['^GSPC', '^IXIC', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'JPM', 'NFLX'],
    defaults: ['^GSPC', 'AAPL', 'NVDA', 'MSFT'],
  },
  {
    key: 'macro',
    title: 'Global macro',
    body: 'USD/INR, gold, silver, crude, Bitcoin, US 10-year yield',
    icon: 'earth',
    picks: ['USDINR=X', 'GC=F', 'SI=F', 'CL=F', 'BTC-USD', 'ETH-USD', '^TNX'],
    defaults: ['USDINR=X', 'GC=F', 'BTC-USD'],
  },
];

export default function Onboarding() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { replaceWatchlists } = useAppStore();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [markets, setMarkets] = useState<MarketKey[]>(['india']);
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);

  useEffect(() => {
    if (!query.trim()) return;
    let live = true;
    const t = setTimeout(() => searchSymbols(query).then((h) => live && setHits(h.slice(0, 6))).catch(() => undefined), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  const chosen = useMemo(() => MARKETS.filter((m) => markets.includes(m.key)), [markets]);
  const toggle = (sym: string) => setPicked((p) => (p.includes(sym) ? p.filter((x) => x !== sym) : [...p, sym]));

  const next = () => {
    haptic.tap();
    if (step === 0) {
      setPicked((p) => (p.length ? p : chosen.flatMap((m) => m.defaults)));
      setStep(1);
    } else if (step === 1) setStep(2);
  };

  const finish = async (askPermission: boolean) => {
    if (askPermission) await ensureNotificationPermission();
    const symbols = picked.length ? picked : chosen.flatMap((m) => m.defaults);
    await replaceWatchlists([
      { id: 'core', name: 'My list', symbols },
      ...chosen.filter((m) => m.key !== 'macro').map((m) => ({ id: m.key, name: m.title, symbols: m.picks.slice(0, 10) })),
    ]);
    await AsyncStorage.setItem(ONBOARDED_KEY, '1');
    haptic.success();
    router.replace('/');
  };

  return (
    <View style={[s.screen, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}>
      <View style={[s.row, { paddingHorizontal: 20, gap: 6, marginBottom: 18 }]} accessibilityLabel={`Step ${step + 1} of 3`}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? C.amber : C.line }} />
        ))}
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        {step === 0 && (
          <>
            <View style={{ width: 52, height: 52, borderRadius: 14, backgroundColor: C.amber, alignItems: 'center', justifyContent: 'center', marginBottom: 18 }}>
              <Icon name="star-four-points" size={30} color={C.onAmber} />
            </View>
            <Text accessibilityRole="header" style={[s.h1, { fontSize: 26 }]}>Which markets do you follow?</Text>
            <Text style={[s.dim, { fontSize: T.body, marginTop: 6, marginBottom: 20, lineHeight: 20 }]}>Pick one or more. You can watch anything later.</Text>
            {MARKETS.map((m) => {
              const on = markets.includes(m.key);
              return (
                <Press
                  key={m.key}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => {
                    haptic.select();
                    setMarkets((cur) => (on ? cur.filter((x) => x !== m.key) : [...cur, m.key]));
                  }}
                  scaleTo={0.985}
                  style={[s.card, s.row, { gap: 14, padding: 16, marginBottom: 10, borderColor: on ? C.amber : C.line, backgroundColor: on ? C.amberSoft : C.card }]}
                >
                  <Icon name={m.icon} size={26} color={on ? C.amber : C.dim} />
                  <View style={{ flex: 1 }}>
                    <Text style={[s.h2, { color: on ? C.amber : C.text }]}>{m.title}</Text>
                    <Text style={[s.dim, { marginTop: 3, lineHeight: 17 }]}>{m.body}</Text>
                  </View>
                  <Icon name={on ? 'checkbox-marked-circle' : 'checkbox-blank-circle-outline'} size={24} color={on ? C.amber : C.faint} />
                </Press>
              );
            })}
            {cloudConfigured ? (
              <Press
                onPress={() => router.push({ pathname: '/account', params: { from: 'onboarding' } })}
                style={[s.row, { gap: 10, minHeight: 48, marginTop: 8, justifyContent: 'center' }]}
                accessibilityLabel="Already use Glintick? Sign in to restore your data"
              >
                <Icon name="cloud-download-outline" size={18} color={C.amber} />
                <Text style={{ color: C.amber, fontWeight: '700', fontSize: T.body }}>Already use Glintick? Sign in to restore</Text>
              </Press>
            ) : null}
          </>
        )}

        {step === 1 && (
          <>
            <Text accessibilityRole="header" style={[s.h1, { fontSize: 26 }]}>Pick what to watch</Text>
            <Text style={[s.dim, { fontSize: T.body, marginTop: 6, marginBottom: 14 }]}>
              <Text style={[num, { color: C.amber }]}>{picked.length}</Text> selected. Tap to add or remove.
            </Text>
            <TextInput
              style={[s.input, { marginBottom: 10 }]}
              value={query}
              onChangeText={(v) => {
                setQuery(v);
                if (!v.trim()) setHits([]);
              }}
              placeholder="Search any ticker or company"
              placeholderTextColor={C.faint}
              autoCorrect={false}
            />
            {hits.length > 0 && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                {hits.map((h) => (
                  <Chip key={h.symbol} label={`${h.symbol}`} icon={picked.includes(h.symbol) ? 'check' : 'plus'} on={picked.includes(h.symbol)} onPress={() => toggle(h.symbol)} a11y={`${h.name}, ${h.exchange}`} />
                ))}
              </View>
            )}
            {chosen.map((m) => (
              <View key={m.key} style={{ marginBottom: 16 }}>
                <Text style={{ color: C.text, fontWeight: '800', fontSize: T.caption + 1, letterSpacing: 0.8, marginBottom: 8 }}>{m.title.toUpperCase()}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {m.picks.map((sym) => (
                    <Chip key={sym} label={label(sym)} icon={picked.includes(sym) ? 'check' : undefined} on={picked.includes(sym)} onPress={() => toggle(sym)} />
                  ))}
                </View>
              </View>
            ))}
          </>
        )}

        {step === 2 && (
          <>
            <View style={{ width: 52, height: 52, borderRadius: 14, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center', marginBottom: 18 }}>
              <Icon name="bell-ring-outline" size={28} color={C.amber} />
            </View>
            <Text accessibilityRole="header" style={[s.h1, { fontSize: 26 }]}>Get told when it moves</Text>
            <Text style={[s.dim, { fontSize: T.body, marginTop: 8, lineHeight: 21 }]}>
              Set triggers on price, % change, volume, RSI or Pulse Score from any stock’s ALERTS tab. Glintick notifies you when one fires, even with the app closed.
            </Text>
            {['Price crosses a level', 'Day move beats ±3%', 'Volume spikes 2× the average', 'RSI goes overbought or oversold'].map((x) => (
              <View key={x} style={[s.row, { gap: 10, marginTop: 14 }]}>
                <Icon name="check-circle" size={18} color={C.up} />
                <Text style={s.text}>{x}</Text>
              </View>
            ))}
          </>
        )}
      </ScrollView>

      <View style={{ paddingHorizontal: 20, gap: 10 }}>
        {step < 2 ? (
          <Press onPress={next} disabled={step === 0 && markets.length === 0} style={s.btn}>
            <Text style={s.btnText}>{step === 0 ? 'CONTINUE' : `WATCH ${picked.length || 'DEFAULTS'}`}</Text>
          </Press>
        ) : (
          <>
            <Press onPress={() => finish(true)} style={[s.btn, s.row, { gap: 8 }]}>
              <Icon name="bell-outline" size={18} color={C.onAmber} />
              <Text style={s.btnText}>ALLOW NOTIFICATIONS</Text>
            </Press>
            <Press onPress={() => finish(false)} style={[s.card, { minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
              <Text style={[s.dim, { fontWeight: '700' }]}>Not now</Text>
            </Press>
          </>
        )}
        {step > 0 && (
          <Press onPress={() => setStep((st) => (st === 2 ? 1 : 0))} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={[s.dim, { fontWeight: '600' }]}>Back</Text>
          </Press>
        )}
      </View>
    </View>
  );
}
