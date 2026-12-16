// Browser preview only: says plainly when the local data proxy (the Glintick server on port 8787)
// is down, instead of leaving every screen empty. Checks every 15 seconds; hidden on phones.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { needsWebProxy, webProxyReachable } from './api';
import { C, Icon, T, num, s } from './ui';

export function ProxyBanner() {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!needsWebProxy) return;
    let live = true;
    const check = () => void webProxyReachable().then((ok) => live && setDown(!ok));
    check();
    const t = setInterval(check, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  if (!down) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[s.row, { gap: 10, marginHorizontal: 12, marginTop: 8, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: C.down, backgroundColor: C.downBg }]}
    >
      <Icon name="lan-disconnect" size={20} color={C.down} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '700' }}>No market data: the local server isn’t running</Text>
        <Text style={[s.dim, { lineHeight: 18, marginTop: 2 }]}>
          In the browser, prices and news load through it. Start it with <Text style={[num, { color: C.text }]}>npm run server</Text>; this clears by itself within 15 seconds.
        </Text>
      </View>
    </View>
  );
}
