import React from 'react';
import { FlatList, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOpenStock } from '../../layout';
import { describe } from '../../alerts';
import { haptic } from '../../haptics';
import { ticker } from '../../market';
import { useAppStore } from '../../store';
import { C, Dot, EmptyState, Icon, Press, T, TextButton, num, s } from '../../ui';
import { ServerPanel } from '../../ServerPanel';

export default function AlertsRoute() {
  const router = useRouter();
  const openStock = useOpenStock();
  const { alerts, rearmAlert, deleteAlert, server } = useAppStore();
  const sorted = [...alerts].sort((a, b) => Number(b.active) - Number(a.active) || (b.firedAt ?? 0) - (a.firedAt ?? 0));
  const watching = alerts.filter((a) => a.active).length;

  return (
    <FlatList
      data={sorted}
      keyExtractor={(a) => a.id}
      contentContainerStyle={{ padding: 12, paddingBottom: 40, flexGrow: 1 }}
      ListHeaderComponent={
        <View>
          <ServerPanel />
          {alerts.length ? (
            <View style={[s.between, { marginBottom: 10 }]}>
              <Text style={s.dim}>
                <Text style={{ color: C.blue, fontWeight: '700' }}>{watching} watching</Text> · {alerts.length - watching} fired
              </Text>
              <Text style={s.faint}>{server.health?.ok ? 'Checked by your server' : 'Checked every 15s in app'}</Text>
            </View>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        <EmptyState
          icon="bell-plus-outline"
          title="No triggers yet"
          body="Get notified when a price, % move, volume, RSI or Pulse Score crosses a level. Combine conditions with AND / OR."
          action={{ label: 'FIND A STOCK', icon: 'radar', onPress: () => router.push('/scan') }}
        />
      }
      renderItem={({ item: a }) => (
        <View style={[s.card, { marginBottom: 8, paddingVertical: 10, borderColor: a.active ? C.line : 'rgba(255,176,0,0.45)' }]}>
          <Press
            onPress={() => openStock(a.symbol)}
            accessibilityLabel={`${describe(a)}. ${a.active ? 'Watching' : 'Triggered'}. Open ${ticker(a.symbol)}`}
            style={[s.row, { gap: 10 }]}
          >
            <View style={{ width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: a.active ? 'rgba(77,163,255,0.12)' : C.amberSoft }}>
              <Icon name={a.active ? 'bell-outline' : 'bell-check'} size={18} color={a.active ? C.blue : C.amber} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[num, { color: C.text, fontSize: T.caption + 1 }]} numberOfLines={2}>{describe(a)}</Text>
              <View style={[s.row, { gap: 6, marginTop: 4 }]}>
                <Dot color={a.active ? C.blue : C.amber} size={6} />
                <Text style={{ color: a.active ? C.blue : C.amber, fontSize: T.label, fontWeight: '600' }}>
                  {a.active ? 'Watching' : `Triggered ${a.firedAt ? new Date(a.firedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}`}
                  {a.repeatMinutes ? ` · repeats every ${a.repeatMinutes}m` : ''}
                </Text>
              </View>
            </View>
          </Press>
          <View style={[s.row, { justifyContent: 'flex-end', marginTop: 4, marginRight: -6 }]}>
            {!a.active && (
              <TextButton
                label="Re-arm"
                icon="restart"
                a11y={`Re-arm ${describe(a)}`}
                onPress={() => {
                  haptic.tap();
                  rearmAlert(a.id);
                }}
              />
            )}
            <TextButton
              label="Delete"
              icon="trash-can-outline"
              color={C.down}
              a11y={`Delete ${describe(a)}`}
              onPress={() => {
                haptic.heavy();
                deleteAlert(a.id);
              }}
            />
          </View>
        </View>
      )}
    />
  );
}
