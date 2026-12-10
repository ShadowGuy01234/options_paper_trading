export const REDIS_KEYS = {
  STREAM_TICKS: 'stream:ticks',
  STREAM_MAX_LEN: 5000,

  PUBSUB_CANDLES: 'pubsub:candles',
  PUBSUB_PATTERNS: 'pubsub:patterns',
  PUBSUB_ORDERS: 'pubsub:orders',
  PUBSUB_AI_ALERTS: 'pubsub:ai_alerts',
  PUBSUB_MACRO: 'pubsub:macro',
  PUBSUB_INDICES: 'pubsub:indices',
  PUBSUB_CHAIN: 'pubsub:chain',
  PUBSUB_OI_SHIFTS: 'pubsub:oi_shifts',

  CACHE_INDICES: 'cache:indices',
  CACHE_MACRO: 'cache:macro',
  CACHE_REPLAY_STATUS: 'cache:replay:status',

  cacheQuote: (symbol: string): string => `cache:quote:${symbol.toUpperCase()}`,
  cacheChain: (symbol: string, expiry: string): string =>
    `cache:chain:${symbol.toUpperCase()}:${expiry}`,
  cacheOiShifts: (symbol: string): string => `cache:oi_shifts:${symbol.toUpperCase()}`,
  cacheCandles: (symbol: string, tf: string, mode?: 'LIVE' | 'REPLAY'): string =>
    `cache:candles:${symbol.toUpperCase()}:${tf}${mode ? `:${mode}` : ''}`,
  cachePatterns: (symbol: string, tf: string): string =>
    `cache:patterns:${symbol.toUpperCase()}:${tf}`
} as const;

export const LOT_SIZES: Record<string, number> = {
  NIFTY: 75,
  'NIFTY 50': 75,
  BANKNIFTY: 30,
  'NIFTY BANK': 30,
  FINNIFTY: 65,
  'NIFTY FIN SERVICE': 65
};

export function getLotSize(underlying: string): number {
  return LOT_SIZES[underlying.toUpperCase()] ?? 1;
}

export const TICK_SIZE = 0.05;

export function roundToTick(price: number): number {
  return Math.round(price / TICK_SIZE) * TICK_SIZE;
}

export const DEFAULT_RISK_FREE_RATE = 0.068;

export const FEE_RATES = {
  OPTION_BROKERAGE_FLAT: 20,
  EQUITY_BROKERAGE_RATE: 0.0003,
  EQUITY_BROKERAGE_CAP: 20,
  OPTION_EXCHANGE_TXN_RATE: 0.0003503,
  EQUITY_EXCHANGE_TXN_RATE: 0.0000297,
  SEBI_RATE: 0.000001,
  OPTION_SELL_STT_RATE: 0.001,
  EQUITY_SELL_STT_RATE: 0.00025,
  STAMP_DUTY_BUY_RATE: 0.00003,
  GST_RATE: 0.18
} as const;

export const SUPPORTED_TIMEFRAMES = ['1m', '5m', '15m', '1h', '1D'] as const;

export const TIMEFRAME_SECONDS: Record<(typeof SUPPORTED_TIMEFRAMES)[number], number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '1D': 86400
};

export const MACRO_TICKERS = [
  { ticker: '^GSPC', label: 'S&P 500', category: 'US_INDEX' },
  { ticker: '^IXIC', label: 'NASDAQ', category: 'US_INDEX' },
  { ticker: '^DJI', label: 'Dow Jones', category: 'US_INDEX' },
  { ticker: '^N225', label: 'Nikkei 225', category: 'ASIA_INDEX' },
  { ticker: '^HSI', label: 'Hang Seng', category: 'ASIA_INDEX' },
  { ticker: '^GDAXI', label: 'DAX', category: 'EU_INDEX' },
  { ticker: 'BZ=F', label: 'Brent Crude', category: 'COMMODITY' },
  { ticker: 'CL=F', label: 'WTI Crude', category: 'COMMODITY' },
  { ticker: 'GC=F', label: 'Gold', category: 'COMMODITY' },
  { ticker: 'SI=F', label: 'Silver', category: 'COMMODITY' },
  { ticker: 'DX-Y.NYB', label: 'DXY Dollar', category: 'FX_RATE' },
  { ticker: '^TNX', label: 'US 10Y Yield', category: 'FX_RATE' },
  { ticker: 'INR=X', label: 'USD/INR', category: 'FX_RATE' }
] as const;
