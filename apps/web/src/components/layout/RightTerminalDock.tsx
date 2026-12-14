import { useState } from 'react';
import type {
  Account,
  BreakevenResult,
  CreateOrderInput,
  IndexQuote,
  MacroSnapshot,
  OiShiftSignal,
  OptionChainAnalytics,
  Order,
  Position,
  TradingMode
} from '@paper-trade/shared';
import {
  BarChart2,
  Bookmark,
  Briefcase,
  FileText,
  Layers,
  Link2,
  RefreshCw,
  Send,
  Sparkles,
  Wallet,
  X
} from 'lucide-react';
import type { AiAlertItem } from '../ai/CopilotDrawer';
import { OptionChain, type SelectedOptionLeg } from '../options/OptionChain';
import { OrderTicket } from '../trading/OrderTicket';
import { Badge, Button, formatInr } from '../ui/Primitives';

export type RightDockTab =
  | 'POSITIONS'
  | 'CHAIN'
  | 'ORDERS'
  | 'WATCHLIST'
  | 'DEPTH'
  | 'HOLDINGS'
  | 'BALANCE'
  | 'AI';

export type AiSubTab = 'BRIEFING' | 'ALERTS' | 'RANGE' | 'CHAT' | 'JOURNAL';

export function RightTerminalDock({
  open,
  onToggleOpen,
  activeTab,
  onSelectTab,
  mode,
  spot,
  activeSymbol,
  chainSymbol,
  onSelectSymbol,
  onSelectExpiry,
  indices,
  macro,
  chain,
  oiShifts = [],
  selectedLeg,
  onSelectLeg,
  onDismissLeg,
  onBreakevenComputed,
  onPlaceOrder,
  account,
  positions,
  orders,
  executions,
  journal,
  onSquareOff,
  onFlattenAll,
  onCancelOrder,
  onResetAccount,
  briefingText,
  onRefreshBriefing,
  alerts,
  unreadAlerts,
  rangeResult,
  onSendChat,
  aiSubTab,
  onSelectAiSubTab,
  enabledTabs
}: {
  open: boolean;
  onToggleOpen: () => void;
  activeTab: RightDockTab;
  onSelectTab: (tab: RightDockTab) => void;
  mode: TradingMode;
  spot: number;
  activeSymbol: string;
  chainSymbol: string;
  onSelectSymbol: (sym: string) => void;
  onSelectExpiry: (exp: string) => void;
  indices: IndexQuote[];
  macro?: MacroSnapshot;
  chain: OptionChainAnalytics | null;
  oiShifts?: OiShiftSignal[];
  selectedLeg: SelectedOptionLeg | null;
  onSelectLeg: (leg: SelectedOptionLeg) => void;
  onDismissLeg: () => void;
  onBreakevenComputed: (be: BreakevenResult | null) => void;
  onPlaceOrder: (order: CreateOrderInput) => Promise<void>;
  account: Account | null;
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
  onSquareOff: (instrumentKey: string) => Promise<void>;
  onFlattenAll: () => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
  onResetAccount: () => Promise<void>;
  briefingText: string;
  onRefreshBriefing: () => Promise<void>;
  alerts: AiAlertItem[];
  unreadAlerts: number;
  rangeResult: { label: string; text: string } | null;
  onSendChat: (msg: string) => Promise<string>;
  aiSubTab: AiSubTab;
  onSelectAiSubTab: (tab: AiSubTab) => void;
  enabledTabs?: RightDockTab[];
}) {
  const [loadingBriefing, setLoadingBriefing] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'ai'; text: string }>>([]);
  const [sending, setSending] = useState(false);
  const [resetting, setResetting] = useState(false);

  const openOrders = orders.filter((o) => o.status === 'OPEN');

  const ltpLookup = (p: Position): number => {
    if (!chain) return p.avgPrice;
    const row = chain.rows.find((r) => r.strike === p.strike);
    const leg = p.optionType === 'CE' ? row?.ce : row?.pe;
    return leg?.lastPrice ?? p.avgPrice;
  };

  const unrealizedTotal = positions.reduce((acc, p) => acc + (ltpLookup(p) - p.avgPrice) * p.netQty, 0);

  const allRailItems: Array<{
    id: RightDockTab;
    label: string;
    icon: typeof Layers;
    badge?: number;
  }> = [
    { id: 'POSITIONS', label: 'Positions', icon: Layers, badge: positions.length || undefined },
    { id: 'CHAIN', label: 'Chain', icon: Link2 },
    { id: 'ORDERS', label: 'Orders', icon: FileText, badge: openOrders.length || undefined },
    { id: 'WATCHLIST', label: 'Watchlist', icon: Bookmark },
    { id: 'DEPTH', label: 'Depth', icon: BarChart2 },
    { id: 'HOLDINGS', label: 'Holdings', icon: Briefcase },
    { id: 'BALANCE', label: 'Balance', icon: Wallet },
    { id: 'AI', label: 'AI Pilot', icon: Sparkles, badge: unreadAlerts || undefined }
  ];

  const railItems = enabledTabs
    ? allRailItems.filter((item) => enabledTabs.includes(item.id))
    : allRailItems;

  if (railItems.length === 0) return null;

  const renderPanelHeader = (title: string) => (
    <div className="h-10 px-3 border-b border-hairline flex items-center justify-between shrink-0 bg-surface">
      <span className="text-xs font-semibold text-ink-primary">{title}</span>
      <button
        onClick={onToggleOpen}
        className="p-1 rounded text-ink-muted hover:text-ink-primary hover:bg-elevated"
        title="Collapse panel"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );

  const handleChainSymbolSelect = (sym: string) => {
    const map: Record<string, string> = {
      NIFTY: 'NIFTY 50',
      BANKNIFTY: 'NIFTY BANK',
      FINNIFTY: 'NIFTY FIN SERVICE'
    };
    if (map[sym]) onSelectSymbol(map[sym]);
  };

  return (
    <div className="flex h-full shrink-0 border-t lg:border-t-0 lg:border-l border-hairline bg-surface">
      {/* Main Active Side Panel */}
      {open && (
        <div className="w-full lg:w-[390px] xl:w-[416px] h-[420px] lg:h-full flex flex-col min-w-0 bg-surface overflow-hidden">
          {activeTab === 'CHAIN' && (
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              <OptionChain
                chain={chain}
                chainSymbol={chainSymbol}
                oiShifts={oiShifts}
                onSelectChainSymbol={handleChainSymbolSelect}
                onSelectExpiry={onSelectExpiry}
                selectedLeg={selectedLeg}
                onSelectLeg={onSelectLeg}
                onClose={onToggleOpen}
              />
              {selectedLeg && (
                <div className="max-h-[48%] overflow-y-auto shrink-0 bg-surface">
                  <OrderTicket
                    mode={mode}
                    spot={spot}
                    selectedLeg={selectedLeg}
                    positions={positions}
                    onBreakevenComputed={onBreakevenComputed}
                    onPlaceOrder={onPlaceOrder}
                    onDismiss={onDismissLeg}
                  />
                </div>
              )}
            </div>
          )}

          {activeTab === 'POSITIONS' && (
            <div className="flex-1 flex flex-col min-h-0">
              {renderPanelHeader(`Positions (${positions.length})`)}
              <div className="px-3 py-2 border-b border-hairline flex items-center justify-between text-xs bg-canvas/60">
                <span className="text-ink-secondary">
                  Unrealized MTM:{' '}
                  <strong
                    className={`font-mono tabular-nums ${
                      unrealizedTotal >= 0 ? 'text-bull-text' : 'text-bear-text'
                    }`}
                  >
                    {unrealizedTotal >= 0 ? '+' : ''}
                    {formatInr(unrealizedTotal)}
                  </strong>
                </span>
                {positions.length > 0 && (
                  <Button size="sm" variant="bear" onClick={() => void onFlattenAll()}>
                    Flatten All
                  </Button>
                )}
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-hairline">
                {positions.length === 0 ? (
                  <div className="p-6 text-center text-xs text-ink-muted leading-relaxed">
                    No open positions in <strong>{mode}</strong> mode. Pick any Call or Put strike from{' '}
                    <strong>Chain</strong> to place a paper trade.
                  </div>
                ) : (
                  positions.map((p) => {
                    const ltp = ltpLookup(p);
                    const mtm = (ltp - p.avgPrice) * p.netQty;
                    return (
                      <div key={p.id} className="p-3 space-y-2 hover:bg-elevated/40">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-ink-primary">
                              {p.instrumentKey}
                            </div>
                            <div className="text-[11px] font-mono tabular-nums text-ink-muted mt-0.5">
                              Qty{' '}
                              <span className={p.netQty > 0 ? 'text-bull-text' : 'text-bear-text'}>
                                {p.netQty > 0 ? `+${p.netQty}` : p.netQty}
                              </span>{' '}
                              · Avg ₹{p.avgPrice.toFixed(2)} · LTP ₹{ltp.toFixed(2)}
                            </div>
                          </div>
                          <div className="text-right font-mono tabular-nums">
                            <div
                              className={`text-xs font-semibold ${
                                mtm >= 0 ? 'text-bull-text' : 'text-bear-text'
                              }`}
                            >
                              {mtm >= 0 ? '+' : ''}
                              {formatInr(mtm)}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-ink-muted">
                          <span className="font-mono">
                            SL {p.slPrice ?? '—'} / Tgt {p.targetPrice ?? '—'}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void onSquareOff(p.instrumentKey)}
                          >
                            Square Off
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {activeTab === 'ORDERS' && (
            <div className="flex-1 flex flex-col min-h-0">
              {renderPanelHeader(`Orders (${openOrders.length} open · ${executions.length} fills)`)}
              <div className="flex-1 overflow-y-auto p-3 space-y-4">
                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                    Open Pending Orders ({openOrders.length})
                  </div>
                  {openOrders.length === 0 ? (
                    <div className="p-4 rounded border border-hairline text-xs text-ink-muted text-center">
                      No open pending orders.
                    </div>
                  ) : (
                    <div className="border border-hairline rounded divide-y divide-hairline">
                      {openOrders.map((o) => (
                        <div key={o.id} className="p-2.5 flex items-center justify-between text-xs">
                          <div>
                            <div className="font-medium text-ink-primary">{o.instrumentKey}</div>
                            <div className="text-[11px] font-mono text-ink-muted mt-0.5">
                              {o.side} {o.orderType} · Qty {o.qty} @{' '}
                              {o.limitPrice ?? o.triggerPrice ?? 'MKT'}
                            </div>
                          </div>
                          <Button size="sm" variant="ghost" onClick={() => void onCancelOrder(o.id)}>
                            Cancel
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                    Recent Executions ({executions.length})
                  </div>
                  {executions.length === 0 ? (
                    <div className="p-4 rounded border border-hairline text-xs text-ink-muted text-center">
                      No executed fills yet.
                    </div>
                  ) : (
                    <div className="border border-hairline rounded divide-y divide-hairline">
                      {executions.slice(0, 20).map((ex) => (
                        <div key={ex.id} className="p-2.5 flex items-center justify-between text-xs">
                          <div>
                            <div className="font-medium text-ink-primary">{ex.instrument_key}</div>
                            <div className="text-[11px] font-mono text-ink-muted">
                              <span className={ex.side === 'BUY' ? 'text-bull-text' : 'text-bear-text'}>
                                {ex.side}
                              </span>{' '}
                              {ex.qty} @ ₹{Number(ex.fill_price).toFixed(2)}
                            </div>
                          </div>
                          <div className="text-right font-mono text-[11px] text-ink-muted">
                            Fees ₹{Number(ex.total_charges).toFixed(2)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'WATCHLIST' && (
            <div className="flex-1 flex flex-col min-h-0">
              {renderPanelHeader('Indices & Global Macro')}
              <div className="flex-1 overflow-y-auto divide-y divide-hairline">
                {(['NIFTY 50', 'NIFTY BANK', 'NIFTY FIN SERVICE', 'INDIA VIX'] as const).map((sym) => {
                  const idx = indices.find((i) => i.symbol.toUpperCase() === sym);
                  const selectable = sym !== 'INDIA VIX';
                  const active = sym === activeSymbol;
                  return (
                    <button
                      key={sym}
                      disabled={!selectable}
                      onClick={() => selectable && onSelectSymbol(sym)}
                      className={`w-full px-3.5 py-2.5 flex items-center justify-between text-left transition-colors ${
                        active ? 'bg-cobalt/8' : selectable ? 'hover:bg-elevated/60' : ''
                      }`}
                    >
                      <div>
                        <div className="text-xs font-semibold text-ink-primary">{sym}</div>
                        <div className="text-[10px] text-ink-muted">NSE Index Spot</div>
                      </div>
                      {idx ? (
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-xs font-semibold text-ink-primary">
                            {idx.last.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </div>
                          <div
                            className={`text-[11px] ${
                              idx.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'
                            }`}
                          >
                            {idx.variation >= 0 ? '+' : ''}
                            {idx.variation.toFixed(2)} ({idx.percentChange >= 0 ? '+' : ''}
                            {idx.percentChange.toFixed(2)}%)
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-muted">—</span>
                      )}
                    </button>
                  );
                })}

                {(macro?.assets ?? []).map((item) => (
                  <div
                    key={item.ticker}
                    className="px-3.5 py-2.5 flex items-center justify-between text-xs"
                  >
                    <div>
                      <div className="font-medium text-ink-primary">{item.label}</div>
                      <div className="text-[10px] font-mono text-ink-muted">{item.ticker}</div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="font-medium text-ink-primary">{item.price.toFixed(2)}</div>
                      <div
                        className={`text-[11px] ${
                          item.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'
                        }`}
                      >
                        {item.percentChange >= 0 ? '+' : ''}
                        {item.percentChange.toFixed(2)}%
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'DEPTH' && (
            <div className="flex-1 flex flex-col min-h-0 overflow-y-auto">
              {renderPanelHeader('Market Depth & OI Walls')}
              <div className="p-3 space-y-4">
                {chain && (
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2.5 rounded border border-hairline bg-canvas/60 space-y-1">
                      <div className="text-[11px] text-ink-muted">Call Resistance Walls</div>
                      {chain.topCallWalls.slice(0, 3).map((w) => (
                        <div key={w.strike} className="flex justify-between font-mono tabular-nums">
                          <span className="font-medium">{w.strike} CE</span>
                          <span className="text-bear-text">{(w.oi / 1000).toFixed(0)}k</span>
                        </div>
                      ))}
                    </div>
                    <div className="p-2.5 rounded border border-hairline bg-canvas/60 space-y-1">
                      <div className="text-[11px] text-ink-muted">Put Support Walls</div>
                      {chain.topPutWalls.slice(0, 3).map((w) => (
                        <div key={w.strike} className="flex justify-between font-mono tabular-nums">
                          <span className="font-medium">{w.strike} PE</span>
                          <span className="text-bull-text">{(w.oi / 1000).toFixed(0)}k</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedLeg ? (
                  <div className="space-y-3">
                    <div className="p-3 rounded border border-hairline bg-canvas/60 space-y-2 text-xs font-mono tabular-nums">
                      <div className="font-sans font-semibold text-ink-primary">
                        {selectedLeg.underlying} {selectedLeg.strike} {selectedLeg.optionType}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="text-bull-text">Bid ₹{selectedLeg.quote.bidPrice.toFixed(2)}</div>
                        <div className="text-bear-text text-right">
                          Ask ₹{selectedLeg.quote.askPrice.toFixed(2)}
                        </div>
                      </div>
                      <div className="grid grid-cols-4 gap-1 pt-1 border-t border-hairline text-[11px] text-ink-secondary">
                        <span>Δ {selectedLeg.quote.greeks.delta.toFixed(2)}</span>
                        <span>Γ {selectedLeg.quote.greeks.gamma.toFixed(4)}</span>
                        <span>Θ {selectedLeg.quote.greeks.thetaPerDay.toFixed(1)}</span>
                        <span>ν {selectedLeg.quote.greeks.vega.toFixed(1)}</span>
                      </div>
                    </div>
                    <OrderTicket
                      mode={mode}
                      spot={spot}
                      selectedLeg={selectedLeg}
                      positions={positions}
                      onBreakevenComputed={onBreakevenComputed}
                      onPlaceOrder={onPlaceOrder}
                    />
                  </div>
                ) : (
                  <div className="p-4 rounded border border-hairline text-xs text-ink-muted text-center">
                    Click any Call/Put strike in <strong>Chain</strong> to inspect Bid/Ask depth,
                    BSM Greeks, and live breakevens.
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'HOLDINGS' && (
            <div className="flex-1 flex flex-col min-h-0">
              {renderPanelHeader('Holdings & Overnight Risk')}
              <div className="flex-1 overflow-y-auto p-3 space-y-4">
                {account && (
                  <div className="p-3 rounded border border-hairline bg-canvas/70 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-ink-secondary">Margin Utilization</span>
                      <span className="font-mono tabular-nums font-medium">
                        {account.initialCapital > 0
                          ? ((account.blockedMargin / account.initialCapital) * 100).toFixed(1)
                          : '0.0'}
                        %
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-elevated overflow-hidden">
                      <div
                        className="h-full bg-cobalt"
                        style={{
                          width: `${
                            account.initialCapital > 0
                              ? Math.min(100, (account.blockedMargin / account.initialCapital) * 100)
                              : 0
                          }%`
                        }}
                      />
                    </div>
                    <div className="flex justify-between text-[11px] text-ink-muted font-mono tabular-nums">
                      <span>Used {formatInr(account.blockedMargin)}</span>
                      <span>Free {formatInr(account.availableMargin)}</span>
                    </div>
                  </div>
                )}

                {positions.length === 0 ? (
                  <div className="p-5 rounded border border-hairline text-xs text-ink-muted text-center">
                    No active contract holdings. Open trades appear here with MTM &amp; expiry details.
                  </div>
                ) : (
                  <div className="border border-hairline rounded divide-y divide-hairline">
                    {positions.map((p) => {
                      const ltp = ltpLookup(p);
                      const mtm = (ltp - p.avgPrice) * p.netQty;
                      return (
                        <div key={p.id} className="p-3 flex items-center justify-between text-xs">
                          <div>
                            <div className="font-semibold text-ink-primary">{p.instrumentKey}</div>
                            <div className="text-[11px] font-mono text-ink-muted">
                              {p.netQty} qty · Exp {p.expiry ?? '—'}
                            </div>
                          </div>
                          <div className="text-right font-mono tabular-nums">
                            <div className={mtm >= 0 ? 'text-bull-text font-semibold' : 'text-bear-text font-semibold'}>
                              {mtm >= 0 ? '+' : ''}
                              {formatInr(mtm)}
                            </div>
                            <div className="text-[11px] text-ink-muted">LTP ₹{ltp.toFixed(2)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'BALANCE' && (
            <div className="flex-1 flex flex-col min-h-0">
              {renderPanelHeader(`Paper Balance (${mode})`)}
              <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
                {account ? (
                  <>
                    <div className="p-3.5 rounded-md border border-hairline bg-canvas/70 space-y-2.5 font-mono tabular-nums">
                      <div className="flex justify-between">
                        <span className="font-sans text-ink-secondary">Initial Capital</span>
                        <span className="font-semibold text-ink-primary">
                          {formatInr(account.initialCapital)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="font-sans text-ink-secondary">Available Margin</span>
                        <span className="font-semibold text-bull-text">
                          {formatInr(account.availableMargin)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="font-sans text-ink-secondary">Used Margin</span>
                        <span className="text-ink-primary">{formatInr(account.blockedMargin)}</span>
                      </div>
                      <div className="border-t border-hairline pt-2 flex justify-between">
                        <span className="font-sans text-ink-secondary">Realized P&amp;L</span>
                        <span
                          className={
                            account.realizedPnl >= 0 ? 'text-bull-text font-semibold' : 'text-bear-text font-semibold'
                          }
                        >
                          {account.realizedPnl >= 0 ? '+' : ''}
                          {formatInr(account.realizedPnl)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="font-sans text-ink-secondary">Unrealized MTM</span>
                        <span
                          className={
                            unrealizedTotal >= 0 ? 'text-bull-text font-semibold' : 'text-bear-text font-semibold'
                          }
                        >
                          {unrealizedTotal >= 0 ? '+' : ''}
                          {formatInr(unrealizedTotal)}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="w-full"
                        disabled={resetting}
                        onClick={async () => {
                          setResetting(true);
                          try {
                            await onResetAccount();
                          } finally {
                            setResetting(false);
                          }
                        }}
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
                        Reset {mode} Paper Account
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="text-ink-muted text-center py-6">Loading ledger...</p>
                )}
              </div>
            </div>
          )}

          {activeTab === 'AI' && (
            <div className="flex-1 flex flex-col min-h-0">
              {renderPanelHeader(`AI Co-Pilot — ${activeSymbol}`)}
              <div className="p-2 border-b border-hairline grid grid-cols-5 gap-1 text-[11px] bg-canvas/60 shrink-0">
                {(
                  [
                    ['BRIEFING', 'Brief'],
                    ['ALERTS', `5m(${alerts.length})`],
                    ['RANGE', 'Range'],
                    ['CHAT', 'Chat'],
                    ['JOURNAL', `Jrn(${journal.length})`]
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => onSelectAiSubTab(id)}
                    className={`py-1 rounded font-medium ${
                      aiSubTab === id
                        ? 'bg-surface text-ink-primary shadow-sm border border-hairline'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
                {aiSubTab === 'BRIEFING' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-[11px] text-ink-muted">
                      <span>Option Chain + Gift Nifty + Macro</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={loadingBriefing}
                        onClick={async () => {
                          setLoadingBriefing(true);
                          try {
                            await onRefreshBriefing();
                          } finally {
                            setLoadingBriefing(false);
                          }
                        }}
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingBriefing ? 'animate-spin' : ''}`} />
                        Refresh
                      </Button>
                    </div>
                    <div className="p-3 rounded border border-hairline bg-canvas text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                      {briefingText || 'Click Refresh to generate a live macro + option-chain briefing.'}
                    </div>
                  </div>
                )}

                {aiSubTab === 'ALERTS' && (
                  <div className="space-y-2.5">
                    {alerts.length === 0 ? (
                      <p className="text-xs text-ink-muted py-6 text-center">
                        No 5m candlestick pattern alerts yet.
                      </p>
                    ) : (
                      alerts.map((a) => (
                        <div key={a.id} className="p-2.5 rounded border border-hairline bg-canvas space-y-1">
                          <div className="flex items-center justify-between">
                            <Badge tone={a.direction === 'BEARISH' ? 'bear' : 'bull'}>
                              {a.timeframe} · {a.patternName}
                            </Badge>
                            <span className="text-[10px] font-mono text-ink-muted">
                              {new Date(a.candleTs * 1000).toISOString().slice(11, 16)}
                            </span>
                          </div>
                          <p className="text-xs text-ink-secondary leading-relaxed">{a.summary}</p>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {aiSubTab === 'RANGE' && (
                  <div className="space-y-3">
                    {!rangeResult ? (
                      <p className="text-xs text-ink-muted py-6 text-center">
                        Click <strong>AI Range</strong> in the chart toolbar, pick start &amp; end bars,
                        and ask any question about that window.
                      </p>
                    ) : (
                      <div className="p-3 rounded border border-hairline bg-canvas space-y-2">
                        <Badge tone="cobalt">{rangeResult.label}</Badge>
                        <p className="text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                          {rangeResult.text}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {aiSubTab === 'CHAT' && (
                  <div className="flex-1 flex flex-col gap-2 min-h-0">
                    <div className="flex-1 space-y-2 overflow-y-auto">
                      {chatHistory.length === 0 && (
                        <p className="text-xs text-ink-muted py-6 text-center">
                          Ask about option breakeven jumps, IV crush, Theta decay, or open positions.
                        </p>
                      )}
                      {chatHistory.map((m, idx) => (
                        <div
                          key={idx}
                          className={`p-2.5 rounded text-xs leading-relaxed whitespace-pre-line ${
                            m.role === 'user'
                              ? 'bg-elevated text-ink-primary ml-5'
                              : 'bg-canvas border border-hairline text-ink-secondary mr-3'
                          }`}
                        >
                          {m.text}
                        </div>
                      ))}
                    </div>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const q = chatInput.trim();
                        if (!q) return;
                        setChatInput('');
                        setChatHistory((prev) => [...prev, { role: 'user', text: q }]);
                        setSending(true);
                        try {
                          const answer = await onSendChat(q);
                          setChatHistory((prev) => [...prev, { role: 'ai', text: answer }]);
                        } finally {
                          setSending(false);
                        }
                      }}
                      className="flex gap-2 pt-2 border-t border-hairline"
                    >
                      <input
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        placeholder="Ask AI Co-Pilot..."
                        className="flex-1 h-8 px-2.5 rounded bg-canvas border border-hairline text-xs text-ink-primary"
                      />
                      <Button type="submit" size="sm" variant="primary" disabled={sending}>
                        <Send className="w-3.5 h-3.5" />
                      </Button>
                    </form>
                  </div>
                )}

                {aiSubTab === 'JOURNAL' && (
                  <div className="space-y-2.5">
                    {journal.length === 0 ? (
                      <p className="text-xs text-ink-muted py-6 text-center">
                        AI post-trade reviews appear after closing a paper trade.
                      </p>
                    ) : (
                      journal.map((j) => {
                        const pnl = Number(j.net_pnl);
                        return (
                          <div key={j.id} className="p-2.5 rounded border border-hairline bg-canvas space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-ink-primary">
                                {j.instrument_key}
                              </span>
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
            </div>
          )}
        </div>
      )}

      {/* Far-Right Vertical Icon Navigation Rail (matches Groww/Dhan terminal rail) */}
      <nav className="w-14 border-l border-hairline bg-surface flex flex-col items-center py-2 gap-1 shrink-0">
        {railItems.map((item) => {
          const Icon = item.icon;
          const isActive = open && activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                if (open && activeTab === item.id) {
                  onToggleOpen();
                } else {
                  onSelectTab(item.id);
                  if (!open) onToggleOpen();
                }
              }}
              className={`relative w-12 py-2 rounded-md flex flex-col items-center justify-center gap-1 transition-colors ${
                isActive
                  ? 'bg-elevated text-ink-primary font-semibold'
                  : 'text-ink-muted hover:text-ink-primary hover:bg-elevated/60'
              }`}
              title={item.label}
            >
              <Icon className={`w-4 h-4 ${isActive ? 'text-cobalt' : ''}`} />
              <span className="text-[10px] leading-none tracking-tight">{item.label}</span>
              {item.badge !== undefined && (
                <span className="absolute top-1 right-1.5 min-w-[14px] h-3.5 px-1 rounded-full bg-cobalt text-white text-[9px] font-mono flex items-center justify-center">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
