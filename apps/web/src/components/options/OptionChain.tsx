import { useMemo, useState } from 'react';
import type { OiShiftSignal, OptionChainAnalytics, OptionSideQuote } from '@paper-trade/shared';
import { ChevronDown, GripVertical, Sigma, SlidersHorizontal, X } from 'lucide-react';

export interface SelectedOptionLeg {
  underlying: string;
  expiry: string;
  strike: number;
  optionType: 'CE' | 'PE';
  side: 'BUY' | 'SELL';
  quote: OptionSideQuote;
}

function formatOi(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(0)}k`;
  return String(Math.round(v));
}

function formatSignedOi(v: number): string {
  if (v === 0) return '0';
  return `${v > 0 ? '+' : ''}${formatOi(v)}`;
}

function formatExpiryLabel(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

function shortShiftTag(sig: OiShiftSignal): { label: string; cls: string } {
  switch (sig.kind) {
    case 'FLOOR_TO_CEILING':
      return { label: 'F→C', cls: 'bg-bear/15 text-bear-text border-bear/30' };
    case 'CEILING_TO_FLOOR':
      return { label: 'C→F', cls: 'bg-bull/15 text-bull-text border-bull/30' };
    case 'PUT_UNWINDING':
      return { label: 'PE↓', cls: 'bg-amber/15 text-amber-text border-amber/30' };
    case 'CALL_SHORT_COVERING':
      return { label: 'CE↓', cls: 'bg-bull/15 text-bull-text border-bull/30' };
    case 'HEAVY_CALL_BUILDUP':
      return { label: 'CE+', cls: 'bg-bear/10 text-bear-text border-bear/25' };
    case 'HEAVY_PUT_BUILDUP':
      return { label: 'PE+', cls: 'bg-bull/10 text-bull-text border-bull/25' };
  }
}

export function OptionChain({
  chain,
  chainSymbol,
  oiShifts = [],
  onSelectChainSymbol,
  onSelectExpiry,
  selectedLeg,
  onSelectLeg,
  onClose
}: {
  chain: OptionChainAnalytics | null;
  chainSymbol: string;
  oiShifts?: OiShiftSignal[];
  onSelectChainSymbol?: (sym: string) => void;
  onSelectExpiry?: (expiry: string) => void;
  selectedLeg?: SelectedOptionLeg | null;
  onSelectLeg: (leg: SelectedOptionLeg) => void;
  onClose?: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [showGreeks, setShowGreeks] = useState(false);
  const [showOiBars, setShowOiBars] = useState(true);

  const maxOi = useMemo(() => {
    if (!chain) return 1;
    let m = 1;
    for (const r of chain.rows) {
      if (r.ce && r.ce.openInterest > m) m = r.ce.openInterest;
      if (r.pe && r.pe.openInterest > m) m = r.pe.openInterest;
    }
    return m;
  }, [chain]);

  const latestShiftByStrike = useMemo(() => {
    const map = new Map<number, OiShiftSignal>();
    const combined = [...(chain?.recentOiShifts ?? []), ...oiShifts];
    for (const sig of combined) {
      const prev = map.get(sig.strike);
      if (!prev || sig.ts >= prev.ts) {
        map.set(sig.strike, sig);
      }
    }
    return map;
  }, [chain?.recentOiShifts, oiShifts]);

  if (!chain) {
    return (
      <section className="flex-1 bg-surface flex flex-col items-center justify-center p-6 text-xs text-ink-secondary">
        Loading option chain &amp; BSM Greeks...
      </section>
    );
  }

  const atmIdx = chain.rows.findIndex((r) => r.strike === chain.atmStrike);
  const visibleRows =
    showAll || atmIdx < 0
      ? chain.rows
      : chain.rows.slice(Math.max(0, atmIdx - 7), Math.min(chain.rows.length, atmIdx + 8));

  const callWallSet = new Set(chain.topCallWalls.map((w) => w.strike));
  const putWallSet = new Set(chain.topPutWalls.map((w) => w.strike));

  const totalCeOi =
    chain.totalCeOi ?? chain.rows.reduce((sum, r) => sum + (r.ce?.openInterest ?? 0), 0);
  const totalPeOi =
    chain.totalPeOi ?? chain.rows.reduce((sum, r) => sum + (r.pe?.openInterest ?? 0), 0);
  const netCeChg =
    chain.netCeChgOi ?? chain.rows.reduce((sum, r) => sum + (r.ce?.changeInOpenInterest ?? 0), 0);
  const netPeChg =
    chain.netPeChgOi ?? chain.rows.reduce((sum, r) => sum + (r.pe?.changeInOpenInterest ?? 0), 0);

  const renderSideCell = (
    strike: number,
    expiry: string,
    optionType: 'CE' | 'PE',
    quote: OptionSideQuote | undefined,
    align: 'left' | 'right'
  ) => {
    if (!quote) {
      return <div className="text-ink-muted font-mono text-xs">—</div>;
    }
    const isSelected =
      selectedLeg?.strike === strike &&
      selectedLeg?.optionType === optionType &&
      selectedLeg?.expiry === expiry;
    const chgOi = quote.changeInOpenInterest;

    return (
      <div
        onClick={() =>
          onSelectLeg({
            underlying: chain.symbol,
            expiry,
            strike,
            optionType,
            side: 'BUY',
            quote
          })
        }
        className={`group relative cursor-pointer px-2 py-2 rounded transition-colors ${
          isSelected ? 'bg-cobalt/10 ring-1 ring-cobalt/30' : 'hover:bg-elevated/80'
        } ${align === 'left' ? 'text-left' : 'text-right'}`}
      >
        <div
          className={`flex items-center gap-1.5 font-mono tabular-nums ${
            align === 'right' ? 'justify-end' : 'justify-start'
          }`}
        >
          <span className="text-[12px] font-medium text-ink-primary">
            ₹{quote.lastPrice.toFixed(2)}
          </span>
        </div>

        <div className="text-[10px] font-mono tabular-nums mt-0.5 text-ink-muted">
          {showGreeks ? (
            <span>
              Δ{quote.greeks.delta.toFixed(2)} · IV {quote.impliedVolatility.toFixed(1)}%
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 flex-wrap">
              <span
                className={
                  optionType === 'CE' && callWallSet.has(strike)
                    ? 'text-bear-text font-medium'
                    : optionType === 'PE' && putWallSet.has(strike)
                      ? 'text-bull-text font-medium'
                      : ''
                }
              >
                {formatOi(quote.openInterest)}
              </span>
              {chgOi !== 0 && (
                <span
                  className={
                    optionType === 'CE'
                      ? chgOi > 0
                        ? 'text-bear-text'
                        : 'text-bull-text'
                      : chgOi > 0
                        ? 'text-bull-text'
                        : 'text-bear-text'
                  }
                  title={`Intraday Change in ${optionType} OI`}
                >
                  ({formatSignedOi(chgOi)})
                </span>
              )}
            </span>
          )}
        </div>

        {/* Hover Quick Buy/Sell Chips */}
        <div
          className={`hidden group-hover:flex items-center gap-1 absolute top-1.5 ${
            align === 'left' ? 'right-1.5' : 'left-1.5'
          }`}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectLeg({
                underlying: chain.symbol,
                expiry,
                strike,
                optionType,
                side: 'BUY',
                quote
              });
            }}
            className="w-5 h-5 rounded bg-bull text-white text-[10px] font-semibold flex items-center justify-center"
            title={`Buy ${strike} ${optionType}`}
          >
            B
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectLeg({
                underlying: chain.symbol,
                expiry,
                strike,
                optionType,
                side: 'SELL',
                quote
              });
            }}
            className="w-5 h-5 rounded bg-bear text-white text-[10px] font-semibold flex items-center justify-center"
            title={`Sell ${strike} ${optionType}`}
          >
            S
          </button>
        </div>
      </div>
    );
  };

  return (
    <section className="flex-1 flex flex-col min-h-0 bg-surface overflow-hidden">
      {/* Drawer Header */}
      <div className="h-10 px-3 border-b border-hairline flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
          <GripVertical className="w-3.5 h-3.5 text-ink-muted" />
          <span>Chain</span>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="p-1 rounded text-ink-muted hover:text-ink-primary hover:bg-elevated"
            title="Collapse panel"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Underlying & Feature Toggles */}
      <div className="px-3 py-2 border-b border-hairline flex items-center justify-between gap-2 shrink-0">
        <div className="relative flex items-center gap-1">
          <select
            value={chainSymbol}
            onChange={(e) => onSelectChainSymbol?.(e.target.value)}
            className="appearance-none bg-transparent pr-5 py-0.5 text-xs font-semibold text-ink-primary cursor-pointer focus:outline-none"
          >
            <option value="NIFTY">NIFTY</option>
            <option value="BANKNIFTY">BANKNIFTY</option>
            <option value="FINNIFTY">FINNIFTY</option>
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-ink-muted -ml-4 pointer-events-none" />
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setShowOiBars((v) => !v)}
            className={`px-2 py-1 rounded-full text-[11px] border transition-colors flex items-center gap-1 ${
              showOiBars
                ? 'bg-elevated border-hairline text-ink-primary font-medium'
                : 'border-hairline text-ink-muted'
            }`}
            title="Toggle Call/Put OI strength bars"
          >
            <SlidersHorizontal className="w-3 h-3" />
            OI
          </button>
          <button
            onClick={() => setShowGreeks((v) => !v)}
            className={`px-2 py-1 rounded-full text-[11px] border transition-colors flex items-center gap-1 ${
              showGreeks
                ? 'bg-cobalt/10 border-cobalt/30 text-cobalt font-medium'
                : 'border-hairline text-ink-muted hover:text-ink-primary'
            }`}
            title="Toggle Option Delta & IV display"
          >
            <Sigma className="w-3 h-3" />
            Greeks
          </button>
          <button
            onClick={() => setShowAll((v) => !v)}
            className="px-2 py-1 rounded-full text-[11px] border border-hairline text-ink-secondary hover:text-ink-primary"
          >
            {showAll ? 'ATM ±7' : 'All'}
          </button>
        </div>
      </div>

      {/* Total Call Writers vs Put Writers Strip */}
      <div className="px-3 py-1.5 border-b border-hairline bg-canvas/50 flex items-center justify-between text-[10px] font-mono tabular-nums shrink-0">
        <span>
          Calls <strong className="text-ink-primary">{formatOi(totalCeOi)}</strong>{' '}
          <span className={netCeChg >= 0 ? 'text-bear-text' : 'text-bull-text'}>
            ({formatSignedOi(netCeChg)})
          </span>
        </span>
        <span>
          Puts <strong className="text-ink-primary">{formatOi(totalPeOi)}</strong>{' '}
          <span className={netPeChg >= 0 ? 'text-bull-text' : 'text-bear-text'}>
            ({formatSignedOi(netPeChg)})
          </span>
        </span>
      </div>

      {/* Column Headers + Expiry Dropdown */}
      <div className="grid grid-cols-3 items-center px-3 py-2 border-b border-hairline text-[11px] text-ink-muted shrink-0">
        <div className="text-left font-medium">Call LTP · OI (Chg)</div>
        <div className="flex justify-center">
          <select
            value={chain.expiry}
            onChange={(e) => onSelectExpiry?.(e.target.value)}
            className="bg-transparent text-ink-primary font-semibold text-[11px] cursor-pointer focus:outline-none"
            title="Select expiry date"
          >
            {(chain.availableExpiries.length > 0 ? chain.availableExpiries : [chain.expiry]).map(
              (exp) => (
                <option key={exp} value={exp}>
                  {formatExpiryLabel(exp)}
                </option>
              )
            )}
          </select>
        </div>
        <div className="text-right font-medium">Put LTP · OI (Chg)</div>
      </div>

      {/* Scrollable Option Strikes + Floating Spot Pill */}
      <div className="flex-1 overflow-y-auto divide-y divide-hairline">
        {visibleRows.map((row) => {
          const isAtm = row.strike === chain.atmStrike;
          const isMaxPain = row.strike === chain.maxPain;
          const cePct = row.ce ? Math.min(100, (row.ce.openInterest / maxOi) * 100) : 0;
          const pePct = row.pe ? Math.min(100, (row.pe.openInterest / maxOi) * 100) : 0;
          const shift = latestShiftByStrike.get(row.strike);
          const shiftMeta = shift ? shortShiftTag(shift) : null;

          return (
            <div key={row.strike}>
              <div
                className={`grid grid-cols-3 items-center px-1.5 ${
                  isAtm ? 'bg-elevated/50' : ''
                }`}
              >
                {renderSideCell(row.strike, row.expiry, 'CE', row.ce, 'left')}

                {/* Center Strike + Flip Badge + Call/Put OI bar */}
                <div className="flex flex-col items-center justify-center py-2 px-1">
                  <div className="text-[12px] font-mono tabular-nums font-semibold text-ink-primary flex items-center gap-1">
                    <span>{row.strike.toLocaleString('en-IN')}</span>
                    {isMaxPain && (
                      <span className="text-[9px] font-sans font-semibold text-amber-text">MP</span>
                    )}
                    {shiftMeta && (
                      <span
                        className={`px-1 py-0 rounded border text-[9px] font-sans font-semibold ${shiftMeta.cls}`}
                        title={shift?.summary}
                      >
                        {shiftMeta.label}
                      </span>
                    )}
                  </div>
                  {showOiBars && (
                    <div className="w-16 h-1 flex items-center justify-center gap-0.5 mt-1.5">
                      <div className="flex-1 flex justify-end bg-elevated rounded-l overflow-hidden h-full">
                        <div
                          className="bg-bear h-full"
                          style={{ width: `${Math.max(8, cePct)}%` }}
                        />
                      </div>
                      <div className="flex-1 flex justify-start bg-elevated rounded-r overflow-hidden h-full">
                        <div
                          className="bg-bull h-full"
                          style={{ width: `${Math.max(8, pePct)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {renderSideCell(row.strike, row.expiry, 'PE', row.pe, 'right')}
              </div>

              {/* Signature Spot Pill Divider right below ATM Strike */}
              {isAtm && (
                <div className="relative h-0 flex items-center justify-center z-10">
                  <div className="px-3 py-0.5 rounded-full bg-ink-primary text-surface text-[11px] font-mono tabular-nums font-medium shadow-sm flex items-center gap-2">
                    <span>
                      {chain.spotPrice.toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2
                      })}
                    </span>
                    <span className="opacity-60">|</span>
                    <span>ATM {chain.atmStrike}</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Clean Footer Analytics Summary */}
      <div className="px-3 py-2 border-t border-hairline bg-canvas/70 flex items-center justify-between text-[11px] font-mono tabular-nums text-ink-secondary shrink-0">
        <span>
          PCR <strong className="text-ink-primary">{chain.pcrOi.toFixed(2)}</strong>
        </span>
        <span>
          MaxPain <strong className="text-amber-text">{chain.maxPain}</strong>
        </span>
        <span>
          Straddle <strong className="text-ink-primary">₹{chain.atmStraddlePrice.toFixed(0)}</strong>
        </span>
      </div>
    </section>
  );
}
