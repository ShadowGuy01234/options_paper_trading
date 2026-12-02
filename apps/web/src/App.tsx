import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  Account,
  BreakevenResult,
  Candle,
  IndexQuote,
  IndicatorSnapshot,
  MacroSnapshot,
  OptionChainAnalytics,
  Order,
  PatternConfig,
  Position,
  ReplayStatus,
  Timeframe,
  TradingMode
} from '@paper-trade/shared';
import { api, clearStoredToken, connectGatewayWs, getStoredToken, setStoredToken } from './lib/api';
import { WorkspaceShell } from './components/layout/WorkspaceShell';
import { CandleWorkspace, type ChartPatternMarker } from './components/chart/CandleWorkspace';
import { OptionChain, type SelectedOptionLeg } from './components/options/OptionChain';
import { OrderTicket } from './components/trading/OrderTicket';
import { PortfolioDock } from './components/trading/PortfolioDock';
import { MacroDrawer } from './components/macro/MacroDrawer';
import { CustomPatternModal } from './components/patterns/CustomPatternModal';
import { CopilotDrawer, type AiAlertItem } from './components/ai/CopilotDrawer';
import { Button } from './components/ui/Primitives';

export default function App() {
  const [token, setToken] = useState(getStoredToken());
  const [username, setUsername] = useState('trader');
  const [password, setPassword] = useState('');
  const [loginErr, setLoginErr] = useState<string | null>(null);

  const [activeSymbol, setActiveSymbol] = useState('NIFTY 50');
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
  const [indices, setIndices] = useState<IndexQuote[]>([]);
  const [macro, setMacro] = useState<MacroSnapshot | undefined>();
  const [replayStatus, setReplayStatus] = useState<ReplayStatus | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [indicators, setIndicators] = useState<IndicatorSnapshot[]>([]);
  const [patternMarkers, setPatternMarkers] = useState<ChartPatternMarker[]>([]);
  const [chain, setChain] = useState<OptionChainAnalytics | null>(null);
  const [selectedLeg, setSelectedLeg] = useState<SelectedOptionLeg | null>(null);
  const [activeBreakeven, setActiveBreakeven] = useState<BreakevenResult | null>(null);

  const [account, setAccount] = useState<Account | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [executions, setExecutions] = useState<Awaited<ReturnType<typeof api.getExecutions>>>([]);
  const [journal, setJournal] = useState<Awaited<ReturnType<typeof api.getAiJournal>>>([]);
  const [patterns, setPatterns] = useState<PatternConfig[]>([]);
  const [alerts, setAlerts] = useState<AiAlertItem[]>([]);
  const [unreadAlerts, setUnreadAlerts] = useState(0);

  const [wsConnected, setWsConnected] = useState(false);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [macroOpen, setMacroOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [patternModalOpen, setPatternModalOpen] = useState(false);
  const [briefingText, setBriefingText] = useState('');
  const [rangeResult, setRangeResult] = useState<{ label: string; text: string } | null>(null);

  const chainSymbol = activeSymbol.includes('BANK')
    ? 'BANKNIFTY'
    : activeSymbol.includes('FIN')
      ? 'FINNIFTY'
      : 'NIFTY';
  const mode: TradingMode = replayStatus?.mode ?? 'REPLAY';

  const loadTradingState = useCallback(async (m: TradingMode) => {
    const [acc, ords, pos, exs, jrn] = await Promise.all([
      api.getAccount(m),
      api.getOrders(m),
      api.getPositions(m),
      api.getExecutions(m),
      api.getAiJournal(m)
    ]);
    setAccount(acc);
    setOrders(ords);
    setPositions(pos);
    setExecutions(exs);
    setJournal(jrn);
  }, []);

  const bootstrap = useCallback(async () => {
    const [rStatus, idxRes, macroRes, chRes, pats, hits, alts] = await Promise.all([
      api.getReplayStatus().catch(() => null),
      api.getIndices().catch(() => ({ payload: [] })),
      api.getMacro().catch(() => ({ payload: undefined })),
      api.getOptionChain(chainSymbol).catch(() => null),
      api.getPatterns().catch(() => []),
      api.getPatternHits(activeSymbol, timeframe).catch(() => []),
      api.getAiAlerts().catch(() => [])
    ]);

    const resolvedMode: TradingMode = rStatus?.mode ?? 'REPLAY';
    const cRes = await api.getCandles(activeSymbol, timeframe, 250, resolvedMode).catch(() => null);

    if (rStatus) setReplayStatus(rStatus);
    if (idxRes?.payload) setIndices(idxRes.payload);
    if (macroRes?.payload) setMacro(macroRes.payload);
    if (cRes) {
      setCandles(cRes.candles);
      setIndicators(cRes.indicators);
    }
    if (chRes) setChain(chRes);
    setPatterns(pats);
    setPatternMarkers(
      hits.map((h) => ({ ts: h.candle_ts, name: h.pattern_name, direction: h.direction }))
    );
    setAlerts(alts);
    await loadTradingState(resolvedMode).catch(() => undefined);
  }, [activeSymbol, chainSymbol, timeframe, loadTradingState]);

  useEffect(() => {
    if (!token) return;
    void bootstrap();

    const disconnect = connectGatewayWs(
      token,
      (frame) => {
        if (frame.type === 'indices') {
          const env = frame.data as { payload?: IndexQuote[] };
          if (env.payload) setIndices(env.payload);
        } else if (frame.type === 'macro') {
          const env = frame.data as { payload?: MacroSnapshot };
          if (env.payload) setMacro(env.payload);
        } else if (frame.type === 'chain') {
          const ch = frame.data as OptionChainAnalytics;
          if (ch.symbol === chainSymbol) setChain(ch);
        } else if (frame.type === 'candles') {
          const upd = frame.data as {
            symbol: string;
            timeframe: Timeframe;
            candle: Candle;
            indicator?: IndicatorSnapshot;
          };
          if (upd.symbol === activeSymbol && upd.timeframe === timeframe && upd.candle) {
            setCandles((prev) => {
              const last = prev[prev.length - 1];
              if (!last || upd.candle.ts < last.ts) return prev;
              if (upd.candle.ts === last.ts) {
                return [...prev.slice(0, -1), upd.candle];
              }
              return [...prev.slice(-599), upd.candle];
            });
            if (upd.indicator) {
              setIndicators((prev) => {
                const last = prev[prev.length - 1];
                if (!last || upd.indicator!.ts < last.ts) return prev;
                if (upd.indicator!.ts === last.ts) {
                  return [...prev.slice(0, -1), upd.indicator!];
                }
                return [...prev.slice(-599), upd.indicator!];
              });
            }
          }
        } else if (frame.type === 'ai_alerts') {
          const al = frame.data as AiAlertItem;
          setAlerts((prev) => [al, ...prev].slice(0, 50));
          setUnreadAlerts((n) => n + 1);
          setPatternMarkers((prev) => [
            ...prev,
            {
              ts: al.candleTs,
              name: al.patternName,
              direction: al.direction as ChartPatternMarker['direction']
            }
          ]);
        } else if (frame.type === 'orders') {
          void loadTradingState(mode);
        }
      },
      setRttMs,
      setWsConnected
    );

    return disconnect;
  }, [token, activeSymbol, chainSymbol, timeframe, mode, bootstrap, loadTradingState]);

  // Ctrl+K shortcut for AI Co-Pilot drawer
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCopilotOpen((o) => {
          if (!o) setUnreadAlerts(0);
          return !o;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const spot = useMemo(() => {
    const idx = indices.find((i) => i.symbol.toUpperCase() === activeSymbol.toUpperCase());
    return idx?.last ?? chain?.spotPrice ?? candles[candles.length - 1]?.close ?? 25900;
  }, [indices, activeSymbol, chain, candles]);

  const unrealizedPnl = useMemo(() => {
    return positions.reduce((sum, p) => {
      const row = chain?.rows.find((r) => r.strike === p.strike);
      const leg = p.optionType === 'CE' ? row?.ce : row?.pe;
      const ltp = leg?.lastPrice ?? p.avgPrice;
      return sum + (ltp - p.avgPrice) * p.netQty;
    }, 0);
  }, [positions, chain]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr(null);
    try {
      const res = await api.login(username, password);
      setStoredToken(res.token);
      setToken(res.token);
    } catch (err) {
      setLoginErr((err as Error).message);
    }
  };

  if (!token) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm bg-surface border border-hairline rounded-lg p-6 space-y-4"
        >
          <div>
            <h1 className="text-lg font-semibold text-ink-primary">Paper Trade Terminal</h1>
            <p className="text-xs text-ink-secondary mt-1">
              Sign in with your configured gateway credentials.
            </p>
          </div>
          <div className="space-y-3">
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Username"
              className="w-full h-10 px-3 rounded bg-canvas border border-hairline text-sm text-ink-primary"
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className="w-full h-10 px-3 rounded bg-canvas border border-hairline text-sm text-ink-primary"
            />
          </div>
          {loginErr && <p className="text-xs text-bear-text">{loginErr}</p>}
          <Button type="submit" variant="primary" className="w-full">
            Enter Trading Desk
          </Button>
        </form>
      </div>
    );
  }

  return (
    <WorkspaceShell
      activeSymbol={activeSymbol}
      onSelectSymbol={setActiveSymbol}
      indices={indices}
      macro={macro}
      replayStatus={replayStatus}
      onReplayControl={async (body) => {
        const next = await api.controlReplay(body);
        setReplayStatus(next);
        const cRes = await api.getCandles(activeSymbol, timeframe, 250, next.mode).catch(() => null);
        if (cRes) {
          setCandles(cRes.candles);
          setIndicators(cRes.indicators);
        }
        await loadTradingState(next.mode);
      }}
      wsConnected={wsConnected}
      rttMs={rttMs}
      account={account}
      unrealizedPnl={unrealizedPnl}
      unreadAlerts={unreadAlerts}
      onOpenMacro={() => setMacroOpen(true)}
      onOpenCopilot={() => {
        setUnreadAlerts(0);
        setCopilotOpen(true);
      }}
      onLogout={() => {
        clearStoredToken();
        setToken('');
      }}
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left 65% (8 cols): Chart + Tabbed Portfolio/Ledger Dock */}
        <div className="lg:col-span-8 flex flex-col gap-4 min-w-0">
          <CandleWorkspace
            symbol={activeSymbol}
            timeframe={timeframe}
            onSelectTimeframe={setTimeframe}
            candles={candles}
            indicators={indicators}
            patternMarkers={patternMarkers}
            activeBreakeven={activeBreakeven}
            onOpenPatternStudio={() => setPatternModalOpen(true)}
            onAskRange={async (fromTs, toTs, question) => {
              const res = await api.analyzeRange({
                symbol: activeSymbol,
                timeframe,
                fromTs,
                toTs,
                question
              });
              setRangeResult({
                label: `${activeSymbol} ${timeframe} · ${new Date(fromTs * 1000).toISOString().slice(11, 16)} → ${new Date(toTs * 1000).toISOString().slice(11, 16)}`,
                text: res.text
              });
              setCopilotOpen(true);
            }}
          />

          <PortfolioDock
            positions={positions}
            orders={orders}
            executions={executions}
            journal={journal}
            chain={chain}
            onSquareOff={async (key) => {
              await api.squareOffPosition(key, mode);
              await loadTradingState(mode);
            }}
            onFlattenAll={async () => {
              await api.flattenPositions(mode);
              await loadTradingState(mode);
            }}
            onCancelOrder={async (id) => {
              await api.cancelOrder(id);
              await loadTradingState(mode);
            }}
          />
        </div>

        {/* Right 35% (4 cols): Option Chain + Order Ticket & Breakeven */}
        <div className="lg:col-span-4 flex flex-col gap-4 min-w-0">
          <OptionChain chain={chain} onSelectLeg={setSelectedLeg} />
          <OrderTicket
            mode={mode}
            spot={spot}
            selectedLeg={selectedLeg}
            positions={positions}
            onBreakevenComputed={setActiveBreakeven}
            onPlaceOrder={async (ord) => {
              await api.placeOrder(ord);
              await loadTradingState(mode);
            }}
          />
        </div>
      </div>

      <MacroDrawer open={macroOpen} onClose={() => setMacroOpen(false)} macro={macro} />

      <CustomPatternModal
        open={patternModalOpen}
        onClose={() => setPatternModalOpen(false)}
        patterns={patterns}
        onSave={async (input) => {
          await api.savePattern(input);
          setPatterns(await api.getPatterns());
        }}
        onDelete={async (id) => {
          await api.deletePattern(id);
          setPatterns(await api.getPatterns());
        }}
      />

      <CopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        symbol={activeSymbol}
        briefingText={briefingText}
        onRefreshBriefing={async () => {
          const res = await api.getBriefing(activeSymbol, mode);
          setBriefingText(res.text);
        }}
        alerts={alerts}
        rangeResult={rangeResult}
        onSendChat={async (msg) => {
          const res = await api.chatAi(activeSymbol, mode, msg);
          return res.text;
        }}
      />
    </WorkspaceShell>
  );
}
