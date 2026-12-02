import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { computePositionTransition, LedgerService } from '../ledgerService.js';
import { PriceCache } from '../priceCache.js';
import { TriggerIndex } from '../triggerIndex.js';

describe('@paper-trade/trading-engine unit & Postgres ACID integration', () => {
  it('computes position transitions for open, add, partial close, full close, and flip', () => {
    const t1 = computePositionTransition(0, 0, 'BUY', 75, 200);
    expect(t1).toEqual({
      nextNetQty: 75,
      nextAvgPrice: 200,
      closedQty: 0,
      grossPnl: 0,
      openedOrIncreased: true
    });

    const t2 = computePositionTransition(75, 200, 'BUY', 75, 240);
    expect(t2.nextNetQty).toBe(150);
    expect(t2.nextAvgPrice).toBe(220);

    const t3 = computePositionTransition(150, 220, 'SELL', 75, 260);
    expect(t3.nextNetQty).toBe(75);
    expect(t3.closedQty).toBe(75);
    expect(t3.grossPnl).toBe(3000);

    const t4 = computePositionTransition(75, 220, 'SELL', 150, 250);
    expect(t4.nextNetQty).toBe(-75);
    expect(t4.nextAvgPrice).toBe(250);
    expect(t4.closedQty).toBe(75);
    expect(t4.grossPnl).toBe(2250);
  });

  it('evaluates O(1) limit, SL, and bracket triggers accurately', () => {
    const idx = new TriggerIndex();
    idx.add({
      watchId: 'pos-1',
      kind: 'POSITION_BRACKET',
      mode: 'REPLAY',
      accountId: 'acc-1',
      instrumentKey: 'OPTIDX:NIFTY:08-Dec-2026:25900:CE',
      side: 'SELL',
      orderType: 'MARKET',
      qty: 75,
      slPrice: 170,
      targetPrice: 230,
      positionSide: 'BUY'
    });

    expect(idx.evaluate('OPTIDX:NIFTY:08-Dec-2026:25900:CE', 200)).toHaveLength(0);
    const slHit = idx.evaluate('OPTIDX:NIFTY:08-Dec-2026:25900:CE', 168);
    expect(slHit[0]?.reason).toBe('BRACKET_SL');
    const tgtHit = idx.evaluate('OPTIDX:NIFTY:08-Dec-2026:25900:CE', 235);
    expect(tgtHit[0]?.reason).toBe('BRACKET_TARGET');
  });

  // Real Postgres integration test (runs against local Docker Postgres on port 5433)
  const dbUrl =
    process.env.TEST_DATABASE_URL ??
    'postgres://paper_trade:paper_trade_secret@localhost:5433/paper_trade';
  let pool: pg.Pool;
  let pgAvailable = false;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: dbUrl, connectionTimeoutMillis: 2000 });
    try {
      await pool.query('SELECT 1');
      pgAvailable = true;
    } catch {
      pgAvailable = false;
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('executes idempotent Bracket order, triggers SL on tick, and updates ACID cash/margin', async () => {
    if (!pgAvailable) return;

    const priceCache = new PriceCache();
    const triggerIndex = new TriggerIndex();
    const ledger = new LedgerService(pool, null, priceCache, triggerIndex);

    await ledger.resetAccount('REPLAY', 1_000_000);
    const key = 'OPTIDX:NIFTY:08-Dec-2026:25900:CE';
    priceCache.ingestEnvelope({
      type: 'CHAIN',
      symbol: 'NIFTY',
      mode: 'REPLAY',
      sourceTimestamp: new Date().toISOString(),
      ingestedAt: new Date().toISOString(),
      isStale: false,
      payload: {
        underlyingValue: 25900,
        rows: [
          {
            strikePrice: 25900,
            expiryDate: '08-Dec-2026',
            CE: { lastPrice: 200 }
          }
        ]
      }
    });

    const clientOrderId = `test-bracket-${Date.now()}`;
    const first = await ledger.placeOrder({
      clientOrderId,
      mode: 'REPLAY',
      instrumentKey: key,
      instrumentType: 'OPTIDX',
      underlying: 'NIFTY',
      strike: 25900,
      optionType: 'CE',
      expiry: '08-Dec-2026',
      side: 'BUY',
      orderType: 'BRACKET',
      qty: 75,
      stopLossPrice: 180,
      targetPrice: 240
    });

    expect(first.order.status).toBe('FILLED');
    expect(first.account.blockedMargin).toBe(15000);
    expect(triggerIndex.size()).toBe(1);

    // Duplicate clientOrderId must be idempotent
    const dup = await ledger.placeOrder({
      clientOrderId,
      mode: 'REPLAY',
      instrumentKey: key,
      instrumentType: 'OPTIDX',
      underlying: 'NIFTY',
      strike: 25900,
      optionType: 'CE',
      expiry: '08-Dec-2026',
      side: 'BUY',
      orderType: 'BRACKET',
      qty: 75,
      stopLossPrice: 180,
      targetPrice: 240
    });
    expect(dup.order.id).toBe(first.order.id);

    // Simulate tick dropping to SL 175 -> Bracket SL triggers
    const matches = triggerIndex.evaluate(key, 175);
    expect(matches).toHaveLength(1);
    await ledger.executeTriggerWatch(matches[0]!.watch, 175);

    const accAfter = await ledger.getAccount('REPLAY');
    const posAfter = await ledger.listPositions('REPLAY');
    expect(posAfter).toHaveLength(0);
    expect(accAfter.blockedMargin).toBe(0);
    // Gross loss (175 - 200) * 75 = -1875 minus charges
    expect(accAfter.realizedPnl).toBeLessThan(-1875);

    await ledger.resetAccount('REPLAY', 1_000_000);
  });
});
