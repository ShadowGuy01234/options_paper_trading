import axios, { type AxiosInstance } from 'axios';
import { wrapper } from 'axios-cookiejar-support';
import { CookieJar } from 'tough-cookie';
import UserAgent from 'user-agents';
import type { IndexQuote, MacroAsset } from '@paper-trade/shared';
import { CircuitBreaker, SingleflightCoalescer } from './resilience.js';

export interface NseMarketStatusResult {
  isCashMarketOpen: boolean;
  tradeDate: string;
  giftNifty?: MacroAsset;
  usdInrFuture?: MacroAsset;
}

export interface RawOptionLeg {
  lastPrice?: number;
  buyPrice1?: number;
  askPrice?: number;
  sellPrice1?: number;
  openInterest?: number;
  changeinOpenInterest?: number;
  totalTradedVolume?: number;
  impliedVolatility?: number;
}

export interface RawOptionChainPayload {
  expiryDates: string[];
  underlyingValue: number;
  rows: Array<{
    strikePrice: number;
    expiryDate: string;
    CE?: RawOptionLeg;
    PE?: RawOptionLeg;
  }>;
}

const SLEEP = (ms: number) => new Promise((r) => setTimeout(r, ms));

function createCookieClient(jar: CookieJar): AxiosInstance {
  const instance = axios.create({ timeout: 10000, jar } as Parameters<typeof axios.create>[0]);
  return wrapper(instance as unknown as Parameters<typeof wrapper>[0]) as unknown as AxiosInstance;
}

export class NseAdapter {
  private readonly baseUrl = 'https://www.nseindia.com';
  private readonly maxConcurrent = 5;
  private activeCount = 0;
  private jar = new CookieJar();
  private client: AxiosInstance = createCookieClient(this.jar);
  private userAgent = '';
  private cookies = '';
  private cookieExpiryMs = 0;
  private cookieUses = 0;

  readonly coalescer = new SingleflightCoalescer();
  readonly breaker = new CircuitBreaker({
    failureThreshold: 3,
    baseBackoffMs: 5000,
    maxBackoffMs: 60000
  });

  private sessionGen = 0;
  private readonly expiryCache = new Map<string, { expiries: string[]; expiresAtMs: number }>();

  private resetSession(expectedGen?: number): void {
    if (expectedGen !== undefined && expectedGen !== this.sessionGen) return;
    this.sessionGen++;
    this.cookies = '';
    this.cookieExpiryMs = 0;
    this.cookieUses = 0;
    this.jar = new CookieJar();
    this.client = createCookieClient(this.jar);
  }

  private async bootstrapViaFetch(): Promise<void> {
    if (typeof fetch !== 'function') return;
    const response = await fetch(`${this.baseUrl}/`, {
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': this.userAgent,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
    const hdrs = response.headers as unknown as { getSetCookie?: () => string[] };
    const setCookies = typeof hdrs.getSetCookie === 'function' ? hdrs.getSetCookie() : [];
    const targetUrl = response.url || this.baseUrl;
    for (const sc of setCookies) {
      await this.jar.setCookie(sc, targetUrl);
    }
  }

  private async ensureSession(force = false): Promise<string> {
    const expired =
      force || this.cookies === '' || this.cookieUses > 10 || this.cookieExpiryMs <= Date.now();
    if (expired) {
      await this.coalescer.run('nse:session', async () => {
        const stillExpired =
          force || this.cookies === '' || this.cookieUses > 10 || this.cookieExpiryMs <= Date.now();
        if (!stillExpired) return;
        this.userAgent = new UserAgent({ deviceCategory: 'desktop' }).toString();
        try {
          await this.client.get(`${this.baseUrl}/`, {
            headers: {
              'User-Agent': this.userAgent,
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9'
            }
          });
        } catch (err) {
          if (axios.isAxiosError(err) && [403, 502, 503].includes(err.response?.status ?? 0)) {
            await this.bootstrapViaFetch().catch(() => undefined);
          } else {
            throw err;
          }
        }
        const comCookies = await this.jar.getCookieString(this.baseUrl);
        this.cookies = comCookies || (await this.jar.getCookieString('https://www.nseindia.in'));
        this.cookieUses = 0;
        this.cookieExpiryMs = Date.now() + 60_000;
      });
    }
    this.cookieUses++;
    return this.cookies;
  }

  async getJson<T = unknown>(endpoint: string, referer = `${this.baseUrl}/`): Promise<T> {
    if (this.breaker.isOpen()) {
      throw new Error(`NSE circuit breaker open for ${endpoint}`);
    }

    return this.coalescer.run(`nse:${endpoint}`, async () => {
      while (this.activeCount >= this.maxConcurrent) {
        await SLEEP(150);
      }
      this.activeCount++;
      let lastErr: unknown;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const genBefore = this.sessionGen;
          try {
            await this.ensureSession(attempt > 0);
            const res = await this.client.get(`${this.baseUrl}${endpoint}`, {
              headers: {
                'User-Agent': this.userAgent,
                Accept: 'application/json, text/plain, */*',
                'Accept-Language': 'en-US,en;q=0.9',
                Referer: referer
              }
            });
            this.breaker.recordSuccess();
            const payload =
              typeof res.data === 'string' ? (JSON.parse(res.data) as T) : (res.data as T);
            return payload;
          } catch (err) {
            lastErr = err;
            if (axios.isAxiosError(err) && (err.response?.status === 401 || err.response?.status === 403)) {
              this.resetSession(genBefore);
              continue;
            }
            break;
          }
        }
        this.breaker.recordFailure();
        throw lastErr;
      } finally {
        this.activeCount--;
      }
    });
  }

  async fetchAllIndices(): Promise<IndexQuote[]> {
    const raw = await this.getJson<{ data?: Array<Record<string, unknown>> }>('/api/allIndices');
    return (raw.data ?? []).map((row) => {
      const rawName = String(row.index ?? '').trim();
      const symbol =
        rawName.toUpperCase() === 'NIFTY FINANCIAL SERVICES' ? 'NIFTY FIN SERVICE' : rawName;
      return {
        symbol,
        last: Number(row.last ?? 0),
        open: Number(row.open ?? 0),
        high: Number(row.high ?? 0),
        low: Number(row.low ?? 0),
        previousClose: Number(row.previousClose ?? 0),
        variation: Number(row.variation ?? 0),
        percentChange: Number(row.percentChange ?? 0)
      };
    });
  }

  async fetchMarketStatus(): Promise<NseMarketStatusResult> {
    const raw = await this.getJson<Record<string, unknown>>('/api/marketStatus');
    const states = (raw.marketState as Array<Record<string, unknown>> | undefined) ?? [];
    const capital = states.find((s) => s.market === 'Capital Market');
    const currencyFut = states.find((s) => s.market === 'currencyfuture');
    const gift = raw.giftnifty as Record<string, unknown> | undefined;

    const nowIso = new Date().toISOString();
    const giftNifty: MacroAsset | undefined = gift
      ? {
          ticker: 'GIFTNIFTY',
          label: 'Gift Nifty',
          category: 'GIFT_NIFTY',
          price: Number(gift.LASTPRICE ?? 0),
          change: Number(gift.DAYCHANGE ?? 0),
          percentChange: Number(gift.PERCHANGE ?? 0),
          timestamp: String(gift.TIMESTMP ?? nowIso)
        }
      : undefined;

    const usdInrFuture: MacroAsset | undefined =
      currencyFut && currencyFut.last
        ? {
            ticker: 'USDINR_FUT',
            label: 'USD/INR Fut',
            category: 'FX_RATE',
            price: Number(currencyFut.last ?? 0),
            change: Number(currencyFut.variation || 0),
            percentChange: Number(currencyFut.percentChange || 0),
            timestamp: String(currencyFut.updated_time ?? nowIso)
          }
        : undefined;

    return {
      isCashMarketOpen: String(capital?.marketStatus ?? '').toLowerCase() === 'open',
      tradeDate: String(capital?.tradeDate ?? nowIso),
      giftNifty,
      usdInrFuture
    };
  }

  async fetchOptionChain(symbol: string, expiry?: string): Promise<RawOptionChainPayload> {
    const upper = symbol.toUpperCase();
    let expiries: string[];
    const cachedExp = this.expiryCache.get(upper);
    if (!expiry && cachedExp && cachedExp.expiresAtMs > Date.now() && cachedExp.expiries.length > 0) {
      expiries = cachedExp.expiries;
    } else {
      const contractInfo = await this.getJson<{ expiryDates?: string[] }>(
        `/api/option-chain-contract-info?symbol=${encodeURIComponent(upper)}`
      );
      expiries = contractInfo.expiryDates ?? [];
      if (expiries.length > 0) {
        this.expiryCache.set(upper, { expiries, expiresAtMs: Date.now() + 10 * 60_000 });
      }
    }
    const selectedExpiry = expiry ?? expiries[0] ?? '';

    const endpoint = selectedExpiry
      ? `/api/option-chain-v3?type=Indices&symbol=${encodeURIComponent(upper)}&expiry=${encodeURIComponent(selectedExpiry)}`
      : `/api/option-chain-v3?type=Indices&symbol=${encodeURIComponent(upper)}`;

    const raw = await this.getJson<{
      records?: {
        underlyingValue?: number;
        expiryDates?: string[];
        data?: Array<{
          strikePrice: number;
          expiryDates?: string;
          expiryDate?: string;
          CE?: RawOptionLeg;
          PE?: RawOptionLeg;
        }>;
      };
    }>(endpoint);

    const rows = (raw.records?.data ?? []).map((item) => ({
      strikePrice: Number(item.strikePrice),
      expiryDate: String(item.expiryDates ?? item.expiryDate ?? selectedExpiry),
      CE: item.CE,
      PE: item.PE
    }));

    return {
      expiryDates: expiries.length ? expiries : raw.records?.expiryDates ?? [],
      underlyingValue: Number(raw.records?.underlyingValue ?? 0),
      rows
    };
  }

  async fetchIndexIntraday(
    indexName: string,
    flag: '1D' | '1W' | '1M' | '3M' | '1Y' = '1D'
  ): Promise<Array<{ ts: number; value: number }>> {
    const raw = await this.getJson<{ data?: { grapthData?: Array<[number, number]> } }>(
      `/api/NextApi/apiClient?functionName=getGraphChart&type=${encodeURIComponent(indexName.toUpperCase())}&flag=${flag}`
    );
    // NSE encodes IST wall-clock time as UTC; subtract 19800s (+05:30) for true UTC Unix seconds.
    const istOffsetSec = 19800;
    return (raw.data?.grapthData ?? []).map(([tsMs, value]) => ({
      ts: Math.floor(Number(tsMs) / 1000) - istOffsetSec,
      value: Number(value)
    }));
  }
}
