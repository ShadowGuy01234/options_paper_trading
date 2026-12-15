import {
  SUPPORTED_TIMEFRAMES,
  TIMEFRAME_SECONDS,
  type Candle,
  type Timeframe
} from '@paper-trade/shared';

export interface AggregationResult {
  updated: Candle;
  closedBar: Candle | null;
}

export class CandleAggregator {
  private readonly series = new Map<string, Candle[]>();
  private readonly maxBarsInMemory = 600;

  private key(symbol: string, tf: Timeframe): string {
    return `${symbol.toUpperCase()}:${tf}`;
  }

  seedSeries(symbol: string, tf: Timeframe, bars: Candle[]): void {
    const sorted = [...bars].sort((a, b) => a.ts - b.ts).slice(-this.maxBarsInMemory);
    this.series.set(this.key(symbol, tf), sorted);
  }

  resetSeriesForReplay(symbol: string, tf: Timeframe): void {
    this.series.delete(this.key(symbol, tf));
  }

  resetAll(): void {
    this.series.clear();
  }

  getSeries(symbol: string, tf: Timeframe): Candle[] {
    return this.series.get(this.key(symbol, tf)) ?? [];
  }

  ingestDailyTick(symbol: string, price: number, tsSeconds: number, volumeDelta = 0): void {
    this.ingestForTimeframe(symbol, '1D', price, tsSeconds, volumeDelta);
  }

  ingestTick(
    symbol: string,
    price: number,
    tsSeconds: number,
    volumeDelta = 0
  ): Record<Timeframe, AggregationResult> {
    const out = {} as Record<Timeframe, AggregationResult>;
    for (const tf of SUPPORTED_TIMEFRAMES) {
      out[tf] = this.ingestForTimeframe(symbol, tf, price, tsSeconds, volumeDelta);
    }
    return out;
  }

  private ingestForTimeframe(
    symbol: string,
    tf: Timeframe,
    price: number,
    tsSeconds: number,
    volumeDelta: number
  ): AggregationResult {
    const IST_OFFSET = 19800;
    const interval = TIMEFRAME_SECONDS[tf];
    const bucketTs =
      tf === '1D'
        ? Math.floor((tsSeconds + IST_OFFSET) / 86400) * 86400 - IST_OFFSET
        : Math.floor(tsSeconds / interval) * interval;
    const k = this.key(symbol, tf);
    const list = this.series.get(k) ?? [];
    const last = list[list.length - 1];

    if (!last || bucketTs > last.ts) {
      let closedBar: Candle | null = null;
      if (last && !last.isClosed) {
        last.isClosed = true;
        closedBar = { ...last };
      }
      const nextBar: Candle = {
        symbol: symbol.toUpperCase(),
        timeframe: tf,
        ts: bucketTs,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: Math.max(0, volumeDelta),
        isClosed: false
      };
      list.push(nextBar);
      if (list.length > this.maxBarsInMemory) {
        list.shift();
      }
      this.series.set(k, list);
      return { updated: { ...nextBar }, closedBar };
    }

    if (bucketTs === last.ts) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
      last.volume += Math.max(0, volumeDelta);
      return { updated: { ...last }, closedBar: null };
    }

    // Out-of-order older tick: return latest snapshot untouched
    return { updated: { ...last }, closedBar: null };
  }
}
