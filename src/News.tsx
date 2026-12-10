import React, { useEffect, useState } from 'react';
import { View, Text, Pressable, Linking } from 'react-native';
import { NewsItem, ago } from './api';
import { fetchNewsCached } from './cache';
import { C, Empty, Loading, s } from './ui';

export function NewsList({ query, region = 'IN', limit = 12 }: { query: string; region?: 'IN' | 'US'; limit?: number }) {
  const reqKey = `${region}:${limit}:${query}`;
  const [state, setState] = useState<{ key: string; items: NewsItem[] } | null>(null);

  useEffect(() => {
    let live = true;
    fetchNewsCached(query, region, limit)
      .then((n) => live && setState({ key: reqKey, items: n }))
      .catch(() => live && setState({ key: reqKey, items: [] }));
    return () => {
      live = false;
    };
  }, [query, region, limit, reqKey]);

  if (!state || state.key !== reqKey) return <Loading />;
  if (!state.items.length) return <Empty>No headlines right now.</Empty>;

  return (
    <View>
      {state.items.map((n, i) => (
        <Pressable key={n.link + i} onPress={() => Linking.openURL(n.link)} style={({ pressed }) => [{ paddingVertical: 10, opacity: pressed ? 0.6 : 1 }, i > 0 && { borderTopWidth: 0.5, borderColor: C.line }]}>
          <Text style={{ color: C.text, fontSize: 14, lineHeight: 19 }}>{n.title}</Text>
          <Text style={[s.faint, { marginTop: 4 }]}>
            <Text style={{ color: C.amber }}>{n.source || 'News'}</Text> · {n.time ? ago(n.time) : ''}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
