import type { IndexQuote, MarketMode, TickEnvelope } from '@paper-trade/shared';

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

  getQuote(instrumentKey: string): LiveQuoteEntry | undefined {
    return this.quotes.get(instrumentKey.toUpperCase());
  }

  getSpot(underlying: string): number | undefined {
    const u = underlying.toUpperCase();
    return (
      this.spots.get(u) ??
      (u === 'NIFTY' ? this.spots.get('NIFTY 50') : undefined) ??
      (u === 'BANKNIFTY' ? this.spots.get('NIFTY BANK') : undefined) ??
      (u === 'FINNIFTY' ? this.spots.get('NIFTY FIN SERVICE') : undefined)
    );
  }

  setQuote(instrumentKey: string, entry: LiveQuoteEntry): void {
    this.quotes.set(instrumentKey.toUpperCase(), entry);
  }

  ingestEnvelope(envelope: TickEnvelope): string[] {
    const updatedKeys: string[] = [];
    const nowMs = Date.now();

    if (envelope.type === 'INDICES') {
      const indices = envelope.payload as IndexQuote[];
      for (const idx of indices) {
        if (!idx.symbol || idx.last <= 0) continue;
        const sym = idx.symbol.toUpperCase();
        this.spots.set(sym, idx.last);
        if (sym === 'NIFTY 50') this.spots.set('NIFTY', idx.last);
        if (sym === 'NIFTY BANK') this.spots.set('BANKNIFTY', idx.last);
        if (sym === 'NIFTY FIN SERVICE') this.spots.set('FINNIFTY', idx.last);

        const key = `INDEX:${sym}`;
        this.quotes.set(key, {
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
      const spot = Number(raw.underlyingValue ?? this.getSpot(upper) ?? 0);
      if (spot > 0) this.spots.set(upper, spot);

      for (const row of raw.rows ?? []) {
        if (row.CE && Number(row.CE.lastPrice ?? 0) > 0) {
          const key = `OPTIDX:${upper}:${row.expiryDate}:${row.strikePrice}:CE`.toUpperCase();
          this.quotes.set(key, {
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
          this.quotes.set(key, {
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
        this.spots.set(sym, Number(q.lastPrice));
        this.quotes.set(key, {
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
