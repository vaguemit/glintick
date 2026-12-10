// Connect the phone to a StockPulse server (server/index.ts) for instant alerts,
// real-time NSE/BSE prices and AI briefings. Shows exactly which of those are working.
import React, { useState } from 'react';
import { Modal, Text, TextInput, View } from 'react-native';
import { haptic } from './haptics';
import { useAppStore } from './store';
import { useCloud } from './cloud/CloudProvider';
import { C, Dot, Icon, Panel, Press, T, TextButton, s } from './ui';

function Row({ ok, label, detail }: { ok: boolean | null; label: string; detail: string }) {
  return (
    <View style={[s.row, { gap: 10, paddingVertical: 7 }]}>
      <Dot color={ok == null ? C.faint : ok ? C.up : C.amber} hollow={ok == null} size={8} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '600' }}>{label}</Text>
        <Text style={[s.faint, { marginTop: 1 }]}>{detail}</Text>
      </View>
    </View>
  );
}

export function ServerPanel() {
  const { server, connectServer } = useAppStore();
  const cloud = useCloud();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(server.cfg?.url ?? '');
  const [key, setKey] = useState(server.cfg?.key ?? '');
  const [busy, setBusy] = useState(false);
  const h = server.health;

  const save = async () => {
    setBusy(true);
    await connectServer(url.trim() ? { url, key } : null);
    setBusy(false);
    setOpen(false);
    haptic.success();
  };

  return (
    <>
      <Panel
        title="Instant alerts"
        right={server.cfg ? <TextButton label="Edit" icon="pencil-outline" onPress={() => { setUrl(server.cfg?.url ?? ''); setKey(server.cfg?.key ?? ''); setOpen(true); }} /> : undefined}
      >
        {!server.cfg ? (
          <>
            <Text style={{ color: C.text, fontSize: T.caption + 1, lineHeight: 19 }}>
              On its own, Android lets the app check triggers about every 15 minutes in the background. Connect a StockPulse server and they’re checked every few seconds, with a push notification the moment one fires. It also unlocks real-time NSE/BSE prices and AI summaries.
            </Text>
            <Press onPress={() => setOpen(true)} style={[s.btn, s.row, { gap: 8, marginTop: 12 }]}>
              <Icon name="lan-connect" size={18} color={C.onAmber} />
              <Text style={s.btnText}>CONNECT SERVER</Text>
            </Press>
          </>
        ) : (
          <>
            <Row ok={h?.ok ?? false} label={h?.ok ? 'Server connected' : 'Server unreachable'} detail={h?.ok ? `${server.cfg.url} · checks every ${Math.round((h.intervalMs || 5000) / 1000)}s` : h?.error ?? server.cfg.url} />
            {h?.ok && h.login ? (
              <Row
                ok={cloud.user ? true : h.loginRequired ? false : null}
                label={cloud.user ? 'Alerts follow your account' : h.loginRequired ? 'Sign in required' : 'Not signed in'}
                detail={
                  cloud.user
                    ? `Every phone signed in as ${cloud.user.email ?? 'you'} gets these alerts`
                    : h.loginRequired
                      ? 'This server only serves signed-in users: tap the account icon at the top'
                      : 'Sign in (account icon at the top) to share alerts across your phones'
                }
              />
            ) : null}
            <Row ok={h?.ok ? Boolean(server.push.token) : null} label={server.push.token ? 'Push notifications on' : 'Push notifications off'} detail={server.push.token ? 'Alerts reach this phone even when the app is closed' : server.push.reason ?? 'Waiting for the server'} />
            <Row ok={h?.ok ? Boolean(h.live && !h.live.error) : null} label={h?.live ? 'Real-time NSE/BSE (Angel One)' : 'NSE/BSE prices may be delayed'} detail={h?.live ? h.live.error ?? 'Live ticks for Indian stocks and indices' : 'Add Angel One SmartAPI keys to server/.env for live ticks'} />
            <Row ok={h?.ok ? h.ai : null} label={h?.ai ? 'AI briefings on' : 'AI briefings off'} detail={h?.ai ? 'Tap “AI summary” on any stock' : 'Add a free Groq API key to server/.env'} />
          </>
        )}
      </Panel>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', padding: 20 }}>
          <View style={[s.card, { padding: 16 }]}>
            <Text style={[s.h2, { marginBottom: 4 }]}>StockPulse server</Text>
            <Text style={[s.faint, { marginBottom: 12, lineHeight: 16 }]}>
              Run `npm run server` on your PC or a cloud host, then enter its address. On home Wi-Fi that’s your PC’s IP, e.g. http://192.168.1.20:8787.
            </Text>
            <TextInput style={s.input} value={url} onChangeText={setUrl} placeholder="http://192.168.1.20:8787" placeholderTextColor={C.faint} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
            <TextInput style={[s.input, { marginTop: 8 }]} value={key} onChangeText={setKey} placeholder="Server key (if you set SERVER_KEY)" placeholderTextColor={C.faint} autoCapitalize="none" autoCorrect={false} secureTextEntry />
            <View style={[s.row, { gap: 10, marginTop: 14 }]}>
              <Press onPress={() => setOpen(false)} containerStyle={{ flex: 1 }} style={[s.card, { minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={[s.dim, { fontWeight: '700' }]}>Cancel</Text>
              </Press>
              <Press onPress={save} disabled={busy} containerStyle={{ flex: 1.4 }} style={s.btn}>
                <Text style={s.btnText}>{busy ? 'CONNECTING…' : url.trim() ? 'CONNECT' : 'DISCONNECT'}</Text>
              </Press>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
