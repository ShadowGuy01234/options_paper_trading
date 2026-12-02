import { describe, expect, it, vi } from 'vitest';
import { LlmRouter } from '../llmProvider.js';
import {
  analyzeChartRange,
  evaluatePreTradeRisk,
  generateMarketBriefing,
  generateTradeJournalReview,
  scorePatternAlert
} from '../workflows.js';
import type { MarketContextBundle } from '../contextBuilder.js';

const mockCtx: MarketContextBundle = {
  symbol: 'NIFTY 50',
  spot: 25920,
  vix: 14.8,
  candles5m: [],
  latestIndicator: {
    ts: 1796100000,
    ema9: 25910,
    ema21: 25885,
    rsi14: 58,
    atr14: 22,
    vwap: 25895
  },
  chain: {
    symbol: 'NIFTY',
    expiry: '08-Dec-2026',
    availableExpiries: ['08-Dec-2026'],
    spotPrice: 25920,
    pcrOi: 1.24,
    pcrVolume: 1.15,
    maxPain: 25900,
    atmStrike: 25900,
    atmStraddlePrice: 295,
    ivSkew: 0.7,
    topCallWalls: [{ strike: 26000, oi: 4_200_000 }],
    topPutWalls: [{ strike: 25800, oi: 3_800_000 }],
    rows: [
      {
        strike: 26100,
        expiry: '08-Dec-2026',
        ce: {
          instrumentKey: 'OPTIDX:NIFTY:08-Dec-2026:26100:CE',
          lastPrice: 95,
          bidPrice: 94.5,
          askPrice: 95.5,
          openInterest: 2_500_000,
          changeInOpenInterest: 200_000,
          totalTradedVolume: 5_000_000,
          impliedVolatility: 14.5,
          greeks: {
            theoreticalPrice: 95,
            delta: 0.34,
            gamma: 0.001,
            thetaPerDay: -14,
            thetaPerHour: -0.58,
            vega: 11,
            iv: 0.145
          }
        }
      }
    ],
    sourceTimestamp: '2026-12-03T05:00:00Z',
    mode: 'REPLAY',
    isStale: false
  },
  macro: {
    assets: [
      {
        ticker: 'BZ=F',
        label: 'Brent Crude',
        category: 'COMMODITY',
        price: 73.2,
        change: -0.5,
        percentChange: -0.68,
        timestamp: '2026-12-03T05:00:00Z'
      }
    ],
    giftNifty: {
      ticker: 'GIFTNIFTY',
      label: 'Gift Nifty',
      category: 'GIFT_NIFTY',
      price: 25995,
      change: 75,
      percentChange: 0.29,
      timestamp: '2026-12-03T05:00:00Z'
    },
    sourceTimestamp: '2026-12-03T05:00:00Z',
    ingestedAt: '2026-12-03T05:00:00Z',
    isStale: false
  },
  recentPatterns: [
    {
      patternConfigId: 'p1',
      patternName: 'Bullish Pinbar / Hammer',
      symbol: 'NIFTY 50',
      timeframe: '5m',
      candleTs: 1796100000,
      direction: 'BULLISH',
      confidence: 0.86,
      confluenceTags: ['VWAP', 'HIGH_VOLUME']
    }
  ],
  positions: []
};

describe('@paper-trade/ai-copilot', () => {
  it('falls back deterministically when provider key is missing and calls OpenRouter when configured', async () => {
    const fallbackRouter = new LlmRouter({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      ollamaBaseUrl: 'http://localhost:11434',
      timeoutMs: 1000
    });
    const briefing = await generateMarketBriefing(fallbackRouter, mockCtx);
    expect(briefing.usedFallback).toBe(true);
    expect(briefing.text).toContain('BULLISH');
    expect(briefing.text).toContain('Gift Nifty');

    const origFetch = global.fetch;
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'OpenRouter live analysis' } }]
      })
    }) as unknown as typeof fetch;

    try {
      const orRouter = new LlmRouter({
        provider: 'openrouter',
        model: 'anthropic/claude-3.5-sonnet',
        openrouterApiKey: 'test-key',
        ollamaBaseUrl: 'http://localhost:11434',
        timeoutMs: 1000
      });
      const res = await scorePatternAlert(orRouter, mockCtx.recentPatterns[0]!, mockCtx);
      expect(res.usedFallback).toBe(false);
      expect(res.providerUsed).toBe('openrouter');
      expect(res.text).toBe('OpenRouter live analysis');
    } finally {
      global.fetch = origFetch;
    }
  });

  it('analyzes selected chart candle range accurately', async () => {
    const router = new LlmRouter({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      ollamaBaseUrl: 'http://localhost:11434',
      timeoutMs: 1000
    });

    const out = await analyzeChartRange(
      router,
      {
        symbol: 'NIFTY 50',
        timeframe: '5m',
        bars: [
          { symbol: 'NIFTY 50', timeframe: '5m', ts: 1796100000, open: 25850, high: 25880, low: 25840, close: 25875, volume: 1_000_000, isClosed: true },
          { symbol: 'NIFTY 50', timeframe: '5m', ts: 1796100300, open: 25875, high: 25940, low: 25870, close: 25930, volume: 1_500_000, isClosed: true }
        ],
        hits: mockCtx.recentPatterns,
        question: 'Did buyers hold momentum?'
      },
      mockCtx
    );

    expect(out.stats.count).toBe(2);
    expect(out.text).toContain('Bullish Pinbar');
    expect(out.text).toContain('25850');
  });

  it('computes pre-trade risk flags using BSM breakeven jump vs ATR and OI walls', async () => {
    const router = new LlmRouter({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      ollamaBaseUrl: 'http://localhost:11434',
      timeoutMs: 1000
    });

    const verdict = await evaluatePreTradeRisk({
      router,
      order: {
        clientOrderId: 'rc-1',
        mode: 'REPLAY',
        instrumentKey: 'OPTIDX:NIFTY:08-Dec-2026:26100:CE',
        instrumentType: 'OPTIDX',
        underlying: 'NIFTY',
        strike: 26100,
        optionType: 'CE',
        expiry: '08-Dec-2026',
        side: 'BUY',
        orderType: 'MARKET',
        qty: 75
      },
      account: {
        id: 'a1',
        mode: 'REPLAY',
        initialCapital: 1_000_000,
        cashBalance: 1_000_000,
        blockedMargin: 0,
        availableMargin: 1_000_000,
        realizedPnl: 0,
        updatedAt: new Date().toISOString()
      },
      positions: [],
      ctx: mockCtx,
      entryPrice: 95
    });

    expect(verdict.breakeven?.nearestExpiryBreakeven).toBeGreaterThan(26195);
    expect(verdict.warnings.length).toBeGreaterThanOrEqual(1);
    expect(verdict.riskLevel).not.toBe('LOW');

    const journal = await generateTradeJournalReview(
      router,
      {
        instrumentKey: 'OPTIDX:NIFTY:08-Dec-2026:26100:CE',
        side: 'BUY',
        entryPrice: 95,
        exitPrice: 120,
        qty: 75,
        grossPnl: 1875,
        totalCharges: 55,
        netPnl: 1820,
        heldMinutes: 14
      },
      mockCtx
    );
    expect(journal.tags).toContain('WINNER');
    expect(journal.markdown).toContain('1820');
  });
});
