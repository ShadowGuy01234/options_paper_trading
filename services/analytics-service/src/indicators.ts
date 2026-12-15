import type { Candle, IndicatorSnapshot } from '@paper-trade/shared';

function computeEmaSeries(values: number[], period: number): Array<number | undefined> {
  const result: Array<number | undefined> = new Array(values.length).fill(undefined);
  if (values.length < period) return result;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i]!;
  }
  let ema = sum / period;
  result[period - 1] = Number(ema.toFixed(4));

  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i]! * k + ema * (1 - k);
    result[i] = Number(ema.toFixed(4));
  }
  return result;
}

function computeRsiSeries(closes: number[], period = 14): Array<number | undefined> {
  const result: Array<number | undefined> = new Array(closes.length).fill(undefined);
  if (closes.length <= period) return result;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const delta = closes[i]! - closes[i - 1]!;
    if (delta > 0) avgGain += delta;
    else avgLoss += Math.abs(delta);
  }
  avgGain /= period;
  avgLoss /= period;

  const toRsi = (g: number, l: number) =>
    l === 0 ? 100 : Number((100 - 100 / (1 + g / l)).toFixed(2));

  result[period] = toRsi(avgGain, avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i]! - closes[i - 1]!;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = toRsi(avgGain, avgLoss);
  }

  return result;
}

function computeAtrSeries(candles: Candle[], period = 14): Array<number | undefined> {
  const result: Array<number | undefined> = new Array(candles.length).fill(undefined);
  if (candles.length <= period) return result;

  const trs: number[] = [candles[0]!.high - candles[0]!.low];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i]!;
    const prevClose = candles[i - 1]!.close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }

  let atr = trs.slice(1, period + 1).reduce((a, b) => a + b, 0) / period;
  result[period] = Number(atr.toFixed(4));

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]!) / period;
    result[i] = Number(atr.toFixed(4));
  }

  return result;
}

export function computeIndicators(candles: Candle[]): IndicatorSnapshot[] {
  if (candles.length === 0) return [];
  const closes = candles.map((c) => c.close);

  const ema9 = computeEmaSeries(closes, 9);
  const ema21 = computeEmaSeries(closes, 21);
  const ema50 = computeEmaSeries(closes, 50);
  const ema12 = computeEmaSeries(closes, 12);
  const ema26 = computeEmaSeries(closes, 26);
  const rsi14 = computeRsiSeries(closes, 14);
  const atr14 = computeAtrSeries(candles, 14);

  // MACD line & 9-period signal
  const macdLine: Array<number | undefined> = closes.map((_, i) =>
    ema12[i] !== undefined && ema26[i] !== undefined
      ? Number((ema12[i]! - ema26[i]!).toFixed(4))
      : undefined
  );
  const validMacdIndices: number[] = [];
  const validMacdVals: number[] = [];
  macdLine.forEach((v, idx) => {
    if (v !== undefined) {
      validMacdIndices.push(idx);
      validMacdVals.push(v);
    }
  });
  const macdSignalCompact = computeEmaSeries(validMacdVals, 9);
  const macdSignal = new Array<number | undefined>(closes.length).fill(undefined);
  validMacdIndices.forEach((origIdx, compactIdx) => {
    macdSignal[origIdx] = macdSignalCompact[compactIdx];
  });

  // Session VWAP (IST day boundary) + O(1) rolling Bollinger Bands (20, 2)
  const IST_OFFSET = 19800;
  let cumPv = 0;
  let cumVol = 0;
  let prevDayKey = -1;
  let bbSum = 0;
  let bbSumSq = 0;

  return candles.map((c, idx) => {
    const dayKey = Math.floor((c.ts + IST_OFFSET) / 86400);
    if (dayKey !== prevDayKey) {
      cumPv = 0;
      cumVol = 0;
      prevDayKey = dayKey;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(1, c.volume);
    cumPv += typical * vol;
    cumVol += vol;
    const vwap = c.vwap ?? Number((cumPv / cumVol).toFixed(2));

    bbSum += c.close;
    bbSumSq += c.close * c.close;
    if (idx >= 20) {
      const old = candles[idx - 20]!.close;
      bbSum -= old;
      bbSumSq -= old * old;
    }

    let bb: IndicatorSnapshot['bb'];
    if (idx >= 19) {
      const mean = bbSum / 20;
      const variance = Math.max(0, bbSumSq / 20 - mean * mean);
      const std = Math.sqrt(variance);
      bb = {
        upper: Number((mean + 2 * std).toFixed(2)),
        middle: Number(mean.toFixed(2)),
        lower: Number((mean - 2 * std).toFixed(2))
      };
    }

    let macd: IndicatorSnapshot['macd'];
    if (macdLine[idx] !== undefined && macdSignal[idx] !== undefined) {
      macd = {
        macd: macdLine[idx]!,
        signal: macdSignal[idx]!,
        histogram: Number((macdLine[idx]! - macdSignal[idx]!).toFixed(4))
      };
    }

    return {
      ts: c.ts,
      ema9: ema9[idx],
      ema21: ema21[idx],
      ema50: ema50[idx],
      rsi14: rsi14[idx],
      macd,
      bb,
      atr14: atr14[idx],
      vwap
    };
  });
}
