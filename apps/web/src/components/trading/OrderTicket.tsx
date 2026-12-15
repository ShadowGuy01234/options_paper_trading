import { useEffect, useState } from 'react';
import {
  calculateBreakeven,
  calculateExecutionCharges,
  calculateRequiredMargin,
  DEFAULT_RISK_FREE_RATE,
  getLotSize,
  timeToExpiryYears,
  whatIfOptionPrice,
  type BreakevenResult,
  type CreateOrderInput,
  type OrderSide,
  type OrderType,
  type Position,
  type TradingMode
} from '@paper-trade/shared';
import { AlertTriangle, ShieldCheck, Sliders } from 'lucide-react';
import { api } from '../../lib/api';
import type { SelectedOptionLeg } from '../options/OptionChain';
import { Badge, Button, formatInr, Modal } from '../ui/Primitives';

export function OrderTicket({
  mode,
  spot,
  selectedLeg,
  positions,
  onBreakevenComputed,
  onPlaceOrder,
  onDismiss
}: {
  mode: TradingMode;
  spot: number;
  selectedLeg: SelectedOptionLeg | null;
  positions: Position[];
  onBreakevenComputed: (be: BreakevenResult | null) => void;
  onPlaceOrder: (order: CreateOrderInput) => Promise<void>;
  onDismiss?: () => void;
}) {
  const [side, setSide] = useState<OrderSide>('BUY');
  const [orderType, setOrderType] = useState<OrderType>('BRACKET');
  const [lots, setLots] = useState(1);
  const [limitPrice, setLimitPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [slPrice, setSlPrice] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  const [breakeven, setBreakeven] = useState<BreakevenResult | null>(null);
  const [riskResult, setRiskResult] = useState<{
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    text: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What-If Simulator modal state
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [spotShift, setSpotShift] = useState(100);
  const [hoursElapsed, setHoursElapsed] = useState(2);
  const [ivShiftPct, setIvShiftPct] = useState(-1.5);
  const [whatIfPrice, setWhatIfPrice] = useState<{
    theoreticalPrice: number;
    delta: number;
    thetaPerHour: number;
    vega: number;
  } | null>(null);

  useEffect(() => {
    if (!selectedLeg) return;
    setSide(selectedLeg.side);
    const ltp = selectedLeg.quote.lastPrice;
    setLimitPrice(ltp.toFixed(2));
    setTriggerPrice(ltp.toFixed(2));
    if (selectedLeg.side === 'BUY') {
      setSlPrice(Math.max(0.05, ltp * 0.8).toFixed(2));
      setTargetPrice((ltp * 1.3).toFixed(2));
    } else {
      setSlPrice((ltp * 1.25).toFixed(2));
      setTargetPrice(Math.max(0.05, ltp * 0.7).toFixed(2));
    }
    setRiskResult(null);
    setError(null);
  }, [selectedLeg]);

  const underlying = selectedLeg?.underlying ?? 'NIFTY';
  const lotSize = getLotSize(underlying);
  const qty = Math.max(1, lots) * lotSize;
  const entryPrice = selectedLeg?.quote.lastPrice ?? 0;

  // Live BSM Breakeven calculation (local 0ms via @paper-trade/shared)
  useEffect(() => {
    if (!selectedLeg || spot <= 0) {
      setBreakeven(null);
      onBreakevenComputed(null);
      return;
    }

    const res = calculateBreakeven({
      spot,
      horizonHours: 2,
      ivShiftPct: -1.5,
      legs: [
        {
          side,
          optionType: selectedLeg.optionType,
          strike: selectedLeg.strike,
          expiry: selectedLeg.expiry,
          qty,
          entryPrice:
            orderType === 'LIMIT' && Number(limitPrice) > 0 ? Number(limitPrice) : entryPrice,
          iv: Math.max(0.05, selectedLeg.quote.impliedVolatility / 100)
        }
      ]
    });
    setBreakeven(res);
    onBreakevenComputed(res);
  }, [selectedLeg, side, qty, orderType, limitPrice, entryPrice, spot, onBreakevenComputed]);

  // Live What-If calculation inside modal (local 0ms)
  useEffect(() => {
    if (!whatIfOpen || !selectedLeg || spot <= 0) return;
    const t = timeToExpiryYears(selectedLeg.expiry);
    const res = whatIfOptionPrice({
      spot,
      strike: selectedLeg.strike,
      timeYears: t,
      rate: DEFAULT_RISK_FREE_RATE,
      volatility: Math.max(0.05, selectedLeg.quote.impliedVolatility / 100),
      optionType: selectedLeg.optionType,
      spotShift,
      hoursElapsed,
      ivShiftPct
    });
    setWhatIfPrice({
      theoreticalPrice: res.theoreticalPrice,
      delta: res.delta,
      thetaPerHour: res.thetaPerHour,
      vega: res.vega
    });
  }, [whatIfOpen, selectedLeg, spot, spotShift, hoursElapsed, ivShiftPct]);

  if (!selectedLeg) {
    return (
      <section className="bg-surface border border-hairline rounded-lg p-5 text-center text-sm text-ink-secondary">
        Click any <strong className="text-ink-primary">CE / PE</strong> price in the option chain
        above to load an order ticket &amp; live BSM breakeven projection.
      </section>
    );
  }

  const effectivePrice =
    orderType === 'LIMIT' && Number(limitPrice) > 0 ? Number(limitPrice) : entryPrice;

  const estCharges = calculateExecutionCharges({
    instrumentType: 'OPTIDX',
    side,
    qty,
    price: effectivePrice
  });

  const estMargin = calculateRequiredMargin({
    instrumentType: 'OPTIDX',
    underlying: selectedLeg.underlying,
    side,
    qty,
    price: effectivePrice,
    spot: spot || selectedLeg.strike,
    strike: selectedLeg.strike,
    optionType: selectedLeg.optionType,
    expiry: selectedLeg.expiry,
    existingPositions: positions
  });

  const buildOrderPayload = (): CreateOrderInput => ({
    clientOrderId: `pt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    mode,
    instrumentKey: selectedLeg.quote.instrumentKey,
    instrumentType: 'OPTIDX',
    underlying: selectedLeg.underlying,
    strike: selectedLeg.strike,
    optionType: selectedLeg.optionType,
    expiry: selectedLeg.expiry,
    side,
    orderType,
    qty,
    limitPrice: orderType === 'LIMIT' ? Number(limitPrice) : null,
    triggerPrice: orderType === 'SL' ? Number(triggerPrice) : null,
    stopLossPrice: orderType === 'BRACKET' && slPrice ? Number(slPrice) : null,
    targetPrice: orderType === 'BRACKET' && targetPrice ? Number(targetPrice) : null
  });

  const handleRiskCheck = async () => {
    setError(null);
    try {
      const res = await api.riskCheck(mode, buildOrderPayload());
      setRiskResult({ riskLevel: res.riskLevel, text: res.analysis.text });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await onPlaceOrder(buildOrderPayload());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="bg-surface p-3.5 space-y-3 border-t border-hairline">
      <header className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-ink-primary">
            {selectedLeg.underlying} {selectedLeg.strike} {selectedLeg.optionType}
          </div>
          <div className="text-[11px] font-mono text-ink-muted">
            LTP ₹{entryPrice.toFixed(2)} · Δ {selectedLeg.quote.greeks.delta.toFixed(2)} · IV{' '}
            {selectedLeg.quote.impliedVolatility.toFixed(1)}%
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => setWhatIfOpen(true)}>
            <Sliders className="w-3.5 h-3.5" />
            What-If
          </Button>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="px-2 h-8 rounded text-xs text-ink-muted hover:text-ink-primary hover:bg-elevated"
              title="Minimize order ticket"
            >
              ×
            </button>
          )}
        </div>
      </header>

      <form onSubmit={handleSubmit} className="space-y-3">
        {/* Side + Order Type */}
        <div className="grid grid-cols-2 gap-3">
          <div className="grid grid-cols-2 bg-canvas border border-hairline rounded p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setSide('BUY')}
              className={`py-1.5 rounded font-semibold ${
                side === 'BUY' ? 'bg-bull text-white' : 'text-ink-secondary'
              }`}
            >
              Buy
            </button>
            <button
              type="button"
              onClick={() => setSide('SELL')}
              className={`py-1.5 rounded font-semibold ${
                side === 'SELL' ? 'bg-bear text-white' : 'text-ink-secondary'
              }`}
            >
              Sell
            </button>
          </div>

          <select
            value={orderType}
            onChange={(e) => setOrderType(e.target.value as OrderType)}
            className="h-9 px-2.5 rounded bg-canvas border border-hairline text-xs text-ink-primary"
          >
            <option value="MARKET">Market</option>
            <option value="LIMIT">Limit</option>
            <option value="SL">Stop Loss</option>
            <option value="BRACKET">Bracket (SL + Target)</option>
          </select>
        </div>

        {/* Lot Stepper + Conditional Price Inputs */}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-ink-muted mb-1">
              Lots ({qty} qty)
            </label>
            <div className="flex items-center h-9 rounded bg-canvas border border-hairline">
              <button
                type="button"
                onClick={() => setLots((l) => Math.max(1, l - 1))}
                className="px-2.5 text-ink-secondary hover:text-ink-primary"
              >
                -
              </button>
              <span className="flex-1 text-center text-xs font-mono tabular-nums">{lots}</span>
              <button
                type="button"
                onClick={() => setLots((l) => l + 1)}
                className="px-2.5 text-ink-secondary hover:text-ink-primary"
              >
                +
              </button>
            </div>
          </div>

          {orderType === 'LIMIT' && (
            <div className="col-span-2">
              <label className="block text-[11px] text-ink-muted mb-1">Limit Price</label>
              <input
                type="number"
                step="0.05"
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
                className="w-full h-9 px-2.5 rounded bg-canvas border border-hairline text-xs font-mono text-ink-primary"
              />
            </div>
          )}

          {orderType === 'SL' && (
            <div className="col-span-2">
              <label className="block text-[11px] text-ink-muted mb-1">Trigger Price</label>
              <input
                type="number"
                step="0.05"
                value={triggerPrice}
                onChange={(e) => setTriggerPrice(e.target.value)}
                className="w-full h-9 px-2.5 rounded bg-canvas border border-hairline text-xs font-mono text-ink-primary"
              />
            </div>
          )}

          {orderType === 'BRACKET' && (
            <>
              <div>
                <label className="block text-[11px] text-ink-muted mb-1">Stop Loss</label>
                <input
                  type="number"
                  step="0.05"
                  value={slPrice}
                  onChange={(e) => setSlPrice(e.target.value)}
                  className="w-full h-9 px-2.5 rounded bg-canvas border border-hairline text-xs font-mono text-ink-primary"
                />
              </div>
              <div>
                <label className="block text-[11px] text-ink-muted mb-1">Target</label>
                <input
                  type="number"
                  step="0.05"
                  value={targetPrice}
                  onChange={(e) => setTargetPrice(e.target.value)}
                  className="w-full h-9 px-2.5 rounded bg-canvas border border-hairline text-xs font-mono text-ink-primary"
                />
              </div>
            </>
          )}
        </div>

        {/* Margin, Fees & Live BSM Breakeven Summary */}
        <div className="p-3 rounded bg-canvas border border-hairline space-y-1.5 text-xs font-mono tabular-nums">
          <div className="flex justify-between">
            <span className="text-ink-muted font-sans">Req Margin / Est Fees</span>
            <span className="text-ink-primary">
              {formatInr(estMargin)} <span className="text-ink-muted">/ {formatInr(estCharges.totalCharges)}</span>
            </span>
          </div>
          {breakeven && (
            <>
              <div className="flex justify-between">
                <span className="text-ink-muted font-sans">Expiry Breakeven</span>
                <span className="text-cobalt">
                  {breakeven.nearestExpiryBreakeven ?? '—'}{' '}
                  {breakeven.expiryJumpPoints !== null && (
                    <span>
                      ({breakeven.expiryJumpPoints >= 0 ? '+' : ''}
                      {breakeven.expiryJumpPoints} pts)
                    </span>
                  )}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-muted font-sans">2h BE (-1.5% IV) / Theta</span>
                <span className="text-amber-text">
                  {breakeven.nearestHorizonBreakeven ?? '—'} · ₹
                  {breakeven.totalThetaPerHour.toFixed(0)}/hr
                </span>
              </div>
            </>
          )}
        </div>

        {riskResult && (
          <div className="p-2.5 rounded bg-elevated border border-hairline text-xs space-y-1">
            <div className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-text" />
              <Badge
                tone={
                  riskResult.riskLevel === 'HIGH'
                    ? 'bear'
                    : riskResult.riskLevel === 'MEDIUM'
                      ? 'amber'
                      : 'bull'
                }
              >
                {riskResult.riskLevel} Risk
              </Badge>
            </div>
            <p className="text-ink-secondary leading-relaxed">{riskResult.text}</p>
          </div>
        )}

        {error && <p className="text-xs text-bear-text">{error}</p>}

        <div className="flex gap-2.5 pt-1">
          <Button type="button" variant="secondary" onClick={() => void handleRiskCheck()}>
            <ShieldCheck className="w-4 h-4" />
            AI Risk Check
          </Button>
          <Button
            type="submit"
            variant={side === 'BUY' ? 'bull' : 'bear'}
            className="flex-1"
            disabled={submitting}
          >
            {submitting ? 'Submitting...' : `${side === 'BUY' ? 'Buy' : 'Sell'} ${qty} Paper Qty`}
          </Button>
        </div>
      </form>

      {/* What-If Option Pricing Modal */}
      <Modal
        open={whatIfOpen}
        onClose={() => setWhatIfOpen(false)}
        title={`What-If BSM Simulator — ${selectedLeg.underlying} ${selectedLeg.strike} ${selectedLeg.optionType}`}
      >
        <div className="space-y-5 text-sm">
          <div className="space-y-3">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-ink-secondary">Index Spot Move</span>
                <span className="font-mono tabular-nums text-ink-primary">
                  {spotShift >= 0 ? '+' : ''}
                  {spotShift} pts ({(spot + spotShift).toFixed(1)})
                </span>
              </div>
              <input
                type="range"
                min={-600}
                max={600}
                step={25}
                value={spotShift}
                onChange={(e) => setSpotShift(Number(e.target.value))}
                className="w-full accent-cobalt"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-ink-secondary">Time Elapsed (Theta Decay)</span>
                <span className="font-mono tabular-nums text-ink-primary">+{hoursElapsed} hrs</span>
              </div>
              <input
                type="range"
                min={0}
                max={72}
                step={1}
                value={hoursElapsed}
                onChange={(e) => setHoursElapsed(Number(e.target.value))}
                className="w-full accent-cobalt"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-ink-secondary">Implied Volatility Shift</span>
                <span className="font-mono tabular-nums text-ink-primary">
                  {ivShiftPct >= 0 ? '+' : ''}
                  {ivShiftPct.toFixed(1)}%
                </span>
              </div>
              <input
                type="range"
                min={-10}
                max={15}
                step={0.5}
                value={ivShiftPct}
                onChange={(e) => setIvShiftPct(Number(e.target.value))}
                className="w-full accent-cobalt"
              />
            </div>
          </div>

          {whatIfPrice && (
            <div className="p-4 rounded-md bg-canvas border border-hairline grid grid-cols-2 gap-4 font-mono tabular-nums">
              <div>
                <div className="text-xs font-sans text-ink-muted">Projected Premium</div>
                <div className="text-lg font-semibold text-ink-primary mt-0.5">
                  ₹{whatIfPrice.theoreticalPrice.toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-xs font-sans text-ink-muted">Projected P&amp;L ({qty} qty)</div>
                {(() => {
                  const diff =
                    (whatIfPrice.theoreticalPrice - entryPrice) *
                    qty *
                    (side === 'BUY' ? 1 : -1);
                  return (
                    <div
                      className={`text-lg font-semibold mt-0.5 ${
                        diff >= 0 ? 'text-bull-text' : 'text-bear-text'
                      }`}
                    >
                      {diff >= 0 ? '+' : ''}
                      {formatInr(diff)}
                    </div>
                  );
                })()}
              </div>
              <div className="text-xs text-ink-secondary">Delta: {whatIfPrice.delta.toFixed(3)}</div>
              <div className="text-xs text-ink-secondary">
                Theta/hr: ₹{(whatIfPrice.thetaPerHour * qty).toFixed(2)}
              </div>
            </div>
          )}
        </div>
      </Modal>
    </section>
  );
}
