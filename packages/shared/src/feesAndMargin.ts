import { FEE_RATES } from './constants.js';
import type { InstrumentType, OptionType, OrderSide, Position } from './types.js';

export interface ExecutionChargeBreakdown {
  brokerage: number;
  stt: number;
  exchangeTxnFee: number;
  sebiFee: number;
  gst: number;
  stampDuty: number;
  totalCharges: number;
}

export function calculateExecutionCharges(params: {
  instrumentType: InstrumentType;
  side: OrderSide;
  qty: number;
  price: number;
}): ExecutionChargeBreakdown {
  const turnover = Math.max(0, params.qty * params.price);
  const isOption = params.instrumentType !== 'EQUITY';

  const brokerage = isOption
    ? FEE_RATES.OPTION_BROKERAGE_FLAT
    : Math.min(FEE_RATES.EQUITY_BROKERAGE_CAP, turnover * FEE_RATES.EQUITY_BROKERAGE_RATE);

  const exchangeTxnFee =
    turnover *
    (isOption ? FEE_RATES.OPTION_EXCHANGE_TXN_RATE : FEE_RATES.EQUITY_EXCHANGE_TXN_RATE);

  const sebiFee = turnover * FEE_RATES.SEBI_RATE;
  const stt =
    params.side === 'SELL'
      ? turnover * (isOption ? FEE_RATES.OPTION_SELL_STT_RATE : FEE_RATES.EQUITY_SELL_STT_RATE)
      : 0;
  const stampDuty = params.side === 'BUY' ? turnover * FEE_RATES.STAMP_DUTY_BUY_RATE : 0;
  const gst = (brokerage + exchangeTxnFee + sebiFee) * FEE_RATES.GST_RATE;

  const round2 = (v: number): number => Number(v.toFixed(2));
  const totalCharges = round2(brokerage + stt + exchangeTxnFee + sebiFee + gst + stampDuty);

  return {
    brokerage: round2(brokerage),
    stt: round2(stt),
    exchangeTxnFee: round2(exchangeTxnFee),
    sebiFee: round2(sebiFee),
    gst: round2(gst),
    stampDuty: round2(stampDuty),
    totalCharges
  };
}

export interface MarginCalculationInput {
  instrumentType: InstrumentType;
  underlying: string;
  side: OrderSide;
  qty: number;
  price: number;
  spot: number;
  strike?: number | null;
  optionType?: OptionType | null;
  expiry?: string | null;
  existingPositions?: Position[];
}

/**
 * Computes simulated margin requirement.
 * - Long options / equity buy: premium/notional * qty
 * - Short options: simulated SPAN (15% spot*qty + ATM proximity buffer), with spread margin
 *   relief when hedged by an existing long leg on the same underlying, optionType, and expiry.
 */
export function calculateRequiredMargin(input: MarginCalculationInput): number {
  const round2 = (v: number): number => Number(v.toFixed(2));

  if (input.instrumentType === 'EQUITY') {
    // 20% intraday-style margin for equity positions
    return round2(input.price * input.qty * (input.side === 'BUY' ? 1 : 0.25));
  }

  if (input.side === 'BUY') {
    return round2(input.price * input.qty);
  }

  const baseSpan = input.spot * input.qty * 0.15;
  const strikeVal = input.strike ?? input.spot;
  const distanceRatio = Math.abs(strikeVal - input.spot) / Math.max(1, input.spot);
  const atmBuffer = Math.max(0, 1 - distanceRatio * 5) * input.spot * input.qty * 0.03;
  const nakedMargin = baseSpan + atmBuffer;

  const hedgeLeg = (input.existingPositions ?? []).find(
    (p) =>
      p.netQty > 0 &&
      p.underlying.toUpperCase() === input.underlying.toUpperCase() &&
      p.expiry === input.expiry &&
      p.optionType === input.optionType
  );

  if (hedgeLeg && hedgeLeg.strike !== null && input.strike != null) {
    const hedgedQty = Math.min(input.qty, hedgeLeg.netQty);
    const unhedgedQty = input.qty - hedgedQty;
    const maxSpreadLoss = Math.abs(input.strike - hedgeLeg.strike) * hedgedQty;
    const spreadMargin = Math.max(maxSpreadLoss, hedgedQty * input.spot * 0.035);
    const unhedgedMargin = (nakedMargin / input.qty) * unhedgedQty;
    return round2(Math.min(nakedMargin, spreadMargin + unhedgedMargin));
  }

  return round2(nakedMargin);
}
