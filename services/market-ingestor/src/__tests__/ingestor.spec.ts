import { describe, expect, it, vi } from 'vitest';
import { CircuitBreaker, SingleflightCoalescer } from '../resilience.js';
import { ReplayDriver } from '../replayDriver.js';
import { MacroPoller } from '../macroPoller.js';
import { NseAdapter } from '../nseAdapter.js';

describe('@paper-trade/market-ingestor', () => {
  it('coalesces concurrent singleflight calls into a single upstream execution', async () => {
    const coalescer = new SingleflightCoalescer();
    let calls = 0;
    const fn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 15));
      return 'ok';
    };

    const results = await Promise.all([
      coalescer.run('indices', fn),
      coalescer.run('indices', fn),
      coalescer.run('indices', fn)
    ]);

    expect(calls).toBe(1);
    expect(results).toEqual(['ok', 'ok', 'ok']);
  });

  it('opens circuit breaker after threshold and resets on success', () => {
    const cb = new CircuitBreaker({
      failureThreshold: 2,
      baseBackoffMs: 5000,
      maxBackoffMs: 30000
    });

    const t0 = 1_000_000;
    expect(cb.recordFailure(t0)).toBe(0);
    expect(cb.isOpen(t0)).toBe(false);

    const backoff = cb.recordFailure(t0 + 10);
    expect(backoff).toBe(5000);
    expect(cb.isOpen(t0 + 1000)).toBe(true);
    expect(cb.isOpen(t0 + 6000)).toBe(false);

    cb.recordSuccess();
    expect(cb.getState(t0 + 6000).failures).toBe(0);
  });

  it('parses double-encoded JSON string responses from NSE option chain', async () => {
    const adapter = new NseAdapter() as unknown as {
      ensureSession: () => Promise<string>;
      client: { get: ReturnType<typeof vi.fn> };
      fetchOptionChain: NseAdapter['fetchOptionChain'];
    };
    adapter.ensureSession = vi.fn().mockResolvedValue('ak_bmsc=123');
    adapter.client = {
      get: vi
        .fn()
        .mockResolvedValueOnce({ data: { expiryDates: ['08-Dec-2026'] } })
        .mockResolvedValueOnce({
          data: JSON.stringify({
            records: {
              underlyingValue: 25910,
              data: [
                {
                  strikePrice: 25900,
                  expiryDates: '08-Dec-2026',
                  CE: { lastPrice: 185, openInterest: 120000, impliedVolatility: 14.2 },
                  PE: { lastPrice: 155, openInterest: 140000, impliedVolatility: 14.8 }
                }
              ]
            }
          })
        })
    };

    const chain = await adapter.fetchOptionChain('NIFTY');
    expect(chain.underlyingValue).toBe(25910);
    expect(chain.expiryDates).toEqual(['08-Dec-2026']);
    expect(chain.rows[0]?.CE?.lastPrice).toBe(185);
  });

  it('batches replay snapshots sharing the same seq and wraps cleanly', () => {
    const replay = new ReplayDriver();
    replay.loadInMemory('2026-12-01', [
      { seq: 1, recorded_at: '2026-12-01T03:45:00Z', payload_type: 'INDICES', symbol: 'ALL', payload: [] },
      { seq: 1, recorded_at: '2026-12-01T03:45:00Z', payload_type: 'CHAIN', symbol: 'NIFTY', payload: {} },
      { seq: 2, recorded_at: '2026-12-01T03:50:00Z', payload_type: 'INDICES', symbol: 'ALL', payload: [] }
    ]);

    const firstBatch = replay.step();
    expect(firstBatch).toHaveLength(2);
    expect(firstBatch[0]?.mode).toBe('REPLAY');

    const secondBatch = replay.step();
    expect(secondBatch).toHaveLength(1);
    expect(replay.getStatus().currentSeq).toBe(2);

    const wrapped = replay.step();
    expect(wrapped).toHaveLength(2);
    expect(replay.getStatus().currentSeq).toBe(1);
  });

  it('streams replay snapshots by seq cursor from Postgres without bulk-loading JSONB into heap', async () => {
    const replay = new ReplayDriver();
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ session_date: '2026-12-02' }] })
      .mockResolvedValueOnce({
        rows: [
          { seq: 1, recorded_at: '2026-12-02T03:45:00Z' },
          { seq: 2, recorded_at: '2026-12-02T03:50:00Z' }
        ]
      })
      .mockResolvedValueOnce({
        rows: [
          { seq: 1, recorded_at: '2026-12-02T03:45:00Z', payload_type: 'INDICES', symbol: 'ALL', payload: [] }
        ]
      });

    await replay.loadFromDb({ query } as never);
    expect(replay.getStatus().totalSeq).toBe(2);
    const batch = await replay.nextStep();
    expect(batch).toHaveLength(1);
    expect(batch[0]?.mode).toBe('REPLAY');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('assembles Gift Nifty and macro assets gracefully even if external fetch fails', async () => {
    const poller = new MacroPoller();
    const mockNse = {
      fetchMarketStatus: vi.fn().mockResolvedValue({
        isCashMarketOpen: false,
        tradeDate: '01-Dec-2026 15:30',
        giftNifty: {
          ticker: 'GIFTNIFTY',
          label: 'Gift Nifty',
          category: 'GIFT_NIFTY',
          price: 25940,
          change: 46.75,
          percentChange: 0.18,
          timestamp: '2026-12-02T20:00:00Z'
        }
      })
    } as unknown as NseAdapter;

    const origFetch = global.fetch;
    global.fetch = vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    try {
      const macro = await poller.fetchMacroSnapshot(mockNse);
      expect(macro.giftNifty?.price).toBe(25940);
      expect(macro.isStale).toBe(false);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('keeps replay currentSeq within 1..totalSeq on restart and normalizes FINNIFTY index name', async () => {
    const replay = new ReplayDriver();
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ session_date: '2026-12-15' }] })
      .mockResolvedValueOnce({
        rows: [
          { seq: 2140, recorded_at: '2026-12-15T03:45:00Z' },
          { seq: 2141, recorded_at: '2026-12-15T03:50:00Z' }
        ]
      });

    await replay.loadFromDb({ query } as never);
    expect(replay.getStatus().totalSeq).toBe(2);
    expect(replay.getStatus().currentSeq).toBe(1);
    replay.restart();
    expect(replay.getStatus().currentSeq).toBe(1);

    const adapter = new NseAdapter() as unknown as {
      getJson: ReturnType<typeof vi.fn>;
      fetchAllIndices: NseAdapter['fetchAllIndices'];
    };
    adapter.getJson = vi.fn().mockResolvedValue({
      data: [{ index: 'NIFTY FINANCIAL SERVICES', last: 28859.9, percentChange: -0.41 }]
    });
    const quotes = await adapter.fetchAllIndices();
    expect(quotes[0]?.symbol).toBe('NIFTY FIN SERVICE');
  });
});
