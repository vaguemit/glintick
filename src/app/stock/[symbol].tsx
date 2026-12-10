import React from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Detail from '../../Detail';
import { useAppStore } from '../../store';

export default function StockDetailRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ symbol: string }>();
  const rawSymbol = Array.isArray(params.symbol) ? params.symbol[0] : params.symbol ?? '';
  let symbol = rawSymbol;
  try {
    symbol = decodeURIComponent(rawSymbol);
  } catch {
    symbol = rawSymbol;
  }

  const { isWatched, toggleInWatchlist, reloadAlerts } = useAppStore();

  return (
    <Detail
      key={symbol}
      symbol={symbol}
      onBack={() => router.back()}
      onOpen={(nextSym) => router.push({ pathname: '/stock/[symbol]', params: { symbol: nextSym } })}
      inList={isWatched(symbol)}
      onToggleList={() => toggleInWatchlist(symbol)}
      onChanged={reloadAlerts}
    />
  );
}
