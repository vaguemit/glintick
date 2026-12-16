import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Tabs, useRouter } from 'expo-router';
import Detail from '../../Detail';
import { LIST_PANE_WIDTH, PaneWidth, useIsWide, useOpenStock, useSplit } from '../../layout';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { indiaSession, label } from '../../market';
import { TAPE_SYMBOLS, useAppStore } from '../../store';
import { useCloud } from '../../cloud/CloudProvider';
import { ProxyBanner } from '../../ProxyBanner';
import { C, EmptyState, FONT, Icon, IconName, IconButton, Press, Status, T, TickerTape, num, s } from '../../ui';

/** IST clock that advances on the minute instead of freezing at first render. */
function useIstClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const tabIcon = (on: IconName, off: IconName) =>
  function TabIcon({ color, focused }: { color: unknown; focused: boolean }) {
    return <Icon name={focused ? on : off} size={22} color={typeof color === 'string' ? color : C.dim} />;
  };

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const now = useIstClock();
  const { snapshots, alerts, toast, clearToast, isWatched, toggleInWatchlist, reloadAlerts } = useAppStore();
  const wide = useIsWide();
  const narrow = useWindowDimensions().width < 400;
  const { selected, select } = useSplit();
  const [detailWidth, setDetailWidth] = useState(0);

  const openStock = useOpenStock();

  const tapeItems = TAPE_SYMBOLS.map((sym) => {
    const snap = snapshots[sym];
    return snap ? { symbol: sym, label: label(sym), price: snap.price, changePct: snap.changePct } : null;
  }).filter(Boolean) as { symbol: string; label: string; price: number; changePct: number }[];

  const session = indiaSession(now);
  const activeAlertsCount = alerts.filter((a) => a.active).length;

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      <View style={[s.between, { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 10 }]}>
        <View style={s.row}>
          <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: C.amber, alignItems: 'center', justifyContent: 'center', marginRight: 10 }}>
            <Icon name="star-four-points" size={20} color={C.onAmber} />
          </View>
          <View>
            <Text accessibilityRole="header" style={{ color: C.text, fontSize: 18, fontWeight: '800', letterSpacing: 0.4 }}>Glintick</Text>
            <Text style={s.faint}>NSE · BSE · NYSE · Nasdaq · FX · Commodities</Text>
          </View>
        </View>
        <View style={[s.row, { gap: 2 }]}>
          <View style={{ alignItems: 'flex-end', gap: 3 }}>
            <Status live={session === 'Open'} label={session === 'Open' ? 'NSE LIVE' : `NSE ${session.toUpperCase()}`} />
            <Text style={[num, s.faint]}>
              {now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST
            </Text>
          </View>
          <AccountButton />
        </View>
      </View>

      <TickerTape items={tapeItems} onPress={openStock} />
      <ProxyBanner />

      {toast ? (
        <View
          accessibilityLiveRegion="polite"
          style={[s.row, { margin: 12, marginBottom: 0, paddingLeft: 12, paddingVertical: 4, borderRadius: 12, backgroundColor: C.amberSoft, borderWidth: 1, borderColor: C.amber, gap: 10 }]}
        >
          <Icon name="bell-ring" size={20} color={C.amber} />
          <Press onPress={() => router.push('/alerts')} containerStyle={{ flex: 1 }} style={{ paddingVertical: 6 }} accessibilityLabel={`Trigger hit: ${toast}. Open triggers`}>
            <Text style={{ color: C.amber, fontWeight: '800', fontSize: T.caption, letterSpacing: 0.6 }}>TRIGGER HIT</Text>
            <Text style={[num, { color: C.text, marginTop: 2, fontSize: T.caption + 1 }]} numberOfLines={3}>{toast}</Text>
          </Press>
          <IconButton name="close" label="Dismiss" onPress={clearToast} color={C.dim} size={18} />
        </View>
      ) : null}

      <View style={{ flex: 1, flexDirection: 'row' }}>
      <View style={wide ? { width: LIST_PANE_WIDTH, borderRightWidth: StyleSheet.hairlineWidth, borderColor: C.line } : { flex: 1 }}>
      <PaneWidth width={wide ? LIST_PANE_WIDTH : null}>
        <Tabs
          screenOptions={{
            headerShown: false,
            // Tabs are peers: switching never animates.
            animation: 'none',
            sceneStyle: { backgroundColor: C.bg },
            tabBarStyle: {
              backgroundColor: C.panel,
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: C.line,
              height: 70 + insets.bottom,
              paddingBottom: Math.max(insets.bottom, 8),
              paddingTop: 6,
            },
            tabBarActiveTintColor: C.amber,
            tabBarInactiveTintColor: C.dim,
            // Five labels must fit a 360-wide phone: a step smaller and tighter there.
            tabBarLabelStyle: narrow ? { fontSize: T.label - 1, lineHeight: 13, fontWeight: '700', letterSpacing: -0.2 } : { fontSize: T.label, lineHeight: 14, fontWeight: '700' },
            tabBarBadgeStyle: { backgroundColor: C.amber, color: C.onAmber, fontFamily: FONT.monoBold, fontSize: 10 },
          }}
        >
          <Tabs.Screen name="index" options={{ title: 'Markets', tabBarIcon: tabIcon('view-dashboard', 'view-dashboard-outline') }} />
          <Tabs.Screen name="watch" options={{ title: 'Watch', tabBarIcon: tabIcon('star', 'star-outline') }} />
          <Tabs.Screen name="portfolio" options={{ title: 'Portfolio', tabBarIcon: tabIcon('briefcase', 'briefcase-outline') }} />
          <Tabs.Screen name="scan" options={{ title: 'Scan', tabBarIcon: tabIcon('radar', 'radar') }} />
          <Tabs.Screen
            name="alerts"
            options={{
              title: 'Triggers',
              tabBarIcon: tabIcon('bell', 'bell-outline'),
              tabBarBadge: activeAlertsCount || undefined,
              tabBarAccessibilityLabel: activeAlertsCount ? `Triggers, ${activeAlertsCount} watching` : 'Triggers',
            }}
          />
        </Tabs>
      </PaneWidth>
      </View>
      {wide ? (
        <View style={{ flex: 1 }} onLayout={(e) => setDetailWidth(Math.round(e.nativeEvent.layout.width))}>
          {selected && detailWidth > 0 ? (
            <PaneWidth width={detailWidth}>
              <Detail
                key={selected}
                embedded
                symbol={selected}
                onBack={() => select(null)}
                onOpen={select}
                inList={isWatched(selected)}
                onToggleList={() => toggleInWatchlist(selected)}
                onChanged={reloadAlerts}
              />
            </PaneWidth>
          ) : (
            <View style={{ flex: 1, justifyContent: 'center' }}>
              <EmptyState icon="gesture-tap" title="Pick a stock" body="Tap anything on the left: an index, a heatmap tile, a mover or a watchlist row. Its chart and data open here." />
            </View>
          )}
        </View>
      ) : null}
      </View>
    </View>
  );
}

/** Header shortcut to Account & sync; the icon shows whether this device is backed up. */
function AccountButton() {
  const router = useRouter();
  const cloud = useCloud();
  const signedIn = !!cloud.user;
  const problem = cloud.status === 'error' || cloud.status === 'offline';
  const name: IconName = !signedIn ? 'account-circle-outline' : problem ? 'cloud-alert' : cloud.status === 'syncing' ? 'cloud-sync-outline' : 'cloud-check-outline';
  const color = !signedIn ? C.dim : problem ? C.amber : C.up;
  const label = !signedIn ? 'Account: sign in to sync' : `Account: ${cloud.status === 'synced' ? 'synced' : cloud.status}`;
  return <IconButton name={name} color={color} label={label} onPress={() => router.push('/account')} />;
}
