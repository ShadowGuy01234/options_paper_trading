import { useState } from 'react';
import type { OptionChainAnalytics, Order, Position } from '@paper-trade/shared';
import { Badge, Button, formatInr } from '../ui/Primitives';

type DockTab = 'POSITIONS' | 'ORDERS' | 'EXECUTIONS' | 'JOURNAL';

export function PortfolioDock({
  positions,
  orders,
  executions,
  journal,
  chain,
  onSquareOff,
  onFlattenAll,
  onCancelOrder
}: {
  positions: Position[];
  orders: Order[];
  executions: Array<{
    id: string;
    instrument_key: string;
    side: 'BUY' | 'SELL';
    qty: number;
    fill_price: string;
    total_charges: string;
    executed_at: string;
  }>;
  journal: Array<{
    id: string;
    instrument_key: string;
    side: string;
    entry_price: string;
    exit_price: string;
    qty: number;
    net_pnl: string;
    held_minutes: string;
    ai_review_markdown: string;
    tags: string[];
  }>;
  chain: OptionChainAnalytics | null;
  onSquareOff: (instrumentKey: string) => Promise<void>;
  onFlattenAll: () => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
}) {
  const [tab, setTab] = useState<DockTab>('POSITIONS');
  const openOrders = orders.filter((o) => o.status === 'OPEN');

  const ltpLookup = (p: Position): number => {
    if (!chain) return p.avgPrice;
    const row = chain.rows.find((r) => r.strike === p.strike);
    const leg = p.optionType === 'CE' ? row?.ce : row?.pe;
    return leg?.lastPrice ?? p.avgPrice;
  };

  return (
    <section className="bg-surface border border-hairline rounded-lg flex flex-col overflow-hidden min-h-[260px]">
      <header className="px-4 py-2 border-b border-hairline flex items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          {(
            [
              ['POSITIONS', `Positions (${positions.length})`],
              ['ORDERS', `Open Orders (${openOrders.length})`],
              ['EXECUTIONS', `Executions (${executions.length})`],
              ['JOURNAL', `AI Journal (${journal.length})`]
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                tab === id
                  ? 'bg-elevated text-ink-primary'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'POSITIONS' && positions.length > 0 && (
          <Button size="sm" variant="bear" onClick={() => void onFlattenAll()}>
            Flatten All
          </Button>
        )}
      </header>

      <div className="flex-1 overflow-auto p-0">
        {tab === 'POSITIONS' && (
          <table className="w-full text-xs">
            <thead className="border-b border-hairline text-ink-muted">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Contract</th>
                <th className="py-2.5 px-3 text-right font-medium">Net Qty</th>
                <th className="py-2.5 px-3 text-right font-medium">Avg</th>
                <th className="py-2.5 px-3 text-right font-medium">LTP</th>
                <th className="py-2.5 px-3 text-right font-medium">SL / Target</th>
                <th className="py-2.5 px-3 text-right font-medium">MTM P&amp;L</th>
                <th className="py-2.5 px-4 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline font-mono tabular-nums">
              {positions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center font-sans text-ink-muted">
                    No open positions. Click a strike on the option chain to place a paper trade.
                  </td>
                </tr>
              ) : (
                positions.map((p) => {
                  const ltp = ltpLookup(p);
                  const mtm = (ltp - p.avgPrice) * p.netQty;
                  return (
                    <tr key={p.id} className="hover:bg-elevated/40">
                      <td className="py-2.5 px-4 font-sans font-medium text-ink-primary">
                        {p.instrumentKey}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right ${
                          p.netQty > 0 ? 'text-bull-text' : 'text-bear-text'
                        }`}
                      >
                        {p.netQty > 0 ? `+${p.netQty}` : p.netQty}
                      </td>
                      <td className="py-2.5 px-3 text-right text-ink-secondary">
                        {p.avgPrice.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-ink-primary">{ltp.toFixed(2)}</td>
                      <td className="py-2.5 px-3 text-right text-ink-muted">
                        {p.slPrice ?? '—'} / {p.targetPrice ?? '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-medium ${
                          mtm >= 0 ? 'text-bull-text' : 'text-bear-text'
                        }`}
                      >
                        {mtm >= 0 ? '+' : ''}
                        {formatInr(mtm)}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void onSquareOff(p.instrumentKey)}
                        >
                          Square Off
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {tab === 'ORDERS' && (
          <table className="w-full text-xs">
            <thead className="border-b border-hairline text-ink-muted">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Instrument</th>
                <th className="py-2.5 px-3 text-left font-medium">Type</th>
                <th className="py-2.5 px-3 text-right font-medium">Qty</th>
                <th className="py-2.5 px-3 text-right font-medium">Limit / Trigger</th>
                <th className="py-2.5 px-4 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline font-mono tabular-nums">
              {openOrders.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center font-sans text-ink-muted">
                    No open pending orders.
                  </td>
                </tr>
              ) : (
                openOrders.map((o) => (
                  <tr key={o.id}>
                    <td className="py-2.5 px-4 font-sans text-ink-primary">{o.instrumentKey}</td>
                    <td className="py-2.5 px-3">
                      <Badge tone={o.side === 'BUY' ? 'bull' : 'bear'}>
                        {o.side} {o.orderType}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3 text-right">{o.qty}</td>
                    <td className="py-2.5 px-3 text-right">
                      {o.limitPrice ?? o.triggerPrice ?? '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <Button size="sm" variant="ghost" onClick={() => void onCancelOrder(o.id)}>
                        Cancel
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {tab === 'EXECUTIONS' && (
          <table className="w-full text-xs">
            <thead className="border-b border-hairline text-ink-muted">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">Contract</th>
                <th className="py-2.5 px-3 text-left font-medium">Side</th>
                <th className="py-2.5 px-3 text-right font-medium">Qty</th>
                <th className="py-2.5 px-3 text-right font-medium">Fill Price</th>
                <th className="py-2.5 px-4 text-right font-medium">Charges</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline font-mono tabular-nums">
              {executions.map((ex) => (
                <tr key={ex.id}>
                  <td className="py-2.5 px-4 font-sans text-ink-primary">{ex.instrument_key}</td>
                  <td className="py-2.5 px-3">
                    <Badge tone={ex.side === 'BUY' ? 'bull' : 'bear'}>{ex.side}</Badge>
                  </td>
                  <td className="py-2.5 px-3 text-right">{ex.qty}</td>
                  <td className="py-2.5 px-3 text-right">₹{Number(ex.fill_price).toFixed(2)}</td>
                  <td className="py-2.5 px-4 text-right text-ink-muted">
                    ₹{Number(ex.total_charges).toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'JOURNAL' && (
          <div className="p-4 space-y-3">
            {journal.length === 0 ? (
              <p className="text-center text-xs text-ink-muted py-6">
                AI post-trade reviews appear automatically after closing a paper trade.
              </p>
            ) : (
              journal.map((j) => {
                const pnl = Number(j.net_pnl);
                return (
                  <div
                    key={j.id}
                    className="p-3.5 rounded-md bg-canvas border border-hairline space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-ink-primary">
                          {j.instrument_key}
                        </span>
                        {j.tags.map((t) => (
                          <Badge key={t}>{t}</Badge>
                        ))}
                      </div>
                      <span
                        className={`text-xs font-mono tabular-nums font-semibold ${
                          pnl >= 0 ? 'text-bull-text' : 'text-bear-text'
                        }`}
                      >
                        {pnl >= 0 ? '+' : ''}
                        {formatInr(pnl)}
                      </span>
                    </div>
                    <p className="text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                      {j.ai_review_markdown}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </section>
  );
}
