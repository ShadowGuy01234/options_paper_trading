import { useState } from 'react';
import type { OptionChainAnalytics, OptionSideQuote } from '@paper-trade/shared';
import { Badge } from '../ui/Primitives';

export interface SelectedOptionLeg {
  underlying: string;
  expiry: string;
  strike: number;
  optionType: 'CE' | 'PE';
  side: 'BUY' | 'SELL';
  quote: OptionSideQuote;
}

function formatOi(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(0)}k`;
  return String(v);
}

export function OptionChain({
  chain,
  onSelectLeg
}: {
  chain: OptionChainAnalytics | null;
  onSelectLeg: (leg: SelectedOptionLeg) => void;
}) {
  const [showAll, setShowAll] = useState(false);

  if (!chain) {
    return (
      <section className="bg-surface border border-hairline rounded-lg p-4 h-[360px] flex items-center justify-center text-sm text-ink-secondary">
        Loading option chain &amp; BSM Greeks...
      </section>
    );
  }

  const atmIdx = chain.rows.findIndex((r) => r.strike === chain.atmStrike);
  const visibleRows = showAll || atmIdx < 0
    ? chain.rows
    : chain.rows.slice(Math.max(0, atmIdx - 6), Math.min(chain.rows.length, atmIdx + 7));

  const callWallSet = new Set(chain.topCallWalls.map((w) => w.strike));
  const putWallSet = new Set(chain.topPutWalls.map((w) => w.strike));

  const renderTrigger = (
    strike: number,
    expiry: string,
    optionType: 'CE' | 'PE',
    quote: OptionSideQuote | undefined
  ) => {
    if (!quote) return <span className="text-ink-muted">—</span>;
    return (
      <div className="group flex items-center justify-end gap-1.5 font-mono tabular-nums">
        <div className="hidden group-hover:flex items-center gap-1">
          <button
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
            className="px-1.5 py-0.5 rounded bg-bull text-white text-[10px] font-semibold"
          >
            B
          </button>
          <button
            onClick={() =>
              onSelectLeg({
                underlying: chain.symbol,
                expiry,
                strike,
                optionType,
                side: 'SELL',
                quote
              })
            }
            className="px-1.5 py-0.5 rounded bg-bear text-white text-[10px] font-semibold"
          >
            S
          </button>
        </div>
        <button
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
          className="text-ink-primary hover:text-cobalt font-medium"
        >
          {quote.lastPrice.toFixed(2)}
        </button>
      </div>
    );
  };

  return (
    <section className="bg-surface border border-hairline rounded-lg flex flex-col overflow-hidden h-[370px]">
      <header className="px-4 py-2.5 border-b border-hairline flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
            {chain.symbol} Chain
          </h2>
          <Badge>{chain.expiry}</Badge>
          <span className="text-xs font-mono tabular-nums text-ink-secondary">
            PCR <strong className="text-ink-primary">{chain.pcrOi.toFixed(2)}</strong>
          </span>
          <span className="text-xs font-mono tabular-nums text-ink-secondary">
            MaxPain <strong className="text-amber-text">{chain.maxPain}</strong>
          </span>
        </div>

        <button
          onClick={() => setShowAll((v) => !v)}
          className="text-xs text-ink-secondary hover:text-ink-primary"
        >
          {showAll ? 'ATM ±6' : 'All Strikes'}
        </button>
      </header>

      <div className="flex-1 overflow-auto">
        <table className="w-full text-xs border-collapse">
          <thead className="sticky top-0 bg-surface border-b border-hairline text-[11px] text-ink-muted">
            <tr>
              <th className="py-2 px-2 text-right font-medium">CE OI</th>
              <th className="py-2 px-2 text-right font-medium">IV</th>
              <th className="py-2 px-2 text-right font-medium">CE LTP</th>
              <th className="py-2 px-2 text-center font-medium bg-elevated/60">Strike</th>
              <th className="py-2 px-2 text-right font-medium">PE LTP</th>
              <th className="py-2 px-2 text-right font-medium">IV</th>
              <th className="py-2 px-2 text-right font-medium">PE OI</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline font-mono tabular-nums">
            {visibleRows.map((row) => {
              const isAtm = row.strike === chain.atmStrike;
              const isMaxPain = row.strike === chain.maxPain;
              return (
                <tr
                  key={row.strike}
                  className={`hover:bg-elevated/50 transition-colors ${
                    isAtm ? 'bg-cobalt/10' : ''
                  }`}
                >
                  <td
                    className={`py-2 px-2 text-right ${
                      callWallSet.has(row.strike) ? 'text-bear-text font-medium' : 'text-ink-secondary'
                    }`}
                  >
                    {row.ce ? formatOi(row.ce.openInterest) : '—'}
                  </td>
                  <td className="py-2 px-2 text-right text-ink-muted">
                    {row.ce ? `${row.ce.impliedVolatility.toFixed(1)}` : '—'}
                  </td>
                  <td className="py-2 px-2 text-right">
                    {renderTrigger(row.strike, row.expiry, 'CE', row.ce)}
                  </td>
                  <td className="py-2 px-2 text-center font-semibold bg-elevated/40 text-ink-primary">
                    {row.strike}
                    {isMaxPain && <span className="ml-1 text-[9px] text-amber-text">MP</span>}
                  </td>
                  <td className="py-2 px-2 text-right">
                    {renderTrigger(row.strike, row.expiry, 'PE', row.pe)}
                  </td>
                  <td className="py-2 px-2 text-right text-ink-muted">
                    {row.pe ? `${row.pe.impliedVolatility.toFixed(1)}` : '—'}
                  </td>
                  <td
                    className={`py-2 px-2 text-right ${
                      putWallSet.has(row.strike) ? 'text-bull-text font-medium' : 'text-ink-secondary'
                    }`}
                  >
                    {row.pe ? formatOi(row.pe.openInterest) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
