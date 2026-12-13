import React from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Terminal from '../Terminal';
import { useAppStore } from '../store';

/** /terminal?symbol=INFY.NS: the keyboard-first Confluence view for web and desktop. */
export default function TerminalRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ symbol?: string }>();
  const { activeSymbols } = useAppStore();
  const raw = Array.isArray(params.symbol) ? params.symbol[0] : params.symbol;
  let symbol = raw ?? '';
  try {
    symbol = decodeURIComponent(symbol);
  } catch {
    /* keep raw */
  }
  symbol = (symbol || activeSymbols[0] || 'RELIANCE.NS').toUpperCase();

  return (
    <Terminal
      symbol={symbol}
      onSymbol={(next) => router.setParams({ symbol: next })}
      onExit={() => (router.canGoBack() ? router.back() : router.replace('/'))}
    />
  );
}
