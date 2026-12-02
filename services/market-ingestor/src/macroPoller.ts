import { MACRO_TICKERS, type MacroAsset, type MacroSnapshot } from '@paper-trade/shared';
import type { NseAdapter } from './nseAdapter.js';
import { CircuitBreaker } from './resilience.js';

interface YahooChartMeta {
  regularMarketPrice?: number;
  chartPreviousClose?: number;
  previousClose?: number;
  regularMarketTime?: number;
}

export class MacroPoller {
  readonly breaker = new CircuitBreaker({
    failureThreshold: 4,
    baseBackoffMs: 10000,
    maxBackoffMs: 120000
  });

  async fetchMacroSnapshot(nse: NseAdapter): Promise<MacroSnapshot> {
    const nowIso = new Date().toISOString();
    const assets: MacroAsset[] = [];
    let giftNifty: MacroAsset | undefined;

    try {
      const status = await nse.fetchMarketStatus();
      if (status.giftNifty && status.giftNifty.price > 0) {
        giftNifty = status.giftNifty;
        assets.push(status.giftNifty);
      }
      if (status.usdInrFuture && status.usdInrFuture.price > 0) {
        assets.push(status.usdInrFuture);
      }
    } catch {
      // Gift Nifty failure shouldn't block global indices/commodities fetch
    }

    if (!this.breaker.isOpen() && typeof fetch === 'function') {
      const settled = await Promise.allSettled(
        MACRO_TICKERS.map(async (item): Promise<MacroAsset | null> => {
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(item.ticker)}?interval=5m&range=1d`;
          const res = await fetch(url, {
            signal: AbortSignal.timeout(5000),
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; PaperTradeMacro/1.0)',
              Accept: 'application/json'
            }
          });
          if (!res.ok) return null;
          const json = (await res.json()) as {
            chart?: { result?: Array<{ meta?: YahooChartMeta }> };
          };
          const meta = json.chart?.result?.[0]?.meta;
          if (!meta || !meta.regularMarketPrice) return null;
          const price = Number(meta.regularMarketPrice);
          const prev = Number(meta.chartPreviousClose ?? meta.previousClose ?? price);
          const change = Number((price - prev).toFixed(4));
          const percentChange = prev > 0 ? Number(((change / prev) * 100).toFixed(2)) : 0;
          return {
            ticker: item.ticker,
            label: item.label,
            category: item.category,
            price: Number(price.toFixed(4)),
            change,
            percentChange,
            timestamp: meta.regularMarketTime
              ? new Date(meta.regularMarketTime * 1000).toISOString()
              : nowIso
          };
        })
      );

      let successCount = 0;
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value) {
          assets.push(s.value);
          successCount++;
        }
      }
      if (successCount > 0) {
        this.breaker.recordSuccess();
      } else {
        this.breaker.recordFailure();
      }
    }

    return {
      assets,
      giftNifty,
      sourceTimestamp: nowIso,
      ingestedAt: nowIso,
      isStale: assets.length === 0
    };
  }
}
