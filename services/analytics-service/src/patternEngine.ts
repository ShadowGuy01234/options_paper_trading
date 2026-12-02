import type {
  BasePatternName,
  Candle,
  IndicatorSnapshot,
  OptionChainAnalytics,
  PatternConfig,
  PatternDirection,
  PatternHit
} from '@paper-trade/shared';

function barMetrics(c: Candle) {
  const range = Math.max(0.0001, c.high - c.low);
  const body = Math.abs(c.close - c.open);
  const upperWick = c.high - Math.max(c.open, c.close);
  const lowerWick = Math.min(c.open, c.close) - c.low;
  const isBull = c.close > c.open;
  const isBear = c.close < c.open;
  return { range, body, upperWick, lowerWick, isBull, isBear };
}

function matchBasePattern(
  base: BasePatternName,
  candles: Candle[],
  rules: PatternConfig['rules']
): { matched: boolean; direction: PatternDirection; baseConfidence: number } {
  const len = candles.length;
  if (len === 0) return { matched: false, direction: 'NEUTRAL', baseConfidence: 0 };

  const cur = candles[len - 1]!;
  const prev = len >= 2 ? candles[len - 2] : undefined;
  const prev2 = len >= 3 ? candles[len - 3] : undefined;
  const m = barMetrics(cur);
  if (cur.high - cur.low < 0.5) {
    return { matched: false, direction: 'NEUTRAL', baseConfidence: 0 };
  }

  switch (base) {
    case 'BULLISH_PINBAR_HAMMER': {
      const minWickToBody = rules.minWickToBody ?? 2.0;
      const maxOpposite = rules.maxOppositeWickRatio ?? 0.25;
      const effectiveBody = Math.max(m.body, m.range * 0.05);
      const ok =
        m.lowerWick / effectiveBody >= minWickToBody &&
        m.upperWick / m.range <= maxOpposite &&
        m.range > 0;
      return { matched: ok, direction: 'BULLISH', baseConfidence: ok ? 0.78 : 0 };
    }

    case 'BEARISH_SHOOTING_STAR': {
      const minWickToBody = rules.minWickToBody ?? 2.0;
      const maxOpposite = rules.maxOppositeWickRatio ?? 0.25;
      const effectiveBody = Math.max(m.body, m.range * 0.05);
      const ok =
        m.upperWick / effectiveBody >= minWickToBody &&
        m.lowerWick / m.range <= maxOpposite &&
        m.range > 0;
      return { matched: ok, direction: 'BEARISH', baseConfidence: ok ? 0.78 : 0 };
    }

    case 'BULLISH_ENGULFING': {
      if (!prev) return { matched: false, direction: 'BULLISH', baseConfidence: 0 };
      const pm = barMetrics(prev);
      const minBodyRatio = rules.minBodyRatio ?? 0.5;
      const ok =
        pm.isBear &&
        m.isBull &&
        cur.open <= prev.close &&
        cur.close >= prev.open &&
        m.body / m.range >= minBodyRatio;
      return { matched: ok, direction: 'BULLISH', baseConfidence: ok ? 0.8 : 0 };
    }

    case 'BEARISH_ENGULFING': {
      if (!prev) return { matched: false, direction: 'BEARISH', baseConfidence: 0 };
      const pm = barMetrics(prev);
      const minBodyRatio = rules.minBodyRatio ?? 0.5;
      const ok =
        pm.isBull &&
        m.isBear &&
        cur.open >= prev.close &&
        cur.close <= prev.open &&
        m.body / m.range >= minBodyRatio;
      return { matched: ok, direction: 'BEARISH', baseConfidence: ok ? 0.8 : 0 };
    }

    case 'INSIDE_BAR': {
      if (!prev) return { matched: false, direction: 'NEUTRAL', baseConfidence: 0 };
      const ok = cur.high <= prev.high && cur.low >= prev.low && cur.high - cur.low < prev.high - prev.low;
      return { matched: ok, direction: 'NEUTRAL', baseConfidence: ok ? 0.7 : 0 };
    }

    case 'NR7': {
      if (len < 7) return { matched: false, direction: 'NEUTRAL', baseConfidence: 0 };
      const last7 = candles.slice(-7);
      const curRange = cur.high - cur.low;
      const ok = last7.slice(0, 6).every((b) => curRange < b.high - b.low);
      return { matched: ok, direction: 'NEUTRAL', baseConfidence: ok ? 0.72 : 0 };
    }

    case 'DOJI': {
      const maxBodyToRange = rules.maxBodyToRange ?? 0.12;
      const ok = m.body / m.range <= maxBodyToRange;
      return { matched: ok, direction: 'NEUTRAL', baseConfidence: ok ? 0.65 : 0 };
    }

    case 'DRAGONFLY_DOJI': {
      const maxBodyToRange = rules.maxBodyToRange ?? 0.12;
      const ok = m.body / m.range <= maxBodyToRange && m.lowerWick >= m.range * 0.6 && m.upperWick <= m.range * 0.15;
      return { matched: ok, direction: 'BULLISH', baseConfidence: ok ? 0.76 : 0 };
    }

    case 'GRAVESTONE_DOJI': {
      const maxBodyToRange = rules.maxBodyToRange ?? 0.12;
      const ok = m.body / m.range <= maxBodyToRange && m.upperWick >= m.range * 0.6 && m.lowerWick <= m.range * 0.15;
      return { matched: ok, direction: 'BEARISH', baseConfidence: ok ? 0.76 : 0 };
    }

    case 'MORNING_STAR': {
      if (!prev || !prev2) return { matched: false, direction: 'BULLISH', baseConfidence: 0 };
      const m1 = barMetrics(prev2);
      const m2 = barMetrics(prev);
      const ok =
        m1.isBear &&
        m1.body / m1.range >= 0.45 &&
        m2.body <= m1.body * 0.45 &&
        m.isBull &&
        cur.close >= (prev2.open + prev2.close) / 2;
      return { matched: ok, direction: 'BULLISH', baseConfidence: ok ? 0.84 : 0 };
    }

    case 'EVENING_STAR': {
      if (!prev || !prev2) return { matched: false, direction: 'BEARISH', baseConfidence: 0 };
      const m1 = barMetrics(prev2);
      const m2 = barMetrics(prev);
      const ok =
        m1.isBull &&
        m1.body / m1.range >= 0.45 &&
        m2.body <= m1.body * 0.45 &&
        m.isBear &&
        cur.close <= (prev2.open + prev2.close) / 2;
      return { matched: ok, direction: 'BEARISH', baseConfidence: ok ? 0.84 : 0 };
    }
  }
}

export function detectPatternsForCandle(params: {
  configs: PatternConfig[];
  candles: Candle[];
  indicators: IndicatorSnapshot[];
  chain?: OptionChainAnalytics;
}): PatternHit[] {
  const { configs, candles, indicators, chain } = params;
  if (candles.length === 0) return [];

  const cur = candles[candles.length - 1]!;
  const curInd = indicators[indicators.length - 1];
  const avgVol20 =
    candles.slice(-20).reduce((acc, c) => acc + c.volume, 0) / Math.min(20, candles.length);

  // Compute contextual confluence tags
  const confluenceTags: string[] = [];
  if (curInd?.vwap && Math.abs(cur.close - curInd.vwap) / cur.close <= 0.0025) {
    confluenceTags.push('VWAP');
  }
  if (chain) {
    if (Math.abs(cur.close - chain.maxPain) / cur.close <= 0.0035) {
      confluenceTags.push('MAX_PAIN');
    }
    if (chain.topPutWalls.some((w) => Math.abs(cur.close - w.strike) / cur.close <= 0.0035)) {
      confluenceTags.push('PUT_OI_WALL');
    }
    if (chain.topCallWalls.some((w) => Math.abs(cur.close - w.strike) / cur.close <= 0.0035)) {
      confluenceTags.push('CALL_OI_WALL');
    }
  }
  if (avgVol20 > 0 && cur.volume >= avgVol20 * 1.3) {
    confluenceTags.push('HIGH_VOLUME');
  }

  const hits: PatternHit[] = [];

  for (const cfg of configs) {
    if (!cfg.enabled || !cfg.timeframes.includes(cur.timeframe)) continue;

    const baseResult = matchBasePattern(cfg.basePattern, candles, cfg.rules);
    if (!baseResult.matched) continue;

    if (
      cfg.rules.minVolumeRatioVs20SMA &&
      avgVol20 > 0 &&
      cur.volume / avgVol20 < cfg.rules.minVolumeRatioVs20SMA
    ) {
      continue;
    }

    if (cfg.rules.trendFilter === 'ABOVE_EMA21' && curInd?.ema21 && cur.close < curInd.ema21) {
      continue;
    }
    if (cfg.rules.trendFilter === 'BELOW_EMA21' && curInd?.ema21 && cur.close > curInd.ema21) {
      continue;
    }
    if (
      cfg.rules.requireConfluence &&
      cfg.rules.requireConfluence.length > 0 &&
      !cfg.rules.requireConfluence.some((tag) => confluenceTags.includes(tag))
    ) {
      continue;
    }

    const bonus = Math.min(0.15, confluenceTags.length * 0.04);
    hits.push({
      patternConfigId: cfg.id,
      patternName: cfg.name,
      symbol: cur.symbol,
      timeframe: cur.timeframe,
      candleTs: cur.ts,
      direction: baseResult.direction,
      confidence: Number(Math.min(0.99, baseResult.baseConfidence + bonus).toFixed(4)),
      confluenceTags
    });
  }

  return hits;
}
