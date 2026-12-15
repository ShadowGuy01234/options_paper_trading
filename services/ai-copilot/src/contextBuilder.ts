import type { Redis } from 'ioredis';
import type pg from 'pg';
import {
  DEFAULT_LEGACY_USER_ID,
  REDIS_KEYS,
  type Candle,
  type CandleSeriesResponse,
  type IndexQuote,
  type IndicatorSnapshot,
  type MacroSnapshot,
  type OptionChainAnalytics,
  type PatternHit,
  type Position,
  type Timeframe
} from '@paper-trade/shared';

export interface MarketContextBundle {
  symbol: string;
  spot: number;
  vix: number | null;
  candles5m: Candle[];
  latestIndicator?: IndicatorSnapshot;
  chain?: OptionChainAnalytics;
  macro?: MacroSnapshot;
  recentPatterns: PatternHit[];
  positions: Position[];
}

export async function assembleMarketContext(
  redis: Redis,
  pool: pg.Pool,
  symbol = 'NIFTY 50',
  mode: 'LIVE' | 'REPLAY' = 'REPLAY',
  userId = DEFAULT_LEGACY_USER_ID
): Promise<MarketContextBundle> {
  const upper = symbol.toUpperCase();
  const chainSym = upper.includes('BANK')
    ? 'BANKNIFTY'
    : upper.includes('FIN')
      ? 'FINNIFTY'
      : 'NIFTY';

  const [indicesRaw, macroRaw, candlesRaw, chainRaw, patternsRaw] = await Promise.all([
    redis.get(REDIS_KEYS.CACHE_INDICES),
    redis.get(REDIS_KEYS.CACHE_MACRO),
    redis.get(REDIS_KEYS.cacheCandles(upper, '5m')),
    redis.get(REDIS_KEYS.cacheChain(chainSym, 'latest')),
    redis.get(REDIS_KEYS.cachePatterns(upper, '5m'))
  ]);

  let spot = 0;
  let vix: number | null = null;
  if (indicesRaw) {
    const env = JSON.parse(indicesRaw) as { payload?: IndexQuote[] };
    const idx = env.payload?.find((x) => x.symbol.toUpperCase() === upper);
    if (idx) spot = idx.last;
    const vixRow = env.payload?.find((x) => x.symbol.toUpperCase() === 'INDIA VIX');
    if (vixRow) vix = vixRow.last;
  }

  let macro: MacroSnapshot | undefined;
  if (macroRaw) {
    const env = JSON.parse(macroRaw) as { payload?: MacroSnapshot };
    macro = env.payload;
  }

  let candles5m: Candle[] = [];
  let latestIndicator: IndicatorSnapshot | undefined;
  if (candlesRaw) {
    const parsed = JSON.parse(candlesRaw) as CandleSeriesResponse;
    candles5m = parsed.candles.slice(-40);
    latestIndicator = parsed.indicators[parsed.indicators.length - 1];
    if (spot <= 0 && candles5m.length > 0) {
      spot = candles5m[candles5m.length - 1]!.close;
    }
  }

  const chain: OptionChainAnalytics | undefined = chainRaw
    ? (JSON.parse(chainRaw) as OptionChainAnalytics)
    : undefined;
  if (spot <= 0 && chain) spot = chain.spotPrice;

  const recentPatterns: PatternHit[] = patternsRaw ? (JSON.parse(patternsRaw) as PatternHit[]) : [];

  const posRes = await pool
    .query<{
      id: string;
      account_id: string;
      mode: 'LIVE' | 'REPLAY';
      instrument_key: string;
      instrument_type: Position['instrumentType'];
      underlying: string;
      strike: string | null;
      option_type: Position['optionType'];
      expiry: string | null;
      net_qty: number;
      avg_price: string;
      blocked_margin: string;
      realized_pnl: string;
      sl_price: string | null;
      target_price: string | null;
      updated_at: Date;
    }>(
      `SELECT p.* FROM positions p
       JOIN accounts a ON a.id = p.account_id
       WHERE p.mode = $1 AND a.user_id = $2 AND p.net_qty <> 0`,
      [mode, userId]
    )
    .catch(() => ({ rows: [] }));

  const positions: Position[] = posRes.rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    mode: r.mode,
    instrumentKey: r.instrument_key,
    instrumentType: r.instrument_type,
    underlying: r.underlying,
    strike: r.strike !== null ? Number(r.strike) : null,
    optionType: r.option_type,
    expiry: r.expiry,
    netQty: Number(r.net_qty),
    avgPrice: Number(r.avg_price),
    blockedMargin: Number(r.blocked_margin),
    realizedPnl: Number(r.realized_pnl),
    slPrice: r.sl_price !== null ? Number(r.sl_price) : null,
    targetPrice: r.target_price !== null ? Number(r.target_price) : null,
    updatedAt: new Date(r.updated_at).toISOString()
  }));

  return {
    symbol: upper,
    spot,
    vix,
    candles5m,
    latestIndicator,
    chain,
    macro,
    recentPatterns,
    positions
  };
}

export async function fetchRangeCandles(
  pool: pg.Pool,
  symbol: string,
  timeframe: Timeframe,
  fromTs: number,
  toTs: number
): Promise<{ bars: Candle[]; hits: PatternHit[] }> {
  const upper = symbol.toUpperCase();
  const cRes = await pool.query<{
    symbol: string;
    timeframe: Timeframe;
    ts: Date;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    vwap: string | null;
    is_closed: boolean;
  }>(
    `SELECT symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed
     FROM candles
     WHERE symbol = $1 AND timeframe = $2
       AND ts >= to_timestamp($3) AND ts <= to_timestamp($4)
     ORDER BY ts ASC
     LIMIT 1000`,
    [upper, timeframe, fromTs, toTs]
  );

  const bars: Candle[] = cRes.rows.map((r) => ({
    symbol: r.symbol,
    timeframe: r.timeframe,
    ts: Math.floor(new Date(r.ts).getTime() / 1000),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
    vwap: r.vwap !== null ? Number(r.vwap) : undefined,
    isClosed: r.is_closed
  }));

  const hRes = await pool.query<{
    id: string;
    pattern_config_id: string;
    pattern_name: string;
    symbol: string;
    timeframe: Timeframe;
    candle_ts: string;
    direction: PatternHit['direction'];
    confidence: string;
    confluence_tags: string[];
  }>(
    `SELECT h.id, h.pattern_config_id, c.name AS pattern_name, h.symbol, h.timeframe,
            EXTRACT(EPOCH FROM h.candle_ts)::bigint AS candle_ts,
            h.direction, h.confidence, h.confluence_tags
     FROM pattern_hits h
     JOIN pattern_configs c ON c.id = h.pattern_config_id
     WHERE h.symbol = $1 AND h.timeframe = $2
       AND h.candle_ts >= to_timestamp($3) AND h.candle_ts <= to_timestamp($4)
     ORDER BY h.candle_ts ASC`,
    [upper, timeframe, fromTs, toTs]
  );

  const hits: PatternHit[] = hRes.rows.map((r) => ({
    id: r.id,
    patternConfigId: r.pattern_config_id,
    patternName: r.pattern_name,
    symbol: r.symbol,
    timeframe: r.timeframe,
    candleTs: Number(r.candle_ts),
    direction: r.direction,
    confidence: Number(r.confidence),
    confluenceTags: r.confluence_tags ?? []
  }));

  return { bars, hits };
}
