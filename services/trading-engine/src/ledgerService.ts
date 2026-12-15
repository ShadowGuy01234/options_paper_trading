import crypto from 'node:crypto';
import type pg from 'pg';
import type { Redis } from 'ioredis';
import {
  calculateExecutionCharges,
  calculateRequiredMargin,
  DEFAULT_LEGACY_USER_ID,
  getLotSize,
  parseExpiryTimestampMs,
  REDIS_KEYS,
  roundToTick,
  type Account,
  type CreateOrderInput,
  type InstrumentType,
  type OptionType,
  type Order,
  type OrderSide,
  type OrderType,
  type Position,
  type TradingMode
} from '@paper-trade/shared';
import type { LiveQuoteEntry, PriceCache } from './priceCache.js';
import type { ActiveWatch, TriggerIndex } from './triggerIndex.js';

export class TradingError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
  }
}

export interface ClosedTradeSummary {
  accountId: string;
  mode: TradingMode;
  instrumentKey: string;
  side: OrderSide;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  grossPnl: number;
  totalCharges: number;
  netPnl: number;
  heldMinutes: number;
}

export interface OrderEventPayload {
  eventType: 'ORDER_OPENED' | 'ORDER_FILLED' | 'ORDER_CANCELLED' | 'POSITION_CLOSED' | 'ACCOUNT_RESET';
  userId?: string;
  mode: TradingMode;
  order?: Order;
  position?: Position | null;
  account: Account;
  closedTrade?: ClosedTradeSummary;
}

interface AccountRow {
  id: string;
  user_id?: string;
  mode: TradingMode;
  initial_capital: string;
  cash_balance: string;
  blocked_margin: string;
  realized_pnl: string;
  updated_at: Date;
}

interface PositionRow {
  id: string;
  account_id: string;
  mode: TradingMode;
  instrument_key: string;
  instrument_type: InstrumentType;
  underlying: string;
  strike: string | null;
  option_type: OptionType | null;
  expiry: string | null;
  net_qty: number;
  avg_price: string;
  blocked_margin: string;
  realized_pnl: string;
  sl_price: string | null;
  target_price: string | null;
  updated_at: Date;
}

interface OrderRow {
  id: string;
  client_order_id: string;
  account_id: string;
  mode: TradingMode;
  instrument_key: string;
  instrument_type: InstrumentType;
  underlying: string;
  strike: string | null;
  option_type: OptionType | null;
  expiry: string | null;
  side: OrderSide;
  order_type: OrderType;
  qty: number;
  limit_price: string | null;
  trigger_price: string | null;
  stop_loss_price: string | null;
  target_price: string | null;
  parent_order_id: string | null;
  status: Order['status'];
  rejection_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapAccount(r: AccountRow): Account {
  const cashBalance = Number(r.cash_balance);
  const blockedMargin = Number(r.blocked_margin);
  return {
    id: r.id,
    mode: r.mode,
    initialCapital: Number(r.initial_capital),
    cashBalance,
    blockedMargin,
    availableMargin: Number((cashBalance - blockedMargin).toFixed(2)),
    realizedPnl: Number(r.realized_pnl),
    updatedAt: new Date(r.updated_at).toISOString()
  };
}

function mapPosition(r: PositionRow): Position {
  return {
    id: r.id,
    accountId: r.account_id,
    mode: r.mode,
    instrumentKey: r.instrument_key,
    instrumentType: r.instrument_type,
    underlying: r.underlying,
    strike: r.strike !== null ? Number(r.strike) : null,
    optionType: r.option_type,
    expiry: r.expiry,
    netQty: Number(r.net_qty),
    avgPrice: Number(r.avg_price),
    blockedMargin: Number(r.blocked_margin),
    realizedPnl: Number(r.realized_pnl),
    slPrice: r.sl_price !== null ? Number(r.sl_price) : null,
    targetPrice: r.target_price !== null ? Number(r.target_price) : null,
    updatedAt: new Date(r.updated_at).toISOString()
  };
}

function mapOrder(r: OrderRow): Order {
  return {
    id: r.id,
    clientOrderId: r.client_order_id,
    accountId: r.account_id,
    mode: r.mode,
    instrumentKey: r.instrument_key,
    instrumentType: r.instrument_type,
    underlying: r.underlying,
    strike: r.strike !== null ? Number(r.strike) : null,
    optionType: r.option_type,
    expiry: r.expiry,
    side: r.side,
    orderType: r.order_type,
    qty: Number(r.qty),
    limitPrice: r.limit_price !== null ? Number(r.limit_price) : null,
    triggerPrice: r.trigger_price !== null ? Number(r.trigger_price) : null,
    stopLossPrice: r.stop_loss_price !== null ? Number(r.stop_loss_price) : null,
    targetPrice: r.target_price !== null ? Number(r.target_price) : null,
    parentOrderId: r.parent_order_id,
    status: r.status,
    rejectionReason: r.rejection_reason,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString()
  };
}

export interface TransitionResult {
  nextNetQty: number;
  nextAvgPrice: number;
  closedQty: number;
  grossPnl: number;
  openedOrIncreased: boolean;
}

/** Pure transition helper for position netting, weighted avg price, and partial/full closes. */
export function computePositionTransition(
  prevNetQty: number,
  prevAvgPrice: number,
  fillSide: OrderSide,
  fillQty: number,
  fillPrice: number
): TransitionResult {
  const signedFill = fillSide === 'BUY' ? fillQty : -fillQty;
  const nextNetQty = prevNetQty + signedFill;

  // Same direction or opening from flat
  if (prevNetQty === 0 || Math.sign(prevNetQty) === Math.sign(signedFill)) {
    const totalQty = Math.abs(prevNetQty) + fillQty;
    const nextAvg =
      (Math.abs(prevNetQty) * prevAvgPrice + fillQty * fillPrice) / Math.max(1, totalQty);
    return {
      nextNetQty,
      nextAvgPrice: Number(nextAvg.toFixed(4)),
      closedQty: 0,
      grossPnl: 0,
      openedOrIncreased: true
    };
  }

  // Opposite direction: closing or flipping
  const closedQty = Math.min(Math.abs(prevNetQty), fillQty);
  const grossPnl =
    prevNetQty > 0
      ? (fillPrice - prevAvgPrice) * closedQty
      : (prevAvgPrice - fillPrice) * closedQty;

  if (nextNetQty === 0) {
    return {
      nextNetQty: 0,
      nextAvgPrice: 0,
      closedQty,
      grossPnl: Number(grossPnl.toFixed(2)),
      openedOrIncreased: false
    };
  }

  if (Math.sign(nextNetQty) === Math.sign(prevNetQty)) {
    // Partial close
    return {
      nextNetQty,
      nextAvgPrice: prevAvgPrice,
      closedQty,
      grossPnl: Number(grossPnl.toFixed(2)),
      openedOrIncreased: false
    };
  }

  // Flipped across zero
  return {
    nextNetQty,
    nextAvgPrice: fillPrice,
    closedQty,
    grossPnl: Number(grossPnl.toFixed(2)),
    openedOrIncreased: true
  };
}

export class LedgerService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly redis: Redis | null,
    private readonly priceCache: PriceCache,
    private readonly triggerIndex: TriggerIndex
  ) {}

  private async publishEvent(event: OrderEventPayload): Promise<void> {
    if (!this.redis) return;
    await this.redis.publish(REDIS_KEYS.PUBSUB_ORDERS, JSON.stringify(event));
  }

  async hydrateTriggers(): Promise<void> {
    const openOrders = await this.pool.query<OrderRow>(
      `SELECT * FROM orders WHERE status = 'OPEN'`
    );
    for (const r of openOrders.rows) {
      this.triggerIndex.add({
        watchId: r.id,
        kind: 'ORDER',
        mode: r.mode,
        accountId: r.account_id,
        instrumentKey: r.instrument_key,
        side: r.side,
        orderType: r.order_type,
        qty: r.qty,
        limitPrice: r.limit_price !== null ? Number(r.limit_price) : null,
        triggerPrice: r.trigger_price !== null ? Number(r.trigger_price) : null
      });
    }

    const bracketPos = await this.pool.query<PositionRow>(
      `SELECT * FROM positions WHERE net_qty <> 0 AND (sl_price IS NOT NULL OR target_price IS NOT NULL)`
    );
    for (const p of bracketPos.rows) {
      this.triggerIndex.add({
        watchId: p.id,
        kind: 'POSITION_BRACKET',
        mode: p.mode,
        accountId: p.account_id,
        instrumentKey: p.instrument_key,
        side: p.net_qty > 0 ? 'SELL' : 'BUY',
        orderType: 'MARKET',
        qty: Math.abs(p.net_qty),
        slPrice: p.sl_price !== null ? Number(p.sl_price) : null,
        targetPrice: p.target_price !== null ? Number(p.target_price) : null,
        positionSide: p.net_qty > 0 ? 'BUY' : 'SELL'
      });
    }
  }

  async getAccount(mode: TradingMode, userId = DEFAULT_LEGACY_USER_ID): Promise<Account> {
    const res = await this.pool.query<AccountRow>(
      'SELECT * FROM accounts WHERE mode = $1 AND user_id = $2',
      [mode, userId]
    );
    if (!res.rows[0]) throw new TradingError(404, `Account not found for mode ${mode}`);
    return mapAccount(res.rows[0]);
  }

  async resetAccount(
    mode: TradingMode,
    initialCapital = 1_000_000,
    userId = DEFAULT_LEGACY_USER_ID
  ): Promise<Account> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const accRes = await client.query<AccountRow>(
        'SELECT * FROM accounts WHERE mode = $1 AND user_id = $2 FOR UPDATE',
        [mode, userId]
      );
      const acc = accRes.rows[0];
      if (!acc) throw new TradingError(404, `Account not found for mode ${mode}`);

      const posRes = await client.query<PositionRow>(
        'SELECT * FROM positions WHERE account_id = $1',
        [acc.id]
      );
      const ordRes = await client.query<OrderRow>(
        `SELECT * FROM orders WHERE account_id = $1 AND status = 'OPEN'`,
        [acc.id]
      );

      await client.query(`UPDATE orders SET status = 'CANCELLED', updated_at = NOW() WHERE account_id = $1 AND status = 'OPEN'`, [acc.id]);
      await client.query('DELETE FROM positions WHERE account_id = $1', [acc.id]);
      const updated = await client.query<AccountRow>(
        `UPDATE accounts
         SET initial_capital = $2, cash_balance = $2, blocked_margin = 0, realized_pnl = 0, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [acc.id, initialCapital]
      );
      await client.query('COMMIT');
      for (const p of posRes.rows) {
        this.triggerIndex.remove(p.instrument_key, p.id);
      }
      for (const o of ordRes.rows) {
        this.triggerIndex.remove(o.instrument_key, o.id);
      }
      const mapped = mapAccount(updated.rows[0]!);
      await this.publishEvent({ eventType: 'ACCOUNT_RESET', userId, mode, account: mapped });
      return mapped;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async listOrders(mode: TradingMode, userId = DEFAULT_LEGACY_USER_ID): Promise<Order[]> {
    const res = await this.pool.query<OrderRow>(
      `SELECT o.* FROM orders o
       JOIN accounts a ON a.id = o.account_id
       WHERE o.mode = $1 AND a.user_id = $2
       ORDER BY o.created_at DESC
       LIMIT 200`,
      [mode, userId]
    );
    return res.rows.map(mapOrder);
  }

  async listPositions(mode: TradingMode, userId = DEFAULT_LEGACY_USER_ID): Promise<Position[]> {
    const res = await this.pool.query<PositionRow>(
      `SELECT p.* FROM positions p
       JOIN accounts a ON a.id = p.account_id
       WHERE p.mode = $1 AND a.user_id = $2 AND p.net_qty <> 0
       ORDER BY p.updated_at DESC`,
      [mode, userId]
    );
    return res.rows.map(mapPosition);
  }

  async listExecutions(mode: TradingMode, userId = DEFAULT_LEGACY_USER_ID): Promise<unknown[]> {
    const res = await this.pool.query(
      `SELECT e.* FROM executions e
       JOIN accounts a ON a.id = e.account_id
       WHERE a.mode = $1 AND a.user_id = $2
       ORDER BY e.executed_at DESC
       LIMIT 200`,
      [mode, userId]
    );
    return res.rows;
  }

  private validateLiveQuote(
    instrumentKey: string,
    mode: TradingMode,
    allowMissingForPending: boolean
  ): LiveQuoteEntry | undefined {
    const q = this.priceCache.getQuote(instrumentKey, mode);
    if (!q) {
      if (allowMissingForPending) return undefined;
      throw new TradingError(422, `No live quote available for ${instrumentKey}`);
    }
    if (q.isStale && mode === 'LIVE') {
      throw new TradingError(422, `Quote for ${instrumentKey} is stale`);
    }
    if (mode === 'LIVE' && Date.now() - q.updatedAtMs > 15_000) {
      throw new TradingError(422, `Quote age exceeded 15s freshness limit for ${instrumentKey}`);
    }
    return q;
  }

  private async recomputeAccountMargin(
    client: pg.PoolClient,
    accountId: string,
    mode: TradingMode
  ): Promise<number> {
    const res = await client.query<PositionRow>(
      'SELECT * FROM positions WHERE account_id = $1 AND net_qty <> 0',
      [accountId]
    );
    const positions = res.rows.map(mapPosition);
    let totalMargin = 0;
    const idsToUpdate: string[] = [];
    const marginsToUpdate: number[] = [];

    for (const p of positions) {
      const spot = this.priceCache.getSpot(p.underlying, mode) ?? p.avgPrice;
      const otherPositions = positions.filter((other) => other.id !== p.id);
      const margin = calculateRequiredMargin({
        instrumentType: p.instrumentType,
        underlying: p.underlying,
        side: p.netQty > 0 ? 'BUY' : 'SELL',
        qty: Math.abs(p.netQty),
        price: p.avgPrice,
        spot,
        strike: p.strike,
        optionType: p.optionType,
        expiry: p.expiry,
        existingPositions: otherPositions
      });
      if (Math.abs(margin - p.blockedMargin) > 0.005) {
        idsToUpdate.push(p.id);
        marginsToUpdate.push(margin);
      }
      totalMargin += margin;
    }

    if (idsToUpdate.length > 0) {
      await client.query(
        `UPDATE positions AS p
         SET blocked_margin = v.margin
         FROM UNNEST($1::uuid[], $2::numeric[]) AS v(id, margin)
         WHERE p.id = v.id`,
        [idsToUpdate, marginsToUpdate]
      );
    }

    return Number(totalMargin.toFixed(2));
  }

  private async fillOrderInTx(
    client: pg.PoolClient,
    acc: AccountRow,
    order: OrderRow,
    fillPriceRaw: number
  ): Promise<{
    order: Order;
    position: Position | null;
    account: Account;
    closedTrade?: ClosedTradeSummary;
    applyTriggers: () => void;
  }> {
    const fillPrice = Number(roundToTick(fillPriceRaw).toFixed(2));
    const charges = calculateExecutionCharges({
      instrumentType: order.instrument_type,
      side: order.side,
      qty: order.qty,
      price: fillPrice
    });

    await client.query(
      `INSERT INTO executions (order_id, account_id, instrument_key, side, qty, fill_price, brokerage, stt, exchange_txn_fee, sebi_fee, gst, stamp_duty, total_charges)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        order.id,
        acc.id,
        order.instrument_key,
        order.side,
        order.qty,
        fillPrice,
        charges.brokerage,
        charges.stt,
        charges.exchangeTxnFee,
        charges.sebiFee,
        charges.gst,
        charges.stampDuty,
        charges.totalCharges
      ]
    );

    const posRes = await client.query<PositionRow>(
      `SELECT * FROM positions WHERE account_id = $1 AND instrument_key = $2 FOR UPDATE`,
      [acc.id, order.instrument_key]
    );
    const existingPos = posRes.rows[0];
    const prevQty = existingPos ? Number(existingPos.net_qty) : 0;
    const prevAvg = existingPos ? Number(existingPos.avg_price) : 0;

    const transition = computePositionTransition(prevQty, prevAvg, order.side, order.qty, fillPrice);
    const isFlip = prevQty !== 0 && transition.nextNetQty !== 0 && Math.sign(prevQty) !== Math.sign(transition.nextNetQty);
    const slPrice =
      order.order_type === 'BRACKET' && order.stop_loss_price !== null
        ? Number(order.stop_loss_price)
        : !isFlip && existingPos?.sl_price !== undefined && existingPos?.sl_price !== null
          ? Number(existingPos.sl_price)
          : null;
    const targetPrice =
      order.order_type === 'BRACKET' && order.target_price !== null
        ? Number(order.target_price)
        : !isFlip && existingPos?.target_price !== undefined && existingPos?.target_price !== null
          ? Number(existingPos.target_price)
          : null;

    let savedPosRow: PositionRow | null = null;
    let removedPosTrigger: { key: string; id: string } | null = null;
    if (transition.nextNetQty === 0) {
      if (existingPos) {
        removedPosTrigger = { key: existingPos.instrument_key, id: existingPos.id };
        await client.query('DELETE FROM positions WHERE id = $1', [existingPos.id]);
      }
    } else if (existingPos) {
      const updatedPos = await client.query<PositionRow>(
        `UPDATE positions
         SET net_qty = $2, avg_price = $3, realized_pnl = realized_pnl + $4,
             sl_price = $5, target_price = $6, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          existingPos.id,
          transition.nextNetQty,
          transition.nextAvgPrice,
          transition.grossPnl,
          slPrice,
          targetPrice
        ]
      );
      savedPosRow = updatedPos.rows[0]!;
    } else {
      const insertedPos = await client.query<PositionRow>(
        `INSERT INTO positions (account_id, mode, instrument_key, instrument_type, underlying, strike, option_type, expiry, net_qty, avg_price, realized_pnl, sl_price, target_price)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *`,
        [
          acc.id,
          order.mode,
          order.instrument_key,
          order.instrument_type,
          order.underlying,
          order.strike,
          order.option_type,
          order.expiry,
          transition.nextNetQty,
          transition.nextAvgPrice,
          transition.grossPnl,
          slPrice,
          targetPrice
        ]
      );
      savedPosRow = insertedPos.rows[0]!;
    }

    const totalBlocked = await this.recomputeAccountMargin(client, acc.id, order.mode);
    const nextCash = Number(
      (Number(acc.cash_balance) + transition.grossPnl - charges.totalCharges).toFixed(2)
    );
    const netRealizedDelta = transition.grossPnl - charges.totalCharges;
    const nextRealized = Number((Number(acc.realized_pnl) + netRealizedDelta).toFixed(2));

    if (transition.openedOrIncreased && nextCash - totalBlocked < 0) {
      throw new TradingError(
        422,
        `Insufficient margin: required ₹${totalBlocked.toFixed(2)}, available cash ₹${nextCash.toFixed(2)}`
      );
    }

    const updatedOrdRes = await client.query<OrderRow>(
      `UPDATE orders SET status = 'FILLED', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [order.id]
    );
    const updatedAccRes = await client.query<AccountRow>(
      `UPDATE accounts SET cash_balance = $2, blocked_margin = $3, realized_pnl = $4, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [acc.id, nextCash, totalBlocked, nextRealized]
    );

    const applyTriggers = () => {
      if (removedPosTrigger) {
        this.triggerIndex.remove(removedPosTrigger.key, removedPosTrigger.id);
      }
      if (savedPosRow && (savedPosRow.sl_price !== null || savedPosRow.target_price !== null)) {
        this.triggerIndex.add({
          watchId: savedPosRow.id,
          kind: 'POSITION_BRACKET',
          mode: savedPosRow.mode,
          accountId: acc.id,
          instrumentKey: savedPosRow.instrument_key,
          side: savedPosRow.net_qty > 0 ? 'SELL' : 'BUY',
          orderType: 'MARKET',
          qty: Math.abs(savedPosRow.net_qty),
          slPrice: savedPosRow.sl_price !== null ? Number(savedPosRow.sl_price) : null,
          targetPrice: savedPosRow.target_price !== null ? Number(savedPosRow.target_price) : null,
          positionSide: savedPosRow.net_qty > 0 ? 'BUY' : 'SELL'
        });
      } else if (savedPosRow) {
        this.triggerIndex.remove(savedPosRow.instrument_key, savedPosRow.id);
      }
    };

    let closedTrade: ClosedTradeSummary | undefined;
    if (transition.closedQty > 0 && existingPos) {
      const heldMinutes = Number(
        Math.max(0.1, (Date.now() - new Date(existingPos.updated_at).getTime()) / 60000).toFixed(2)
      );
      closedTrade = {
        accountId: acc.id,
        mode: order.mode,
        instrumentKey: order.instrument_key,
        side: prevQty > 0 ? 'BUY' : 'SELL',
        entryPrice: prevAvg,
        exitPrice: fillPrice,
        qty: transition.closedQty,
        grossPnl: transition.grossPnl,
        totalCharges: charges.totalCharges,
        netPnl: Number((transition.grossPnl - charges.totalCharges).toFixed(2)),
        heldMinutes
      };
    }

    return {
      order: mapOrder(updatedOrdRes.rows[0]!),
      position: savedPosRow ? mapPosition(savedPosRow) : null,
      account: mapAccount(updatedAccRes.rows[0]!),
      closedTrade,
      applyTriggers
    };
  }

  async placeOrder(
    input: CreateOrderInput,
    userId = DEFAULT_LEGACY_USER_ID
  ): Promise<{ order: Order; account: Account }> {
    const lotSize = getLotSize(input.underlying);
    if (input.qty % lotSize !== 0) {
      throw new TradingError(
        400,
        `Quantity ${input.qty} must be a multiple of lot size ${lotSize} for ${input.underlying}`
      );
    }

    if (input.orderType === 'LIMIT' && input.limitPrice == null) {
      throw new TradingError(400, 'LIMIT order requires limitPrice');
    }
    if (input.orderType === 'SL' && input.triggerPrice == null) {
      throw new TradingError(400, 'SL order requires triggerPrice');
    }
    if (
      input.orderType === 'BRACKET' &&
      input.stopLossPrice == null &&
      input.targetPrice == null
    ) {
      throw new TradingError(400, 'BRACKET order requires stopLossPrice or targetPrice');
    }

    const existing = await this.pool.query<OrderRow>(
      `SELECT o.* FROM orders o
       JOIN accounts a ON a.id = o.account_id
       WHERE o.client_order_id = $1 AND a.user_id = $2`,
      [input.clientOrderId, userId]
    );
    if (existing.rows[0]) {
      const account = await this.getAccount(input.mode, userId);
      return { order: mapOrder(existing.rows[0]), account };
    }

    const isImmediate = input.orderType === 'MARKET' || input.orderType === 'BRACKET';
    const quote = this.validateLiveQuote(input.instrumentKey, input.mode, !isImmediate);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const accRes = await client.query<AccountRow>(
        'SELECT * FROM accounts WHERE mode = $1 AND user_id = $2 FOR UPDATE',
        [input.mode, userId]
      );
      const acc = accRes.rows[0];
      if (!acc) throw new TradingError(404, `Account not found for mode ${input.mode}`);

      // Recheck idempotency inside lock
      const dupCheck = await client.query<OrderRow>(
        'SELECT * FROM orders WHERE client_order_id = $1 AND account_id = $2',
        [input.clientOrderId, acc.id]
      );
      if (dupCheck.rows[0]) {
        await client.query('COMMIT');
        return { order: mapOrder(dupCheck.rows[0]), account: mapAccount(acc) };
      }

      const insertedRes = await client.query<OrderRow>(
        `INSERT INTO orders (
           client_order_id, account_id, mode, instrument_key, instrument_type,
           underlying, strike, option_type, expiry, side, order_type, qty,
           limit_price, trigger_price, stop_loss_price, target_price, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'OPEN')
         RETURNING *`,
        [
          input.clientOrderId,
          acc.id,
          input.mode,
          input.instrumentKey.toUpperCase(),
          input.instrumentType,
          input.underlying.toUpperCase(),
          input.strike ?? null,
          input.optionType ?? null,
          input.expiry ?? null,
          input.side,
          input.orderType,
          input.qty,
          input.limitPrice ?? null,
          input.triggerPrice ?? null,
          input.stopLossPrice ?? null,
          input.targetPrice ?? null
        ]
      );
      const orderRow = insertedRes.rows[0]!;

      if (isImmediate) {
        const result = await this.fillOrderInTx(client, acc, orderRow, quote!.price);
        await client.query('COMMIT');
        result.applyTriggers();
        await this.publishEvent({
          eventType: result.closedTrade ? 'POSITION_CLOSED' : 'ORDER_FILLED',
          userId: acc.user_id ?? userId,
          mode: input.mode,
          order: result.order,
          position: result.position,
          account: result.account,
          closedTrade: result.closedTrade
        });
        return { order: result.order, account: result.account };
      }

      await client.query('COMMIT');
      const mappedOrder = mapOrder(orderRow);
      this.triggerIndex.add({
        watchId: mappedOrder.id,
        kind: 'ORDER',
        mode: mappedOrder.mode,
        accountId: acc.id,
        instrumentKey: mappedOrder.instrumentKey,
        side: mappedOrder.side,
        orderType: mappedOrder.orderType,
        qty: mappedOrder.qty,
        limitPrice: mappedOrder.limitPrice,
        triggerPrice: mappedOrder.triggerPrice
      });
      const account = mapAccount(acc);
      await this.publishEvent({
        eventType: 'ORDER_OPENED',
        userId: acc.user_id ?? userId,
        mode: input.mode,
        order: mappedOrder,
        account
      });
      return { order: mappedOrder, account };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async cancelOrder(orderId: string, userId = DEFAULT_LEGACY_USER_ID): Promise<Order> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<OrderRow>(
        `SELECT o.* FROM orders o
         JOIN accounts a ON a.id = o.account_id
         WHERE o.id = $1 AND a.user_id = $2
         FOR UPDATE OF o`,
        [orderId, userId]
      );
      const row = res.rows[0];
      if (!row) throw new TradingError(404, 'Order not found');
      if (row.status !== 'OPEN') {
        throw new TradingError(409, `Cannot cancel order in status ${row.status}`);
      }
      const updated = await client.query<OrderRow>(
        `UPDATE orders SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1 RETURNING *`,
        [orderId]
      );
      const accRes = await client.query<AccountRow>('SELECT * FROM accounts WHERE id = $1', [
        row.account_id
      ]);
      await client.query('COMMIT');
      this.triggerIndex.remove(row.instrument_key, row.id);
      const mapped = mapOrder(updated.rows[0]!);
      await this.publishEvent({
        eventType: 'ORDER_CANCELLED',
        userId: accRes.rows[0]?.user_id ?? userId,
        mode: mapped.mode,
        order: mapped,
        account: mapAccount(accRes.rows[0]!)
      });
      return mapped;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async executeTriggerWatch(watch: ActiveWatch, fillPrice: number): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const accRes = await client.query<AccountRow>(
        'SELECT * FROM accounts WHERE id = $1 FOR UPDATE',
        [watch.accountId]
      );
      const acc = accRes.rows[0];
      if (!acc) {
        await client.query('ROLLBACK');
        return;
      }

      let orderRow: OrderRow | undefined;
      if (watch.kind === 'ORDER') {
        const oRes = await client.query<OrderRow>(
          `SELECT * FROM orders WHERE id = $1 AND status = 'OPEN' FOR UPDATE`,
          [watch.watchId]
        );
        orderRow = oRes.rows[0];
        if (!orderRow) {
          this.triggerIndex.remove(watch.instrumentKey, watch.watchId);
          await client.query('ROLLBACK');
          return;
        }
      } else {
        const pRes = await client.query<PositionRow>(
          `SELECT * FROM positions WHERE id = $1 AND net_qty <> 0 FOR UPDATE`,
          [watch.watchId]
        );
        const pos = pRes.rows[0];
        if (!pos) {
          this.triggerIndex.remove(watch.instrumentKey, watch.watchId);
          await client.query('ROLLBACK');
          return;
        }
        const closeSide: OrderSide = pos.net_qty > 0 ? 'SELL' : 'BUY';
        const ins = await client.query<OrderRow>(
          `INSERT INTO orders (
             client_order_id, account_id, mode, instrument_key, instrument_type,
             underlying, strike, option_type, expiry, side, order_type, qty, status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'MARKET',$11,'OPEN')
           RETURNING *`,
          [
            `bracket-${pos.id}-${crypto.randomUUID()}`,
            acc.id,
            pos.mode,
            pos.instrument_key,
            pos.instrument_type,
            pos.underlying,
            pos.strike,
            pos.option_type,
            pos.expiry,
            closeSide,
            Math.abs(pos.net_qty)
          ]
        );
        orderRow = ins.rows[0]!;
      }

      const result = await this.fillOrderInTx(client, acc, orderRow, fillPrice);
      await client.query('COMMIT');
      this.triggerIndex.remove(watch.instrumentKey, watch.watchId);
      result.applyTriggers();
      await this.publishEvent({
        eventType: result.closedTrade ? 'POSITION_CLOSED' : 'ORDER_FILLED',
        userId: acc.user_id,
        mode: acc.mode,
        order: result.order,
        position: result.position,
        account: result.account,
        closedTrade: result.closedTrade
      });
    } catch (err) {
      await client.query('ROLLBACK');
      if (err instanceof TradingError && err.statusCode === 422 && watch.kind === 'ORDER') {
        await this.pool
          .query(
            `UPDATE orders SET status = 'REJECTED', rejection_reason = $2, updated_at = NOW()
             WHERE id = $1 AND status = 'OPEN'`,
            [watch.watchId, err.message]
          )
          .catch(() => undefined);
        this.triggerIndex.remove(watch.instrumentKey, watch.watchId);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async squareOffPosition(
    mode: TradingMode,
    instrumentKey: string,
    overridePrice?: number,
    userId = DEFAULT_LEGACY_USER_ID
  ): Promise<Account> {
    const upperKey = instrumentKey.toUpperCase();
    const fillPrice =
      overridePrice !== undefined
        ? overridePrice
        : this.validateLiveQuote(upperKey, mode, false)!.price;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const accRes = await client.query<AccountRow>(
        'SELECT * FROM accounts WHERE mode = $1 AND user_id = $2 FOR UPDATE',
        [mode, userId]
      );
      const acc = accRes.rows[0];
      if (!acc) throw new TradingError(404, `Account not found for mode ${mode}`);

      const posRes = await client.query<PositionRow>(
        'SELECT * FROM positions WHERE account_id = $1 AND instrument_key = $2 AND net_qty <> 0 FOR UPDATE',
        [acc.id, upperKey]
      );
      const pos = posRes.rows[0];
      if (!pos) throw new TradingError(404, `No open position for ${upperKey}`);

      const closeSide: OrderSide = pos.net_qty > 0 ? 'SELL' : 'BUY';
      const ordIns = await client.query<OrderRow>(
        `INSERT INTO orders (
           client_order_id, account_id, mode, instrument_key, instrument_type,
           underlying, strike, option_type, expiry, side, order_type, qty, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'MARKET',$11,'OPEN')
         RETURNING *`,
        [
          `sqoff-${pos.id}-${crypto.randomUUID()}`,
          acc.id,
          mode,
          pos.instrument_key,
          pos.instrument_type,
          pos.underlying,
          pos.strike,
          pos.option_type,
          pos.expiry,
          closeSide,
          Math.abs(pos.net_qty)
        ]
      );
      const result = await this.fillOrderInTx(client, acc, ordIns.rows[0]!, fillPrice);
      await client.query('COMMIT');
      this.triggerIndex.remove(pos.instrument_key, pos.id);
      result.applyTriggers();
      await this.publishEvent({
        eventType: 'POSITION_CLOSED',
        userId: acc.user_id ?? userId,
        mode,
        order: result.order,
        position: result.position,
        account: result.account,
        closedTrade: result.closedTrade
      });
      return result.account;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async flattenPositions(mode: TradingMode, userId = DEFAULT_LEGACY_USER_ID): Promise<Account> {
    const open = await this.listPositions(mode, userId);
    for (const p of open) {
      try {
        await this.squareOffPosition(mode, p.instrumentKey, undefined, userId);
      } catch (err) {
        if (err instanceof TradingError && err.statusCode === 404) continue;
        throw err;
      }
    }
    return this.getAccount(mode, userId);
  }

  async settleExpiredPositions(nowMs = Date.now()): Promise<number> {
    const res = await this.pool.query<PositionRow & { user_id: string }>(
      `SELECT p.*, a.user_id FROM positions p
       JOIN accounts a ON a.id = p.account_id
       WHERE p.net_qty <> 0 AND p.expiry IS NOT NULL`
    );
    let settled = 0;

    for (const p of res.rows) {
      const expMs = parseExpiryTimestampMs(p.expiry!);
      if (nowMs < expMs) continue;
      const spot = this.priceCache.getSpot(p.underlying, p.mode);
      if (!spot || p.strike === null || !p.option_type) continue;

      const strike = Number(p.strike);
      const intrinsic =
        p.option_type === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
      try {
        await this.squareOffPosition(p.mode, p.instrument_key, intrinsic, p.user_id);
        settled++;
      } catch {
        // continue settling remaining expired positions
      }
    }
    return settled;
  }
}
