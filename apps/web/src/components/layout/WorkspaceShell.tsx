import type { Account, IndexQuote, MacroSnapshot, ReplayStatus, TradingMode } from '@paper-trade/shared';
import { Globe2, LogOut, Pause, Play, RotateCcw, Sparkles } from 'lucide-react';
import { Badge, Button, formatInr } from '../ui/Primitives';

const SYMBOLS = [
  { label: 'NIFTY 50', chain: 'NIFTY' },
  { label: 'NIFTY BANK', chain: 'BANKNIFTY' },
  { label: 'NIFTY FIN SERVICE', chain: 'FINNIFTY' }
] as const;

export function WorkspaceShell({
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
  onOpenMacro,
  onOpenCopilot,
  onLogout,
  children
}: {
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
  onOpenMacro: () => void;
  onOpenCopilot: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const activeIdx = indices.find((i) => i.symbol.toUpperCase() === activeSymbol.toUpperCase());
  const vix = indices.find((i) => i.symbol.toUpperCase() === 'INDIA VIX');
  const gift = macro?.giftNifty;
  const mode: TradingMode = replayStatus?.mode ?? 'REPLAY';
  const totalPnl = (account?.realizedPnl ?? 0) + unrealizedPnl;

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink-primary">
      <header className="h-12 px-4 bg-surface border-b border-hairline flex items-center justify-between gap-4 shrink-0">
        {/* Left: Symbol selector + key domestic/global reference */}
        <div className="flex items-center gap-4 min-w-0">
          <div className="flex items-center gap-1 bg-canvas p-0.5 rounded-md border border-hairline">
            {SYMBOLS.map((s) => {
              const selected = s.label === activeSymbol;
              return (
                <button
                  key={s.label}
                  onClick={() => onSelectSymbol(s.label)}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-elevated text-ink-primary border border-hairline'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {s.chain}
                </button>
              );
            })}
          </div>

          {activeIdx && (
            <div className="flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-sm font-semibold">{activeIdx.last.toFixed(2)}</span>
              <span
                className={`text-xs ${
                  activeIdx.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'
                }`}
              >
                {activeIdx.variation >= 0 ? '+' : ''}
                {activeIdx.variation.toFixed(2)} ({activeIdx.percentChange >= 0 ? '+' : ''}
                {activeIdx.percentChange.toFixed(2)}%)
              </span>
            </div>
          )}

          <div className="hidden xl:flex items-center gap-3 pl-3 border-l border-hairline text-xs font-mono tabular-nums text-ink-secondary">
            {gift && (
              <span>
                GIFT{' '}
                <strong className="text-ink-primary font-medium">{gift.price.toFixed(1)}</strong>{' '}
                <span className={gift.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'}>
                  {gift.percentChange >= 0 ? '+' : ''}
                  {gift.percentChange.toFixed(2)}%
                </span>
              </span>
            )}
            {vix && (
              <span>
                VIX <strong className="text-ink-primary font-medium">{vix.last.toFixed(2)}</strong>
              </span>
            )}
          </div>
        </div>

        {/* Center: Mode + Replay Controls + WS Latency */}
        <div className="hidden md:flex items-center gap-2">
          <div className="flex items-center rounded-md bg-canvas border border-hairline p-0.5 text-xs">
            <button
              onClick={() => onReplayControl({ mode: 'LIVE' })}
              className={`px-2.5 py-1 rounded font-medium ${
                mode === 'LIVE' ? 'bg-bull text-white' : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Live
            </button>
            <button
              onClick={() => onReplayControl({ mode: 'REPLAY' })}
              className={`px-2.5 py-1 rounded font-medium ${
                mode === 'REPLAY'
                  ? 'bg-cobalt text-white'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Replay
            </button>
          </div>

          {mode === 'REPLAY' && replayStatus && (
            <div className="flex items-center gap-1 bg-canvas border border-hairline rounded-md px-1.5 py-0.5">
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
                      ? 'bg-elevated text-ink-primary'
                      : 'text-ink-muted hover:text-ink-secondary'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
          )}

          <Badge tone={wsConnected ? 'bull' : 'bear'} className="font-mono">
            <span
              className={`w-1.5 h-1.5 rounded-full ${wsConnected ? 'bg-bull-text' : 'bg-bear-text'}`}
            />
            {wsConnected ? `${rttMs ?? 2} ms` : 'Offline'}
          </Badge>
        </div>

        {/* Right: Account Summary + Drawers */}
        <div className="flex items-center gap-3">
          {account && (
            <div className="hidden sm:flex items-center gap-4 text-xs font-mono tabular-nums pr-2 border-r border-hairline">
              <div>
                <span className="text-ink-muted mr-1.5 font-sans">Avail</span>
                <span className="text-ink-primary font-medium">
                  {formatInr(account.availableMargin)}
                </span>
              </div>
              <div>
                <span className="text-ink-muted mr-1.5 font-sans">P&amp;L</span>
                <span className={totalPnl >= 0 ? 'text-bull-text' : 'text-bear-text'}>
                  {totalPnl >= 0 ? '+' : ''}
                  {formatInr(totalPnl)}
                </span>
              </div>
            </div>
          )}

          <Button size="sm" variant="secondary" onClick={onOpenMacro}>
            <Globe2 className="w-3.5 h-3.5" />
            Macro
          </Button>

          <Button size="sm" variant="primary" onClick={onOpenCopilot}>
            <Sparkles className="w-3.5 h-3.5" />
            Co-Pilot
            {unreadAlerts > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-white/20 text-[10px] font-mono">
                {unreadAlerts}
              </span>
            )}
          </Button>

          <button
            onClick={onLogout}
            className="p-1.5 rounded text-ink-muted hover:text-ink-primary hover:bg-elevated"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      <main className="flex-1 p-4 min-h-0">{children}</main>
    </div>
  );
}
