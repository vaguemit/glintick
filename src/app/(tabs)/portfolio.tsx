import React, { useEffect, useState } from 'react';
import {
  Alert as RNAlert,
  Modal,
  RefreshControl,
  ScrollView,
  Share,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useOpenStock, useContentWidth } from '../../layout';
import { CorrelationPanel } from '../../CorrelationPanel';
import { PortfolioRiskPanel } from '../../PortfolioRiskPanel';
import { SearchHit, compact, currencySymbol, fmt, pct, searchSymbols } from '../../api';
import { WeightedHeatmap } from '../../charts';
import { ticker } from '../../market';
import { HoldingLot, exportPortfolioCsv, inferCurrency, parsePortfolioCsv } from '../../portfolio';
import { useAppStore } from '../../store';
import { haptic } from '../../haptics';
import { Badge, C, Chip, EmptyState, Icon, Panel, Press, Seg, StatGrid, TextButton, num, s, tone } from '../../ui';

export default function PortfolioRoute() {
  const width = useContentWidth();
  const {
    lots,
    addLot,
    updateLot,
    removeLot,
    importLots,
    displayCurrency,
    setDisplayCurrency,
    portfolio,
    refreshAll,
  } = useAppStore();

  const [view, setView] = useState<'list' | 'map'>('list');
  const [mapMetric, setMapMetric] = useState<'day' | 'total'>('day');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Add / Edit Lot Modal
  const [lotModal, setLotModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [symInput, setSymInput] = useState('');
  const [symHits, setSymHits] = useState<SearchHit[]>([]);
  const [qtyInput, setQtyInput] = useState('');
  const [costInput, setCostInput] = useState('');
  const [dateInput, setDateInput] = useState(new Date().toISOString().slice(0, 10));
  const [lotCur, setLotCur] = useState<'INR' | 'USD'>('INR');
  const [noteInput, setNoteInput] = useState('');

  // CSV Modal
  const [csvModal, setCsvModal] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [csvMode, setCsvMode] = useState<'append' | 'replace'>('append');

  useEffect(() => {
    if (!lotModal || editingId || symInput.trim().length < 2) return;
    const t = setTimeout(() => {
      searchSymbols(symInput).then((h) => setSymHits(h.slice(0, 5))).catch(() => setSymHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [symInput, lotModal, editingId]);

  const openAddLot = (presetSym = '') => {
    setEditingId(null);
    setSymInput(presetSym);
    setSymHits([]);
    setQtyInput('');
    setCostInput('');
    setDateInput(new Date().toISOString().slice(0, 10));
    setLotCur(presetSym ? inferCurrency(presetSym) : 'INR');
    setNoteInput('');
    setLotModal(true);
  };

  const openEditLot = (lot: HoldingLot) => {
    setEditingId(lot.id);
    setSymInput(lot.symbol);
    setSymHits([]);
    setQtyInput(String(lot.qty));
    setCostInput(String(lot.avgCost));
    setDateInput(lot.buyDate);
    setLotCur(lot.currency);
    setNoteInput(lot.note ?? '');
    setLotModal(true);
  };

  const saveLot = async () => {
    const symbol = symInput.trim().toUpperCase();
    const qty = Number(qtyInput);
    const avgCost = Number(costInput);
    if (!symbol || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(avgCost) || avgCost < 0) {
      RNAlert.alert('Invalid entry', 'Enter a valid symbol, positive quantity, and cost.');
      return;
    }
    const buyDate = !Number.isNaN(Date.parse(dateInput)) ? dateInput.slice(0, 10) : new Date().toISOString().slice(0, 10);
    if (editingId) {
      await updateLot({ id: editingId, symbol, qty, avgCost, currency: lotCur, buyDate, note: noteInput.trim() || undefined });
    } else {
      await addLot({ symbol, qty, avgCost, currency: lotCur, buyDate, note: noteInput.trim() || undefined });
    }
    setLotModal(false);
  };

  const runCsvImport = async () => {
    const parsed = parsePortfolioCsv(csvText);
    if (!parsed.lots.length) {
      RNAlert.alert('Nothing imported', 'Format: symbol,qty,avgCost,YYYY-MM-DD (e.g. RELIANCE.NS,10,2850,2025-04-15)');
      return;
    }
    await importLots(parsed.lots, csvMode);
    setCsvModal(false);
    setCsvText('');
    RNAlert.alert('Imported', `Added ${parsed.lots.length} lot(s)${parsed.skipped ? ` (${parsed.skipped} skipped)` : ''}.`);
  };

  const exportCsv = async () => {
    const data = exportPortfolioCsv(lots);
    await Share.share({ message: data, title: 'Glintick Portfolio CSV' }).catch(() => undefined);
  };

  const dCur = currencySymbol(displayCurrency);
  const openStock = useOpenStock();

  return (
    <View style={s.screen}>
      <ScrollView
        contentContainerStyle={{ padding: 12, paddingBottom: 60 }}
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
      >
        <Panel
          title="Portfolio summary"
          right={<Seg options={[['INR', 'INR ₹'], ['USD', 'USD $']] as const} value={displayCurrency} onChange={setDisplayCurrency} style={{ width: 128 }} />}
        >
          <View style={s.between}>
            <View>
              <Text style={s.faint}>CURRENT VALUE</Text>
              <Text style={[num, { color: C.text, fontSize: 28, fontWeight: '800', marginTop: 2 }]}>
                {dCur}{fmt(portfolio.totalValue)}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={s.faint}>DAY P&L</Text>
              <Text style={[num, { color: tone(portfolio.dayPnl), fontSize: 15, fontWeight: '700', marginTop: 3 }]}>
                {portfolio.dayPnl >= 0 ? '+' : '-'}{dCur}{fmt(Math.abs(portfolio.dayPnl))} ({pct(portfolio.dayPnlPct)})
              </Text>
            </View>
          </View>

          <View style={{ marginTop: 10 }}>
            <StatGrid
              cols={3}
              items={[
                ['Invested', `${dCur}${fmt(portfolio.totalInvested)}`],
                [
                  'Total P&L',
                  `${portfolio.totalPnl >= 0 ? '+' : '-'}${dCur}${fmt(Math.abs(portfolio.totalPnl))} (${pct(portfolio.totalPnlPct, 1)})`,
                  tone(portfolio.totalPnl),
                ],
                [
                  'XIRR (ann.)',
                  portfolio.xirr != null ? `${portfolio.xirr >= 0 ? '+' : ''}${(portfolio.xirr * 100).toFixed(1)}%` : '—',
                  portfolio.xirr != null ? tone(portfolio.xirr) : undefined,
                ],
              ]}
            />
          </View>

          {portfolio.usdInrRate ? (
            <Text style={s.faint}>FX USD/INR {fmt(portfolio.usdInrRate, 4)} · live conversion</Text>
          ) : portfolio.missingFx ? (
            <Text style={[s.faint, { color: C.amber }]}>Waiting for USD/INR rate for cross-currency totals…</Text>
          ) : null}

          <View style={[s.row, { gap: 8, marginTop: 12 }]}>
            <Press onPress={() => openAddLot()} style={[s.btn, s.row, { flex: 1.4, gap: 6 }]}>
              <Icon name="plus" size={18} color={C.onAmber} />
              <Text style={s.btnText}>ADD LOT</Text>
            </Press>
            <Press onPress={() => { setCsvText(exportPortfolioCsv(lots)); setCsvModal(true); }} style={[s.card, s.row, { flex: 1, minHeight: 48, justifyContent: 'center', gap: 6 }]}>
              <Icon name="file-import-outline" size={16} color={C.amber} />
              <Text style={{ color: C.amber, fontWeight: '700', fontSize: 12 }}>IMPORT</Text>
            </Press>
            {lots.length > 0 && (
              <Press onPress={exportCsv} accessibilityLabel="Export portfolio as CSV" style={[s.card, { minHeight: 48, width: 48, alignItems: 'center', justifyContent: 'center', padding: 0 }]}>
                <Icon name="export-variant" size={18} color={C.dim} />
              </Press>
            )}
          </View>
        </Panel>

        {portfolio.positions.length >= 2 ? <CorrelationPanel symbols={portfolio.positions.map((p) => p.symbol)} width={width - 48} /> : null}

        {(['INR', 'USD'] as const).map((cur) => {
          const hs = portfolio.positions.filter((p) => p.currency === cur).map((p) => ({ symbol: p.symbol, qty: p.qty }));
          return hs.length ? <PortfolioRiskPanel key={cur} holdings={hs} currency={cur} /> : null;
        })}

        {portfolio.positions.length === 0 ? (
          <Panel title="Holdings">
            <EmptyState icon="briefcase-outline" title="No holdings yet" body="Log a lot or import a CSV to track INR and US positions with live day P&L, total P&L and XIRR." />
          </Panel>
        ) : (
          <>
            <View style={[s.between, { marginBottom: 10, gap: 8 }]}>
              <Seg options={[['list', 'Holdings'], ['map', 'Allocation Map']] as const} value={view} onChange={setView} style={{ flex: 1 }} />
              {view === 'map' && (
                <Seg options={[['day', 'Day %'], ['total', 'Total %']] as const} value={mapMetric} onChange={setMapMetric} style={{ width: 138 }} />
              )}
            </View>

            {view === 'map' ? (
              <Panel title="Portfolio heatmap" right={<Text style={s.faint}>size = allocation</Text>}>
                <WeightedHeatmap
                  width={width - 48}
                  onPress={openStock}
                  items={portfolio.positions.map((p) => {
                    const alloc = portfolio.totalValue > 0 ? (p.valueDisplay / portfolio.totalValue) * 100 : 0;
                    return {
                      symbol: p.symbol,
                      weight: p.valueDisplay,
                      changePct: mapMetric === 'day' ? p.changePct : p.totalPnlPct,
                      subtitle: `${alloc.toFixed(1)}% · ${compact(p.valueDisplay, displayCurrency)}`,
                    };
                  })}
                />
              </Panel>
            ) : (
              portfolio.positions.map((pos) => {
                const nCur = currencySymbol(pos.currency);
                const isOpen = expanded === pos.symbol;
                const alloc = portfolio.totalValue > 0 ? (pos.valueDisplay / portfolio.totalValue) * 100 : 0;
                return (
                  <View key={pos.symbol} style={[s.card, { marginBottom: 8 }]}>
                    <Press onPress={() => setExpanded(isOpen ? null : pos.symbol)}>
                      <View style={s.between}>
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <View style={s.row}>
                            <Text style={{ color: C.text, fontWeight: '800', fontSize: 14 }}>{ticker(pos.symbol)}</Text>
                            <Text style={[s.faint, { marginLeft: 6 }]}>{alloc.toFixed(1)}%</Text>
                          </View>
                          <Text style={s.faint} numberOfLines={1}>
                            {pos.qty} sh @ {nCur}{fmt(pos.avgCost)} · LTP {nCur}{fmt(pos.price)}
                          </Text>
                        </View>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={[num, { color: C.text, fontSize: 14, fontWeight: '700' }]}>
                            {nCur}{fmt(pos.valueNative)}
                          </Text>
                          <View style={[s.row, { gap: 6, marginTop: 3 }]}>
                            <Text style={[num, { color: tone(pos.totalPnlNative), fontSize: 12, fontWeight: '700' }]}>
                              {pos.totalPnlNative >= 0 ? '+' : '-'}{nCur}{fmt(Math.abs(pos.totalPnlNative))}
                            </Text>
                            <Badge value={pos.totalPnlPct} />
                          </View>
                        </View>
                      </View>
                    </Press>

                    {isOpen && (
                      <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 0.5, borderColor: C.line }}>
                        <View style={[s.between, { marginBottom: 8 }]}>
                          <Text style={s.faint}>
                            Day {pos.dayPnlNative >= 0 ? '+' : '-'}{nCur}{fmt(Math.abs(pos.dayPnlNative))} ({pct(pos.changePct)})
                            {pos.xirr != null ? ` · XIRR ${(pos.xirr * 100).toFixed(1)}%` : ''}
                          </Text>
                          <View style={[s.row, { marginRight: -10 }]}>
                            <TextButton label="Lot" icon="plus" a11y={`Add a lot of ${pos.symbol}`} onPress={() => openAddLot(pos.symbol)} />
                            <TextButton label="Open" icon="chevron-right" color={C.blue} a11y={`Open ${pos.symbol}`} onPress={() => openStock(pos.symbol)} />
                          </View>
                        </View>
                        {pos.lots.map((l) => (
                          <View key={l.id} style={[s.between, { paddingVertical: 6, borderTopWidth: 0.5, borderColor: C.line }]}>
                            <Press style={{ flex: 1 }} onPress={() => openEditLot(l)}>
                              <Text style={[num, { color: C.text, fontSize: 12 }]}>
                                {l.qty} × {nCur}{fmt(l.avgCost)} · {l.buyDate}
                              </Text>
                              {l.note ? <Text style={s.faint}>{l.note}</Text> : null}
                            </Press>
                            <TextButton label="Edit" a11y={`Edit lot ${l.qty} at ${fmt(l.avgCost)}`} onPress={() => openEditLot(l)} />
                            <TextButton
                              label="Delete"
                              color={C.down}
                              a11y={`Delete lot ${l.qty} at ${fmt(l.avgCost)}`}
                              onPress={() =>
                                RNAlert.alert('Delete lot?', `${l.symbol} (${l.qty} @ ${l.avgCost})`, [
                                  { text: 'Cancel', style: 'cancel' },
                                  { text: 'Delete', style: 'destructive', onPress: () => { haptic.heavy(); removeLot(l.id); } },
                                ])
                              }
                            />
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </>
        )}
      </ScrollView>

      {/* Add / Edit Lot Modal */}
      <Modal visible={lotModal} transparent animationType="slide" onRequestClose={() => setLotModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', padding: 16 }}>
          <View style={[s.card, { padding: 16 }]}>
            <Text style={[s.h2, { marginBottom: 10 }]}>{editingId ? 'Edit Lot' : 'Add Holding Lot'}</Text>
            <TextInput
              style={s.input}
              value={symInput}
              onChangeText={(t) => {
                setSymInput(t);
                if (!editingId && t.trim()) setLotCur(inferCurrency(t.trim().toUpperCase()));
              }}
              editable={!editingId}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="Symbol (e.g. RELIANCE.NS or AAPL)"
              placeholderTextColor={C.faint}
            />
            {!editingId && symHits.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }} contentContainerStyle={{ gap: 6 }}>
                {symHits.map((h) => (
                  <Chip
                    key={h.symbol}
                    label={`${h.symbol} (${h.exchange})`}
                    on={symInput.toUpperCase() === h.symbol}
                    onPress={() => {
                      setSymInput(h.symbol);
                      setLotCur(inferCurrency(h.symbol));
                      setSymHits([]);
                    }}
                  />
                ))}
              </ScrollView>
            )}

            <View style={[s.row, { gap: 8, marginTop: 10 }]}>
              <TextInput
                style={[s.input, num, { flex: 1 }]}
                value={qtyInput}
                onChangeText={setQtyInput}
                keyboardType="numeric"
                placeholder="Qty"
                placeholderTextColor={C.faint}
              />
              <TextInput
                style={[s.input, num, { flex: 1 }]}
                value={costInput}
                onChangeText={setCostInput}
                keyboardType="numeric"
                placeholder="Avg buy price"
                placeholderTextColor={C.faint}
              />
            </View>

            <View style={[s.row, { gap: 8, marginTop: 10 }]}>
              <TextInput
                style={[s.input, num, { flex: 1.3 }]}
                value={dateInput}
                onChangeText={setDateInput}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={C.faint}
              />
              <Seg options={[['INR', 'INR'], ['USD', 'USD']] as const} value={lotCur} onChange={setLotCur} style={{ flex: 1 }} />
            </View>

            <TextInput
              style={[s.input, { marginTop: 10 }]}
              value={noteInput}
              onChangeText={setNoteInput}
              placeholder="Optional note (e.g. Core SIP)"
              placeholderTextColor={C.faint}
            />

            <View style={[s.row, { gap: 10, marginTop: 14 }]}>
              <Press onPress={() => setLotModal(false)} style={[s.card, { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={s.dim}>Cancel</Text>
              </Press>
              <Press onPress={() => { haptic.success(); saveLot(); }} style={[s.btn, { flex: 1 }]}>
                <Text style={s.btnText}>SAVE LOT</Text>
              </Press>
            </View>
          </View>
        </View>
      </Modal>

      {/* CSV Import Modal */}
      <Modal visible={csvModal} transparent animationType="slide" onRequestClose={() => setCsvModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', padding: 16 }}>
          <View style={[s.card, { padding: 16 }]}>
            <Text style={[s.h2, { marginBottom: 4 }]}>Import Portfolio CSV</Text>
            <Text style={[s.faint, { marginBottom: 10 }]}>Format: symbol,qty,avgCost,YYYY-MM-DD,currency</Text>
            <Seg options={[['append', 'Append to existing'], ['replace', 'Replace all']] as const} value={csvMode} onChange={setCsvMode} style={{ marginBottom: 10 }} />
            <TextInput
              style={[s.input, num, { height: 150, textAlignVertical: 'top', fontSize: 12 }]}
              value={csvText}
              onChangeText={setCsvText}
              multiline
              autoCapitalize="characters"
              placeholder={'symbol,qty,avgCost,buyDate\nRELIANCE.NS,10,2850,2025-04-15\nAAPL,5,185,2025-02-01'}
              placeholderTextColor={C.faint}
            />
            <View style={[s.row, { gap: 10, marginTop: 14 }]}>
              <Press onPress={() => setCsvModal(false)} style={[s.card, { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={s.dim}>Cancel</Text>
              </Press>
              <Press onPress={runCsvImport} style={[s.btn, { flex: 1 }]}>
                <Text style={s.btnText}>IMPORT</Text>
              </Press>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
