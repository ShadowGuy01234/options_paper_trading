import { useState } from 'react';
import type { Account, IndexQuote, MacroSnapshot, ReplayStatus, TradingMode } from '@paper-trade/shared';
import {
  Bell,
  Globe2,
  LogOut,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Search,
  Sun,
  Wand2
} from 'lucide-react';
import type { ChartTheme } from '../chart/CandleWorkspace';
import { formatInr } from '../ui/Primitives';

const SYMBOLS = [
  { label: 'NIFTY 50', short: 'NIFTY', aliases: ['NIFTY 50'] },
  { label: 'NIFTY BANK', short: 'BANKNIFTY', aliases: ['NIFTY BANK'] },
  {
    label: 'NIFTY FIN SERVICE',
    short: 'FINNIFTY',
    aliases: ['NIFTY FIN SERVICE', 'NIFTY FINANCIAL SERVICES']
  }
] as const;

function findIndexQuote(indices: IndexQuote[], targetLabel: string): IndexQuote | undefined {
  const entry = SYMBOLS.find((s) => s.label === targetLabel);
  const aliases = entry ? entry.aliases : [targetLabel.toUpperCase()];
  return indices.find((i) => aliases.includes(i.symbol.toUpperCase() as never));
}

export function WorkspaceShell({
  username,
  activeSymbol,
  onSelectSymbol,
  indices,
  macro,
  replayStatus,
  onReplayControl,
  wsConnected,
  rttMs,
  account,
  unrealizedPnl,
  unreadAlerts,
  theme,
  onToggleTheme,
  onOpenMacro,
  onOpenAlerts,
  onOpenWizard,
  showMacro = true,
  showAlerts = true,
  onLogout,
  children
}: {
  username?: string;
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  indices: IndexQuote[];
  macro?: MacroSnapshot;
  replayStatus: ReplayStatus | null;
  onReplayControl: (body: {
    mode?: TradingMode;
    action?: 'PLAY' | 'PAUSE' | 'RESTART' | 'STEP';
    speed?: 1 | 5 | 10;
  }) => void;
  wsConnected: boolean;
  rttMs: number | null;
  account: Account | null;
  unrealizedPnl: number;
  unreadAlerts: number;
  theme: ChartTheme;
  onToggleTheme: () => void;
  onOpenMacro: () => void;
  onOpenAlerts: () => void;
  onOpenWizard?: () => void;
  showMacro?: boolean;
  showAlerts?: boolean;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);

  const mode: TradingMode = replayStatus?.mode ?? 'REPLAY';
  const totalPnl = (account?.realizedPnl ?? 0) + unrealizedPnl;
  const vix = indices.find((i) => i.symbol.toUpperCase() === 'INDIA VIX');

  const searchableItems = [
    ...SYMBOLS.map((s) => ({
      symbol: s.label,
      tag: s.short,
      quote: findIndexQuote(indices, s.label)
    })),
    ...(macro?.assets ?? []).slice(0, 6).map((m) => ({
      symbol: m.label,
      tag: m.ticker,
      quote: undefined,
      macroPrice: m.price,
      macroPct: m.percentChange
    }))
  ].filter(
    (item) =>
      !searchQuery.trim() ||
      item.symbol.toLowerCase().includes(searchQuery.toLowerCase()) ||
      item.tag.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="h-screen flex flex-col bg-surface text-ink-primary overflow-hidden">
      {/* Primary Top Bar */}
      <header className="h-12 px-4 bg-surface border-b border-hairline flex items-center justify-between gap-4 shrink-0">
        {/* Brand + Mode/Replay Controls */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-[#00D09C] to-[#2563EB] flex items-center justify-center shadow-sm">
              <div className="w-3.5 h-3.5 rounded-full border-2 border-white/90" />
            </div>
            <span className="text-[15px] font-semibold tracking-tight text-ink-primary">
              StrikeLab
            </span>
            <span
              className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-bull' : 'bg-bear'}`}
              title={wsConnected ? `WebSocket connected (${rttMs ?? 2} ms)` : 'Disconnected'}
            />
          </div>

          <div className="hidden md:flex items-center gap-2 pl-3 border-l border-hairline">
            <div className="flex items-center rounded-md bg-elevated p-0.5 text-xs border border-hairline">
              <button
                onClick={() => onReplayControl({ mode: 'LIVE' })}
                className={`px-2.5 py-0.5 rounded font-medium transition-colors ${
                  mode === 'LIVE'
                    ? 'bg-bull text-white'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                Live
              </button>
              <button
                onClick={() => onReplayControl({ mode: 'REPLAY' })}
                className={`px-2.5 py-0.5 rounded font-medium transition-colors ${
                  mode === 'REPLAY'
                    ? 'bg-cobalt text-white'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                Replay
              </button>
            </div>

            {mode === 'REPLAY' && replayStatus && (
              <div className="flex items-center gap-0.5 bg-elevated border border-hairline rounded-md px-1 py-0.5">
                <button
                  onClick={() =>
                    onReplayControl({ action: replayStatus.isPlaying ? 'PAUSE' : 'PLAY' })
                  }
                  className="p-1 text-ink-secondary hover:text-ink-primary"
                  title={replayStatus.isPlaying ? 'Pause replay' : 'Play replay'}
                >
                  {replayStatus.isPlaying ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={() => onReplayControl({ action: 'RESTART' })}
                  className="p-1 text-ink-secondary hover:text-ink-primary"
                  title="Restart replay session"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                {([1, 5, 10] as const).map((spd) => (
                  <button
                    key={spd}
                    onClick={() => onReplayControl({ speed: spd })}
                    className={`px-1.5 py-0.5 rounded text-[11px] font-mono ${
                      replayStatus.speed === spd
                        ? 'bg-surface text-ink-primary font-semibold shadow-sm'
                        : 'text-ink-muted hover:text-ink-primary'
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            )}

            <span className="text-[11px] font-mono text-ink-muted hidden xl:inline">
              {wsConnected ? `${rttMs ?? 2} ms` : 'Offline'}
            </span>
          </div>
        </div>

        {/* Center/Right: Search Bar + Margin Pill + Notifications + Theme */}
        <div className="flex items-center gap-2.5">
          <div className="relative hidden sm:block w-64 lg:w-72">
            <Search className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 150)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search NIFTY, BANKNIFTY, Global..."
              className="w-full h-8 pl-8 pr-3 rounded-md bg-canvas border border-hairline text-xs text-ink-primary placeholder:text-ink-muted focus:border-cobalt focus:outline-none"
            />
            {searchOpen && (
              <div className="absolute left-0 right-0 top-9 z-40 bg-surface border border-hairline rounded-md shadow-md py-1 max-h-64 overflow-y-auto">
                {searchableItems.map((item) => {
                  const isIndex = SYMBOLS.some((s) => s.label === item.symbol);
                  return (
                    <button
                      key={item.symbol}
                      onMouseDown={() => {
                        if (isIndex) {
                          onSelectSymbol(item.symbol);
                        } else {
                          onOpenMacro();
                        }
                        setSearchQuery('');
                        setSearchOpen(false);
                      }}
                      className="w-full px-3 py-2 text-left text-xs hover:bg-elevated flex items-center justify-between"
                    >
                      <div>
                        <div className="font-medium text-ink-primary">{item.symbol}</div>
                        <div className="text-[10px] text-ink-muted font-mono">{item.tag}</div>
                      </div>
                      {item.quote ? (
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-ink-primary">{item.quote.last.toFixed(2)}</div>
                          <div
                            className={`text-[10px] ${
                              item.quote.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'
                            }`}
                          >
                            {item.quote.percentChange >= 0 ? '+' : ''}
                            {item.quote.percentChange.toFixed(2)}%
                          </div>
                        </div>
                      ) : 'macroPrice' in item && item.macroPrice !== undefined ? (
                        <div className="text-right font-mono tabular-nums text-ink-secondary">
                          {item.macroPrice.toFixed(2)}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {account && (
            <div className="hidden lg:flex items-center gap-3 px-2.5 py-1 rounded-md bg-canvas border border-hairline text-xs font-mono tabular-nums">
              <span className="text-ink-secondary">
                Avail <strong className="text-ink-primary font-semibold">{formatInr(account.availableMargin)}</strong>
              </span>
              <span className="w-px h-3.5 bg-hairline" />
              <span className={totalPnl >= 0 ? 'text-bull-text font-semibold' : 'text-bear-text font-semibold'}>
                {totalPnl >= 0 ? '+' : ''}
                {formatInr(totalPnl)}
              </span>
            </div>
          )}

          {onOpenWizard && (
            <button
              onClick={onOpenWizard}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-elevated border border-hairline"
              title="Customize what you see (Setup Wizard)"
            >
              <Wand2 className="w-3.5 h-3.5 text-cobalt" />
              <span className="hidden sm:inline">Customize</span>
            </button>
          )}

          {showMacro && (
            <button
              onClick={onOpenMacro}
              className="p-1.5 rounded-md text-ink-secondary hover:text-ink-primary hover:bg-elevated"
              title="Global Macro & Commodities"
            >
              <Globe2 className="w-4 h-4" />
            </button>
          )}

          {showAlerts && (
            <button
              onClick={onOpenAlerts}
              className="relative p-1.5 rounded-md text-ink-secondary hover:text-ink-primary hover:bg-elevated"
              title="AI 5m Pattern Alerts & Co-Pilot (Ctrl+K)"
            >
              <Bell className="w-4 h-4" />
              {unreadAlerts > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-bear text-white text-[10px] font-mono font-semibold flex items-center justify-center">
                  {unreadAlerts}
                </span>
              )}
            </button>
          )}

          <button
            onClick={onToggleTheme}
            className="p-1.5 rounded-md text-ink-secondary hover:text-ink-primary hover:bg-elevated"
            title={theme === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode'}
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>

          {username && (
            <span className="hidden xl:inline-flex items-center px-2 py-1 rounded-md bg-elevated border border-hairline text-xs font-mono text-ink-secondary">
              @{username}
            </span>
          )}

          <button
            onClick={onLogout}
            className="p-1.5 rounded-md text-ink-secondary hover:text-bear-text hover:bg-elevated"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Secondary Market Ticker Tape Strip (mirrors screenshot index + commodity ribbon) */}
      <div className="h-9 px-4 bg-surface border-b border-hairline flex items-center gap-4 overflow-x-auto text-xs shrink-0 no-scrollbar">
        {SYMBOLS.map((s) => {
          const idx = findIndexQuote(indices, s.label);
          const selected = activeSymbol === s.label;
          return (
            <button
              key={s.label}
              onClick={() => onSelectSymbol(s.label)}
              className={`flex items-center gap-2 shrink-0 py-1 px-1.5 rounded transition-colors ${
                selected ? 'bg-elevated font-semibold' : 'hover:bg-elevated/60'
              }`}
            >
              <span className="text-ink-primary font-medium">{s.short}</span>
              {idx ? (
                <span className="font-mono tabular-nums flex items-center gap-1.5">
                  <span className="text-ink-primary">{idx.last.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  <span className={idx.variation >= 0 ? 'text-bull-text' : 'text-bear-text'}>
                    {idx.variation >= 0 ? '+' : ''}
                    {idx.variation.toFixed(2)} ({idx.percentChange >= 0 ? '+' : ''}
                    {idx.percentChange.toFixed(2)}%)
                  </span>
                </span>
              ) : (
                <span className="text-ink-muted font-mono">—</span>
              )}
            </button>
          );
        })}

        {vix && (
          <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums border-l border-hairline pl-4">
            <span className="font-sans text-ink-secondary font-medium">INDIA VIX</span>
            <span className="text-ink-primary">{vix.last.toFixed(2)}</span>
          </div>
        )}

        {showMacro &&
          (macro?.assets ?? []).slice(0, 3).map((m) => (
          <button
            key={m.ticker}
            onClick={onOpenMacro}
            className="flex items-center gap-1.5 shrink-0 text-xs hover:bg-elevated/60 px-1.5 py-0.5 rounded"
          >
            <span className="text-ink-secondary font-medium">{m.label}</span>
            <span className="font-mono tabular-nums text-ink-primary">{m.price.toFixed(2)}</span>
            <span
              className={`font-mono tabular-nums ${
                m.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'
              }`}
            >
              {m.percentChange >= 0 ? '+' : ''}
              {m.percentChange.toFixed(2)}%
            </span>
          </button>
        ))}
      </div>

      {/* Main Edge-to-Edge Split Terminal Content */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden bg-surface">
        {children}
      </main>
    </div>
  );
}
