import type { IndexQuote, MarketMode, TradingMode, TickEnvelope } from '@paper-trade/shared';

export interface LiveQuoteEntry {
  price: number;
  spot: number;
  updatedAtMs: number;
  sourceTimestamp: string;
  mode: MarketMode;
  isStale: boolean;
}

export class PriceCache {
  private readonly quotes = new Map<string, LiveQuoteEntry>();
  private readonly spots = new Map<string, number>();

  private keyFor(instrumentKey: string, mode: TradingMode): string {
    return `${mode}:${instrumentKey.toUpperCase()}`;
  }

  getQuote(instrumentKey: string, mode?: TradingMode): LiveQuoteEntry | undefined {
    const upper = instrumentKey.toUpperCase();
    if (mode) {
      return this.quotes.get(`${mode}:${upper}`);
    }
    return this.quotes.get(`LIVE:${upper}`) ?? this.quotes.get(`REPLAY:${upper}`);
  }

  getSpot(underlying: string, mode?: TradingMode): number | undefined {
    const u = underlying.toUpperCase();
    const lookup = (m: TradingMode): number | undefined =>
      this.spots.get(`${m}:${u}`) ??
      (u === 'NIFTY' ? this.spots.get(`${m}:NIFTY 50`) : undefined) ??
      (u === 'BANKNIFTY' ? this.spots.get(`${m}:NIFTY BANK`) : undefined) ??
      (u === 'FINNIFTY' ? this.spots.get(`${m}:NIFTY FIN SERVICE`) : undefined);

    if (mode) return lookup(mode);
    return lookup('LIVE') ?? lookup('REPLAY');
  }

  setQuote(instrumentKey: string, entry: LiveQuoteEntry): void {
    const bucketMode: TradingMode = entry.mode === 'REPLAY' ? 'REPLAY' : 'LIVE';
    this.quotes.set(this.keyFor(instrumentKey, bucketMode), entry);
  }

  pruneStale(maxAgeMs = 24 * 60 * 60 * 1000): number {
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const [k, v] of this.quotes) {
      if (v.updatedAtMs < cutoff) {
        this.quotes.delete(k);
        removed++;
      }
    }
    return removed;
  }

  ingestEnvelope(envelope: TickEnvelope): string[] {
    const updatedKeys: string[] = [];
    const nowMs = Date.now();
    const bucketMode: TradingMode = envelope.mode === 'REPLAY' ? 'REPLAY' : 'LIVE';

    if (envelope.type === 'INDICES') {
      const indices = envelope.payload as IndexQuote[];
      for (const idx of indices) {
        if (!idx.symbol || idx.last <= 0) continue;
        const sym = idx.symbol.toUpperCase();
        this.spots.set(`${bucketMode}:${sym}`, idx.last);
        if (sym === 'NIFTY 50') this.spots.set(`${bucketMode}:NIFTY`, idx.last);
        if (sym === 'NIFTY BANK') this.spots.set(`${bucketMode}:BANKNIFTY`, idx.last);
        if (sym === 'NIFTY FIN SERVICE') this.spots.set(`${bucketMode}:FINNIFTY`, idx.last);

        const key = `INDEX:${sym}`;
        this.quotes.set(this.keyFor(key, bucketMode), {
          price: idx.last,
          spot: idx.last,
          updatedAtMs: nowMs,
          sourceTimestamp: envelope.sourceTimestamp,
          mode: envelope.mode,
          isStale: envelope.isStale
        });
        updatedKeys.push(key);
      }
    } else if (envelope.type === 'CHAIN') {
      const upper = envelope.symbol.toUpperCase();
      const raw = envelope.payload as {
        underlyingValue?: number;
        rows?: Array<{
          strikePrice: number;
          expiryDate: string;
          CE?: { lastPrice?: number };
          PE?: { lastPrice?: number };
        }>;
      };
      const spot = Number(raw.underlyingValue ?? this.getSpot(upper, bucketMode) ?? 0);
      if (spot > 0) this.spots.set(`${bucketMode}:${upper}`, spot);

      for (const row of raw.rows ?? []) {
        if (row.CE && Number(row.CE.lastPrice ?? 0) > 0) {
          const key = `OPTIDX:${upper}:${row.expiryDate}:${row.strikePrice}:CE`.toUpperCase();
          this.quotes.set(this.keyFor(key, bucketMode), {
            price: Number(row.CE.lastPrice),
            spot,
            updatedAtMs: nowMs,
            sourceTimestamp: envelope.sourceTimestamp,
            mode: envelope.mode,
            isStale: envelope.isStale
          });
          updatedKeys.push(key);
        }
        if (row.PE && Number(row.PE.lastPrice ?? 0) > 0) {
          const key = `OPTIDX:${upper}:${row.expiryDate}:${row.strikePrice}:PE`.toUpperCase();
          this.quotes.set(this.keyFor(key, bucketMode), {
            price: Number(row.PE.lastPrice),
            spot,
            updatedAtMs: nowMs,
            sourceTimestamp: envelope.sourceTimestamp,
            mode: envelope.mode,
            isStale: envelope.isStale
          });
          updatedKeys.push(key);
        }
      }
    } else if (envelope.type === 'QUOTE') {
      const q = envelope.payload as { symbol?: string; lastPrice?: number };
      if (q.symbol && Number(q.lastPrice ?? 0) > 0) {
        const sym = q.symbol.toUpperCase();
        const key = `EQUITY:${sym}`;
        this.spots.set(`${bucketMode}:${sym}`, Number(q.lastPrice));
        this.quotes.set(this.keyFor(key, bucketMode), {
          price: Number(q.lastPrice),
          spot: Number(q.lastPrice),
          updatedAtMs: nowMs,
          sourceTimestamp: envelope.sourceTimestamp,
          mode: envelope.mode,
          isStale: envelope.isStale
        });
        updatedKeys.push(key);
      }
    }

    return updatedKeys;
  }
}
