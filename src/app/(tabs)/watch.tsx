import React, { useMemo, useState } from 'react';
import {
  Alert as RNAlert,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useOpenStock, useContentWidth } from '../../layout';
import { Snapshot, currencySymbol, fmt } from '../../api';
import { isIndia, label, ticker } from '../../market';
import { useAppStore } from '../../store';
import { haptic } from '../../haptics';
import { Badge, C, Chart, Chip, EmptyState, Press, RangeBar, Seg, T, num, s, tone } from '../../ui';

type Sort = 'mine' | 'move' | 'name';

export default function WatchRoute() {
  const router = useRouter();
  const width = useContentWidth();
  const {
    watchlists,
    activeWatchlistId,
    setActiveWatchlistId,
    activeSymbols,
    createWatchlist,
    renameWatchlist,
    deleteWatchlist,
    toggleInWatchlist,
    reorderWatchlist,
    snapshots,
    sparklines,
    refreshAll,
  } = useAppStore();

  const [market, setMarket] = useState<'all' | 'in' | 'us'>('all');
  const [sort, setSort] = useState<Sort>('mine');
  const [refreshing, setRefreshing] = useState(false);
  const [modalMode, setModalMode] = useState<{ kind: 'create' | 'rename'; listId?: string } | null>(null);
  const [listName, setListName] = useState('');

  const shown = useMemo(() => {
    let l = activeSymbols.filter((x) => (market === 'all' ? true : market === 'in' ? isIndia(x) : !isIndia(x)));
    if (sort === 'move') l = [...l].sort((a, b) => (snapshots[b]?.changePct ?? -1e9) - (snapshots[a]?.changePct ?? -1e9));
    if (sort === 'name') l = [...l].sort((a, b) => ticker(a).localeCompare(ticker(b)));
    return l;
  }, [activeSymbols, market, sort, snapshots]);

  const loadedSnaps = activeSymbols.map((x) => snapshots[x]).filter((q): q is Snapshot => Boolean(q));
  const up = loadedSnaps.filter((q) => q.change > 0).length;

  const openStock = useOpenStock();

  const submitModal = async () => {
    if (!modalMode || !listName.trim()) return;
    if (modalMode.kind === 'create') await createWatchlist(listName);
    else if (modalMode.listId) await renameWatchlist(modalMode.listId, listName);
    setModalMode(null);
    setListName('');
  };

  return (
    <View style={s.screen}>
      <FlatList
        data={shown}
        keyExtractor={(x) => x}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={C.amber}
            onRefresh={async () => {
              setRefreshing(true);
              await refreshAll(true);
              setRefreshing(false);
            }}
          />
        }
        contentContainerStyle={{ padding: 12, paddingBottom: 40, flexGrow: 1 }}
        ListHeaderComponent={
          <View style={{ marginBottom: 10 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 10 }}>
              {watchlists.map((w) => {
                const on = w.id === activeWatchlistId;
                return (
                  <Press
                    key={w.id}
                    accessibilityLabel={`${w.name}, ${w.symbols.length} symbols`}
                    accessibilityHint="Long-press to rename or delete"
                    accessibilityState={{ selected: on }}
                    hitSlop={{ top: 8, bottom: 8 }}
                    onPress={() => {
                      if (!on) haptic.select();
                      setActiveWatchlistId(w.id);
                    }}
                    onLongPress={() => {
                      haptic.tap();
                      RNAlert.alert(w.name, 'Manage watchlist', [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Rename',
                          onPress: () => {
                            setListName(w.name);
                            setModalMode({ kind: 'rename', listId: w.id });
                          },
                        },
                        ...(watchlists.length > 1
                          ? [{ text: 'Delete', style: 'destructive' as const, onPress: () => { haptic.heavy(); deleteWatchlist(w.id); } }]
                          : []),
                      ]);
                    }}
                    style={[s.chip, on && s.chipOn]}
                  >
                    <Text style={{ color: on ? C.amber : C.dim, fontWeight: on ? '700' : '600', fontSize: T.caption }}>
                      {w.name} <Text style={[num, { color: on ? C.amber : C.faint }]}>{w.symbols.length}</Text>
                    </Text>
                  </Press>
                );
              })}
              <Chip
                icon="plus"
                label="New list"
                onPress={() => {
                  setListName('');
                  setModalMode({ kind: 'create' });
                }}
              />
            </ScrollView>

            <View style={[s.row, { gap: 8 }]}>
              <Seg options={[['all', 'All'], ['in', 'India'], ['us', 'Global']] as const} value={market} onChange={setMarket} style={{ flex: 1 }} />
              <Seg options={[['mine', 'My order'], ['move', '% move'], ['name', 'A-Z']] as const} value={sort} onChange={setSort} style={{ flex: 1.2 }} />
            </View>
            {loadedSnaps.length > 0 && (
              <Text style={[s.faint, { marginTop: 8 }]}>
                <Text style={{ color: C.up }}>{up} up</Text> · <Text style={{ color: C.down }}>{loadedSnaps.length - up} down</Text> · long-press to edit
              </Text>
            )}
          </View>
        }
        ListEmptyComponent={
          <EmptyState
            icon="star-plus-outline"
            title={activeSymbols.length ? 'Nothing matches this filter' : 'This list is empty'}
            body={activeSymbols.length ? 'Switch to All to see every symbol in the list.' : 'Search any NSE, BSE or US ticker and tap Watch, or star a stock from its detail page.'}
            action={activeSymbols.length ? { label: 'SHOW ALL', onPress: () => setMarket('all') } : { label: 'SEARCH STOCKS', icon: 'magnify', onPress: () => router.push('/scan') }}
          />
        }
        renderItem={({ item, index }) => {
          const snap = snapshots[item];
          const sp = sparklines[item];
          const price = snap?.price ?? sp?.last;
          const chg = snap?.change ?? sp?.change ?? 0;
          const chgPct = snap?.changePct ?? sp?.changePct;
          const cur = currencySymbol(snap?.currency ?? sp?.currency);
          const name = snap?.name ?? sp?.name;
          const exch = snap?.exchange ?? sp?.exchange;
          const low = snap?.low ?? sp?.low;
          const high = snap?.high ?? sp?.high;
          const wk52Low = snap?.wk52Low ?? sp?.wk52Low;
          const wk52High = snap?.wk52High ?? sp?.wk52High;
          const col = tone(chg);

          return (
            <Press
              onPress={() => openStock(item)}
              accessibilityLabel={`${label(item)}${price != null ? `, ${cur}${fmt(price)}` : ''}${chgPct != null ? `, ${chgPct >= 0 ? 'up' : 'down'} ${Math.abs(chgPct).toFixed(2)} percent` : ''}`}
              accessibilityHint="Opens details. Long-press for list actions"
              onLongPress={() => {
                haptic.tap();
                RNAlert.alert(ticker(item), 'Watchlist actions', [
                  { text: 'Cancel', style: 'cancel' },
                  ...(sort === 'mine' && index > 0
                    ? [{ text: 'Move to top', onPress: () => reorderWatchlist([item, ...activeSymbols.filter((x) => x !== item)]) }]
                    : []),
                  { text: 'Remove', style: 'destructive' as const, onPress: () => { haptic.heavy(); toggleInWatchlist(item); } },
                ]);
              }}
              scaleTo={0.985}
              style={[s.card, { marginBottom: 8 }]}
            >
              <View style={s.between}>
                <View style={{ flex: 1.25, paddingRight: 6 }}>
                  <Text style={{ color: C.text, fontWeight: '800', fontSize: 14, letterSpacing: 0.3 }}>{label(item)}</Text>
                  <Text style={s.faint} numberOfLines={1}>{name ? `${name} · ${exch}` : 'Loading…'}</Text>
                </View>
                {sp && sp.series.length > 1 ? (
                  <Chart data={sp.series} color={col} width={Math.min(84, width * 0.2)} height={34} base={sp.prevClose} />
                ) : (
                  <View style={{ width: Math.min(84, width * 0.2), height: 34 }} />
                )}
                <View style={{ flex: 1, alignItems: 'flex-end' }}>
                  <Text style={[num, { color: C.text, fontSize: 15, fontWeight: '700' }]}>
                    {price != null ? `${cur}${fmt(price)}` : '—'}
                  </Text>
                  {chgPct != null && <View style={{ marginTop: 3 }}><Badge value={chgPct} solid /></View>}
                </View>
              </View>
              {wk52High != null && wk52Low != null && Number.isFinite(wk52High) && price != null && (
                <View style={[s.row, { marginTop: 9, gap: 8 }]}>
                  <Text style={[num, s.faint, { width: 46 }]}>52W</Text>
                  <View style={{ flex: 1 }}><RangeBar low={wk52Low} high={wk52High} value={price} compactView /></View>
                  <Text style={[num, s.faint, { width: 140, textAlign: 'right' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>D {fmt(low)}–{fmt(high)}</Text>
                </View>
              )}
            </Press>
          );
        }}
      />

      <Modal visible={Boolean(modalMode)} transparent animationType="fade" onRequestClose={() => setModalMode(null)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'center', padding: 20 }}>
          <View style={[s.card, { padding: 16 }]}>
            <Text style={[s.h2, { marginBottom: 10 }]}>{modalMode?.kind === 'create' ? 'New Watchlist' : 'Rename Watchlist'}</Text>
            <TextInput
              style={s.input}
              value={listName}
              onChangeText={setListName}
              placeholder="e.g. Swing Trades, US Tech"
              placeholderTextColor={C.faint}
              autoFocus
            />
            <View style={[s.row, { gap: 10, marginTop: 14 }]}>
              <Press onPress={() => setModalMode(null)} containerStyle={{ flex: 1 }} style={[s.card, { minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={[s.dim, { fontWeight: '700' }]}>Cancel</Text>
              </Press>
              <Press
                onPress={() => {
                  haptic.success();
                  submitModal();
                }}
                disabled={!listName.trim()}
                containerStyle={{ flex: 1 }}
                style={s.btn}
              >
                <Text style={s.btnText}>SAVE</Text>
              </Press>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
