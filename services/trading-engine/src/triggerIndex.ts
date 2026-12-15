import type { OrderSide, OrderType, TradingMode } from '@paper-trade/shared';

export interface ActiveWatch {
  watchId: string; // orderId or positionId
  kind: 'ORDER' | 'POSITION_BRACKET';
  mode: TradingMode;
  accountId: string;
  instrumentKey: string;
  side: OrderSide;
  orderType: OrderType;
  qty: number;
  limitPrice?: number | null;
  triggerPrice?: number | null;
  slPrice?: number | null;
  targetPrice?: number | null;
  positionSide?: OrderSide; // For POSITION_BRACKET: original opening side
}

export interface TriggerMatch {
  watch: ActiveWatch;
  reason: 'LIMIT' | 'SL' | 'BRACKET_SL' | 'BRACKET_TARGET';
  fillPrice: number;
}

export class TriggerIndex {
  private readonly byKey = new Map<string, Map<string, ActiveWatch>>();

  add(watch: ActiveWatch): void {
    const key = watch.instrumentKey.toUpperCase();
    let bucket = this.byKey.get(key);
    if (!bucket) {
      bucket = new Map();
      this.byKey.set(key, bucket);
    }
    bucket.set(watch.watchId, watch);
  }

  remove(instrumentKey: string, watchId: string): void {
    const key = instrumentKey.toUpperCase();
    const bucket = this.byKey.get(key);
    if (!bucket) return;
    bucket.delete(watchId);
    if (bucket.size === 0) {
      this.byKey.delete(key);
    }
  }

  size(): number {
    let total = 0;
    for (const b of this.byKey.values()) total += b.size;
    return total;
  }

  evaluate(instrumentKey: string, ltp: number, mode?: TradingMode): TriggerMatch[] {
    const bucket = this.byKey.get(instrumentKey.toUpperCase());
    if (!bucket || ltp <= 0) return [];

    const matches: TriggerMatch[] = [];
    for (const watch of bucket.values()) {
      if (mode && watch.mode !== mode) continue;
      if (watch.kind === 'ORDER') {
        if (watch.orderType === 'LIMIT' && watch.limitPrice != null) {
          const hit =
            watch.side === 'BUY' ? ltp <= watch.limitPrice : ltp >= watch.limitPrice;
          if (hit) {
            matches.push({ watch, reason: 'LIMIT', fillPrice: ltp });
          }
        } else if (watch.orderType === 'SL' && watch.triggerPrice != null) {
          const hit =
            watch.side === 'BUY' ? ltp >= watch.triggerPrice : ltp <= watch.triggerPrice;
          if (hit) {
            matches.push({ watch, reason: 'SL', fillPrice: ltp });
          }
        }
      } else if (watch.kind === 'POSITION_BRACKET') {
        const isLong = watch.positionSide === 'BUY';
        if (watch.slPrice != null) {
          const slHit = isLong ? ltp <= watch.slPrice : ltp >= watch.slPrice;
          if (slHit) {
            matches.push({ watch, reason: 'BRACKET_SL', fillPrice: ltp });
            continue;
          }
        }
        if (watch.targetPrice != null) {
          const tgtHit = isLong ? ltp >= watch.targetPrice : ltp <= watch.targetPrice;
          if (tgtHit) {
            matches.push({ watch, reason: 'BRACKET_TARGET', fillPrice: ltp });
          }
        }
      }
    }
    return matches;
  }
}
