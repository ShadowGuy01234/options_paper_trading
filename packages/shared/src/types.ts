import { z } from 'zod';
import { SUPPORTED_TIMEFRAMES } from './constants.js';

export type TradingMode = 'LIVE' | 'REPLAY';
export type MarketMode = 'LIVE' | 'REPLAY' | 'CLOSED';
export type Timeframe = (typeof SUPPORTED_TIMEFRAMES)[number];
export type OptionType = 'CE' | 'PE';
export type OrderSide = 'BUY' | 'SELL';
export type InstrumentType = 'EQUITY' | 'OPTIDX' | 'OPTSTK';
export type OrderType = 'MARKET' | 'LIMIT' | 'SL' | 'BRACKET';
export type OrderStatus = 'OPEN' | 'FILLED' | 'CANCELLED' | 'REJECTED';
export type PatternDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface IndexQuote {
  symbol: string;
  last: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  variation: number;
  percentChange: number;
}

export interface EquityQuote {
  symbol: string;
  lastPrice: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  pChange: number;
  volume: number;
}

export interface MacroAsset {
  ticker: string;
  label: string;
  category: 'GIFT_NIFTY' | 'US_INDEX' | 'ASIA_INDEX' | 'EU_INDEX' | 'COMMODITY' | 'FX_RATE';
  price: number;
  change: number;
  percentChange: number;
  timestamp: string;
}

export interface MacroSnapshot {
  assets: MacroAsset[];
  giftNifty?: MacroAsset;
  sourceTimestamp: string;
  ingestedAt: string;
  isStale: boolean;
}

export interface OptionGreeks {
  theoreticalPrice: number;
  delta: number;
  gamma: number;
  thetaPerDay: number;
  thetaPerHour: number;
  vega: number;
  iv: number;
}

export interface OptionStrikeRow {
  strike: number;
  expiry: string;
  ce?: OptionSideQuote;
  pe?: OptionSideQuote;
}

export interface OptionSideQuote {
  instrumentKey: string;
  lastPrice: number;
  bidPrice: number;
  askPrice: number;
  openInterest: number;
  changeInOpenInterest: number;
  totalTradedVolume: number;
  impliedVolatility: number;
  greeks: OptionGreeks;
}

export type OiShiftKind =
  | 'FLOOR_TO_CEILING'
  | 'CEILING_TO_FLOOR'
  | 'PUT_UNWINDING'
  | 'CALL_SHORT_COVERING'
  | 'HEAVY_PUT_BUILDUP'
  | 'HEAVY_CALL_BUILDUP';

export interface OiShiftSignal {
  id: string;
  symbol: string;
  indexSymbol: string;
  ts: number;
  strike: number;
  spotPrice: number;
  kind: OiShiftKind;
  direction: PatternDirection;
  ceOi: number;
  peOi: number;
  ceOiDelta: number;
  peOiDelta: number;
  ceChgOiIntraday: number;
  peChgOiIntraday: number;
  severity: 'MEDIUM' | 'HIGH';
  summary: string;
}

export interface OptionChainAnalytics {
  symbol: string;
  expiry: string;
  availableExpiries: string[];
  spotPrice: number;
  pcrOi: number;
  pcrVolume: number;
  maxPain: number;
  atmStrike: number;
  atmStraddlePrice: number;
  ivSkew: number;
  totalCeOi?: number;
  totalPeOi?: number;
  netCeChgOi?: number;
  netPeChgOi?: number;
  recentOiShifts?: OiShiftSignal[];
  topCallWalls: Array<{ strike: number; oi: number }>;
  topPutWalls: Array<{ strike: number; oi: number }>;
  rows: OptionStrikeRow[];
  sourceTimestamp: string;
  mode: MarketMode;
  isStale: boolean;
}

export interface TickEnvelope {
  type: 'INDICES' | 'CHAIN' | 'QUOTE' | 'MACRO' | 'BACKFILL';
  symbol: string;
  mode: MarketMode;
  sourceTimestamp: string;
  ingestedAt: string;
  isStale: boolean;
  payload: unknown;
}

export interface Candle {
  symbol: string;
  timeframe: Timeframe;
  ts: number; // Unix seconds (bucket start)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  vwap?: number;
  isClosed: boolean;
}

export interface IndicatorSnapshot {
  ts: number;
  ema9?: number;
  ema21?: number;
  ema50?: number;
  rsi14?: number;
  macd?: { macd: number; signal: number; histogram: number };
  bb?: { upper: number; middle: number; lower: number };
  atr14?: number;
  vwap?: number;
}

export interface CandleSeriesResponse {
  symbol: string;
  timeframe: Timeframe;
  candles: Candle[];
  indicators: IndicatorSnapshot[];
  mode: MarketMode;
  isStale: boolean;
}

export type BasePatternName =
  | 'BULLISH_ENGULFING'
  | 'BEARISH_ENGULFING'
  | 'BULLISH_PINBAR_HAMMER'
  | 'BEARISH_SHOOTING_STAR'
  | 'INSIDE_BAR'
  | 'NR7'
  | 'DOJI'
  | 'DRAGONFLY_DOJI'
  | 'GRAVESTONE_DOJI'
  | 'MORNING_STAR'
  | 'EVENING_STAR';

export interface PatternRules {
  minWickToBody?: number;
  maxOppositeWickRatio?: number;
  minBodyRatio?: number;
  maxBodyToRange?: number;
  minVolumeRatioVs20SMA?: number;
  trendFilter?: 'ABOVE_EMA21' | 'BELOW_EMA21' | 'ANY';
  requireConfluence?: Array<'VWAP' | 'PUT_OI_WALL' | 'CALL_OI_WALL' | 'MAX_PAIN'>;
}

export interface PatternConfig {
  id: string;
  name: string;
  basePattern: BasePatternName;
  isPinned: boolean;
  enabled: boolean;
  timeframes: Timeframe[];
  rules: PatternRules;
}

export interface PatternHit {
  id?: string;
  patternConfigId: string;
  patternName: string;
  symbol: string;
  timeframe: Timeframe;
  candleTs: number;
  direction: PatternDirection;
  confidence: number;
  confluenceTags: string[];
  aiSummary?: string;
}

export interface ReplayStatus {
  mode: TradingMode;
  isPlaying: boolean;
  speed: 1 | 5 | 10;
  sessionDate: string | null;
  currentSeq: number;
  totalSeq: number;
  currentTimestamp: string | null;
}

export interface Account {
  id: string;
  mode: TradingMode;
  initialCapital: number;
  cashBalance: number;
  blockedMargin: number;
  availableMargin: number;
  realizedPnl: number;
  updatedAt: string;
}

export interface Order {
  id: string;
  clientOrderId: string;
  accountId: string;
  mode: TradingMode;
  instrumentKey: string;
  instrumentType: InstrumentType;
  underlying: string;
  strike: number | null;
  optionType: OptionType | null;
  expiry: string | null;
  side: OrderSide;
  orderType: OrderType;
  qty: number;
  limitPrice: number | null;
  triggerPrice: number | null;
  stopLossPrice: number | null;
  targetPrice: number | null;
  parentOrderId: string | null;
  status: OrderStatus;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Position {
  id: string;
  accountId: string;
  mode: TradingMode;
  instrumentKey: string;
  instrumentType: InstrumentType;
  underlying: string;
  strike: number | null;
  optionType: OptionType | null;
  expiry: string | null;
  netQty: number;
  avgPrice: number;
  blockedMargin: number;
  realizedPnl: number;
  slPrice: number | null;
  targetPrice: number | null;
  updatedAt: string;
}

export const CreateOrderSchema = z.object({
  clientOrderId: z.string().min(4).max(128),
  mode: z.enum(['LIVE', 'REPLAY']),
  instrumentKey: z.string().min(2),
  instrumentType: z.enum(['EQUITY', 'OPTIDX', 'OPTSTK']),
  underlying: z.string().min(1),
  strike: z.number().positive().nullable().optional(),
  optionType: z.enum(['CE', 'PE']).nullable().optional(),
  expiry: z.string().nullable().optional(),
  side: z.enum(['BUY', 'SELL']),
  orderType: z.enum(['MARKET', 'LIMIT', 'SL', 'BRACKET']),
  qty: z.number().int().positive(),
  limitPrice: z.number().positive().nullable().optional(),
  triggerPrice: z.number().positive().nullable().optional(),
  stopLossPrice: z.number().positive().nullable().optional(),
  targetPrice: z.number().positive().nullable().optional()
});

export type CreateOrderInput = z.infer<typeof CreateOrderSchema>;

export const BreakevenLegSchema = z.object({
  side: z.enum(['BUY', 'SELL']),
  optionType: z.enum(['CE', 'PE']),
  strike: z.number().positive(),
  expiry: z.string().min(6),
  qty: z.number().int().positive(),
  entryPrice: z.number().nonnegative(),
  iv: z.number().positive().max(5)
});

export const BreakevenRequestSchema = z.object({
  spot: z.number().positive(),
  rate: z.number().min(0).max(0.3).optional(),
  horizonHours: z.number().min(0).max(720).default(2),
  ivShiftPct: z.number().min(-80).max(200).default(0),
  atr5m: z.number().positive().optional(),
  legs: z.array(BreakevenLegSchema).min(1).max(8)
});

export type BreakevenLeg = z.infer<typeof BreakevenLegSchema>;
export type BreakevenRequest = z.infer<typeof BreakevenRequestSchema>;

export interface BreakevenResult {
  netEntryCost: number; // positive = debit, negative = credit
  estimatedRoundTripFees: number;
  expiryBreakevens: number[];
  nearestExpiryBreakeven: number | null;
  expiryJumpPoints: number | null;
  expiryJumpPct: number | null;
  horizonBreakevens: number[];
  nearestHorizonBreakeven: number | null;
  horizonJumpPoints: number | null;
  horizonJumpPct: number | null;
  totalThetaPerHour: number;
  ivCrushImpactRupees: number;
  feasibilityRatio: number | null;
  payoffCurve: Array<{ spot: number; expiryPnl: number; horizonPnl: number }>;
}

export const CreatePatternSchema = z.object({
  name: z.string().min(2).max(80),
  basePattern: z.enum([
    'BULLISH_ENGULFING',
    'BEARISH_ENGULFING',
    'BULLISH_PINBAR_HAMMER',
    'BEARISH_SHOOTING_STAR',
    'INSIDE_BAR',
    'NR7',
    'DOJI',
    'DRAGONFLY_DOJI',
    'GRAVESTONE_DOJI',
    'MORNING_STAR',
    'EVENING_STAR'
  ]),
  isPinned: z.boolean().default(true),
  enabled: z.boolean().default(true),
  timeframes: z.array(z.enum(SUPPORTED_TIMEFRAMES)).min(1),
  rules: z
    .object({
      minWickToBody: z.number().min(0.1).max(20).optional(),
      maxOppositeWickRatio: z.number().min(0).max(1).optional(),
      minBodyRatio: z.number().min(0).max(1).optional(),
      maxBodyToRange: z.number().min(0).max(1).optional(),
      minVolumeRatioVs20SMA: z.number().min(0).max(20).optional(),
      trendFilter: z.enum(['ABOVE_EMA21', 'BELOW_EMA21', 'ANY']).optional(),
      requireConfluence: z
        .array(z.enum(['VWAP', 'PUT_OI_WALL', 'CALL_OI_WALL', 'MAX_PAIN']))
        .optional()
    })
    .default({})
});

export type CreatePatternInput = z.infer<typeof CreatePatternSchema>;

export const AnalyzeRangeSchema = z.object({
  symbol: z.string().min(1),
  timeframe: z.enum(SUPPORTED_TIMEFRAMES).default('5m'),
  fromTs: z.number().int().positive(),
  toTs: z.number().int().positive(),
  question: z.string().min(2).max(1000)
});

export const RiskCheckSchema = z.object({
  mode: z.enum(['LIVE', 'REPLAY']),
  order: CreateOrderSchema
});

export const DEFAULT_LEGACY_USER_ID = '00000000-0000-0000-0000-000000000001';

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  createdAt?: string;
}

export const SignupSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(30, 'Username must be at most 30 characters')
    .regex(/^[a-zA-Z0-9_]+$/, 'Username may only contain letters, numbers, and underscores'),
  email: z.string().trim().email('Valid email address required').max(120),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128)
});

export const LoginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1)
});

export const ReplayControlSchema = z.object({
  mode: z.enum(['LIVE', 'REPLAY']).optional(),
  action: z.enum(['PLAY', 'PAUSE', 'RESTART', 'STEP']).optional(),
  speed: z.union([z.literal(1), z.literal(5), z.literal(10)]).optional(),
  sessionDate: z.string().optional()
});
