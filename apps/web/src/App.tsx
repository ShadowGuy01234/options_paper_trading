import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Account,
  BreakevenResult,
  Candle,
  IndexQuote,
  IndicatorSnapshot,
  MacroSnapshot,
  OiShiftSignal,
  OptionChainAnalytics,
  Order,
  PatternConfig,
  Position,
  ReplayStatus,
  Timeframe,
  TradingMode
} from '@paper-trade/shared';
import {
  api,
  clearStoredToken,
  connectGatewayWs,
  getStoredToken,
  setStoredToken,
  type AuthUser
} from './lib/api';
import { WorkspaceShell } from './components/layout/WorkspaceShell';
import {
  RightTerminalDock,
  type AiSubTab,
  type RightDockTab
} from './components/layout/RightTerminalDock';
import {
  CandleWorkspace,
  type ChartPatternMarker,
  type ChartTheme
} from './components/chart/CandleWorkspace';
import type { SelectedOptionLeg } from './components/options/OptionChain';
const MacroDrawer = lazy(() =>
  import('./components/macro/MacroDrawer').then((m) => ({ default: m.MacroDrawer }))
);
const CustomPatternModal = lazy(() =>
  import('./components/patterns/CustomPatternModal').then((m) => ({
    default: m.CustomPatternModal
  }))
);
import type { AiAlertItem } from './components/ai/CopilotDrawer';
import {
  loadWorkspacePrefs,
  saveWorkspacePrefs,
  WorkspaceWizardModal,
  type ChartRangeDefault,
  type WorkspacePrefs
} from './components/onboarding/WorkspaceWizardModal';
import { Button } from './components/ui/Primitives';

const THEME_STORAGE_KEY = 'pt_theme';

function rangeToTimeframe(range: ChartRangeDefault): Timeframe {
  if (range === '1d') return '5m';
  if (range === '5d') return '15m';
  return '1D';
}

function matchesIndexSymbol(quoteSymbol: string, targetSymbol: string): boolean {
  const q = quoteSymbol.toUpperCase();
  const t = targetSymbol.toUpperCase();
  if (q === t) return true;
  if (
    (t === 'NIFTY FIN SERVICE' || t === 'FINNIFTY') &&
    (q === 'NIFTY FINANCIAL SERVICES' || q === 'NIFTY FIN SERVICE')
  ) {
    return true;
  }
  return false;
}

function prefsToEnabledTabs(p: WorkspacePrefs): RightDockTab[] {
  const tabs: RightDockTab[] = [];
  if (p.showPositionsOrders) tabs.push('POSITIONS');
  if (p.showOptionChain) tabs.push('CHAIN');
  if (p.showPositionsOrders) tabs.push('ORDERS');
  if (p.preset === 'pro') {
    tabs.push('WATCHLIST', 'DEPTH', 'HOLDINGS', 'BALANCE');
  }
  if (p.showAiCopilot) tabs.push('AI');
  return tabs;
}

export default function App() {
  const [token, setToken] = useState(getStoredToken());
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authMode, setAuthMode] = useState<'LOGIN' | 'SIGNUP'>('LOGIN');
  const [username, setUsername] = useState('trader');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [theme, setTheme] = useState<ChartTheme>(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0B0D10' : '#FFFFFF');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const [initialPrefState] = useState(() => loadWorkspacePrefs());
  const [workspacePrefs, setWorkspacePrefs] = useState<WorkspacePrefs>(initialPrefState.prefs);
  const [wizardOpen, setWizardOpen] = useState(!initialPrefState.isConfigured);

  const [activeSymbol, setActiveSymbol] = useState<string>(initialPrefState.prefs.defaultSymbol);
  const [timeframe, setTimeframe] = useState<Timeframe>(() =>
    rangeToTimeframe(initialPrefState.prefs.defaultRange)
  );
  const [selectedExpiry, setSelectedExpiry] = useState<string | undefined>(undefined);

  const [indices, setIndices] = useState<IndexQuote[]>([]);
  const [macro, setMacro] = useState<MacroSnapshot | undefined>();
  const [replayStatus, setReplayStatus] = useState<ReplayStatus | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [indicators, setIndicators] = useState<IndicatorSnapshot[]>([]);
  const [patternMarkers, setPatternMarkers] = useState<ChartPatternMarker[]>([]);
  const [oiShifts, setOiShifts] = useState<OiShiftSignal[]>([]);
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

  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightDockTab>('CHAIN');
  const [aiSubTab, setAiSubTab] = useState<AiSubTab>('BRIEFING');
  const [macroOpen, setMacroOpen] = useState(false);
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

  // Initial session load (runs once on sign-in, not on every symbol/timeframe switch)
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void (async () => {
      const [rStatus, idxRes, macroRes, pats, alts] = await Promise.all([
        api.getReplayStatus().catch(() => null),
        api.getIndices().catch(() => ({ payload: [] })),
        api.getMacro().catch(() => ({ payload: undefined })),
        api.getPatterns().catch(() => []),
        api.getAiAlerts().catch(() => [])
      ]);
      if (cancelled) return;
      const resolvedMode: TradingMode = rStatus?.mode ?? 'REPLAY';
      if (rStatus) setReplayStatus(rStatus);
      else setReplayStatus({ mode: 'REPLAY', isPlaying: false, speed: 1, sessionDate: null, currentSeq: 0, totalSeq: 0, currentTimestamp: null });
      if (idxRes?.payload) setIndices(idxRes.payload);
      if (macroRes?.payload) setMacro(macroRes.payload);
      setPatterns(pats);
      setAlerts(alts);
      await loadTradingState(resolvedMode).catch(() => undefined);
    })();
    return () => {
      cancelled = true;
    };
  }, [token, loadTradingState]);

  const replayLoaded = replayStatus !== null;

  // Chart candles + pattern hits loader (clears stale symbol/tf data immediately so charts never mix symbols)
  useEffect(() => {
    if (!token || !replayLoaded) return;
    let cancelled = false;
    setCandles([]);
    setIndicators([]);
    setPatternMarkers([]);
    void (async () => {
      const [cRes, hits] = await Promise.all([
        api.getCandles(activeSymbol, timeframe, 600, mode).catch(() => null),
        api.getPatternHits(activeSymbol, timeframe).catch(() => [])
      ]);
      if (cancelled) return;
      if (cRes) {
        setCandles(cRes.candles);
        setIndicators(cRes.indicators);
      }
      setPatternMarkers(
        hits
          .map((h) => ({ ts: Number(h.candle_ts), name: h.pattern_name, direction: h.direction }))
          .filter((m) => Number.isFinite(m.ts))
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [token, replayLoaded, activeSymbol, timeframe, mode]);

  // Option chain + OI shifts loader (runs on chainSymbol / expiry / mode changes, not timeframe switches)
  useEffect(() => {
    if (!token || !replayLoaded) return;
    let cancelled = false;
    void (async () => {
      const [chRes, shiftsRes] = await Promise.all([
        api.getOptionChain(chainSymbol, selectedExpiry).catch(() => null),
        api.getOiShifts(chainSymbol).catch(() => [] as OiShiftSignal[])
      ]);
      if (cancelled) return;
      if (chRes) setChain(chRes);
      const initialShifts = shiftsRes.length > 0 ? shiftsRes : (chRes?.recentOiShifts ?? []);
      setOiShifts(initialShifts);
    })();
    return () => {
      cancelled = true;
    };
  }, [token, replayLoaded, chainSymbol, selectedExpiry, mode]);

  const activeSymbolRef = useRef(activeSymbol);
  const chainSymbolRef = useRef(chainSymbol);
  const selectedExpiryRef = useRef(selectedExpiry);
  const timeframeRef = useRef(timeframe);
  const modeRef = useRef(mode);
  const loadTradingStateRef = useRef(loadTradingState);

  activeSymbolRef.current = activeSymbol;
  chainSymbolRef.current = chainSymbol;
  selectedExpiryRef.current = selectedExpiry;
  timeframeRef.current = timeframe;
  modeRef.current = mode;
  loadTradingStateRef.current = loadTradingState;

  useEffect(() => {
    const onUnauth = () => {
      setToken('');
      setCurrentUser(null);
    };
    window.addEventListener('pt:unauthorized', onUnauth);
    return () => window.removeEventListener('pt:unauthorized', onUnauth);
  }, []);

  useEffect(() => {
    if (!token) {
      setCurrentUser(null);
      return;
    }
    api
      .getMe()
      .then((res) => setCurrentUser(res.user))
      .catch(() => undefined);
  }, [token]);

  // REST polling fallback when WebSocket is disconnected so Replay & Live never freeze
  useEffect(() => {
    if (!token || wsConnected || !replayLoaded) return;
    let cancelled = false;
    const poll = async () => {
      const sym = activeSymbolRef.current;
      const tf = timeframeRef.current;
      const cSym = chainSymbolRef.current;
      const exp = selectedExpiryRef.current;
      const m = modeRef.current;
      const [rStatus, idxRes, cRes, chRes] = await Promise.all([
        api.getReplayStatus().catch(() => null),
        api.getIndices().catch(() => null),
        api.getCandles(sym, tf, 600, m).catch(() => null),
        api.getOptionChain(cSym, exp).catch(() => null)
      ]);
      if (cancelled) return;
      if (rStatus) setReplayStatus(rStatus);
      if (idxRes?.payload) setIndices(idxRes.payload);
      if (cRes && sym === activeSymbolRef.current && tf === timeframeRef.current) {
        setCandles(cRes.candles);
        setIndicators(cRes.indicators);
      }
      if (chRes && cSym === chainSymbolRef.current) {
        setChain(chRes);
        if (chRes.recentOiShifts && chRes.recentOiShifts.length > 0) {
          setOiShifts(chRes.recentOiShifts);
        }
      }
    };
    const id = window.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [token, wsConnected, replayLoaded]);

  useEffect(() => {
    if (!token) return;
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
          if (
            ch.symbol === chainSymbolRef.current &&
            (!selectedExpiryRef.current || ch.expiry === selectedExpiryRef.current)
          ) {
            setChain(ch);
            if (ch.recentOiShifts && ch.recentOiShifts.length > 0) {
              setOiShifts(ch.recentOiShifts);
            }
          }
        } else if (frame.type === 'oi_shifts') {
          const sig = frame.data as OiShiftSignal;
          if (sig.symbol === chainSymbolRef.current) {
            setOiShifts((prev) =>
              prev.some((x) => x.id === sig.id) ? prev : [...prev.slice(-39), sig]
            );
          }
        } else if (frame.type === 'candles') {
          const upd = frame.data as {
            symbol: string;
            timeframe: Timeframe;
            candle: Candle;
            indicator?: IndicatorSnapshot;
          };
          if (
            upd.symbol === activeSymbolRef.current &&
            upd.timeframe === timeframeRef.current &&
            upd.candle
          ) {
            setCandles((prev) => {
              const last = prev[prev.length - 1];
              if (!last || upd.candle.ts < last.ts) return prev;
              if (upd.candle.ts === last.ts) {
                return [...prev.slice(0, -1), upd.candle];
              }
              return [...prev.slice(-1499), upd.candle];
            });
            if (upd.indicator) {
              setIndicators((prev) => {
                const last = prev[prev.length - 1];
                if (!last || upd.indicator!.ts < last.ts) return prev;
                if (upd.indicator!.ts === last.ts) {
                  return [...prev.slice(0, -1), upd.indicator!];
                }
                return [...prev.slice(-1499), upd.indicator!];
              });
            }
          }
        } else if (frame.type === 'ai_alerts') {
          const al = frame.data as AiAlertItem;
          setAlerts((prev) => [al, ...prev].slice(0, 50));
          setUnreadAlerts((n) => n + 1);
          if (al.timeframe !== 'OI') {
            setPatternMarkers((prev) => [
              ...prev,
              {
                ts: al.candleTs,
                name: al.patternName,
                direction: al.direction as ChartPatternMarker['direction']
              }
            ]);
          }
        } else if (frame.type === 'orders') {
          void loadTradingStateRef.current(modeRef.current);
        }
      },
      setRttMs,
      setWsConnected
    );

    return disconnect;
  }, [token]);

  // Ctrl+K shortcut toggles AI Co-Pilot tab in the right dock
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setUnreadAlerts(0);
        setRightTab('AI');
        setRightPanelOpen((o) => (rightTab === 'AI' ? !o : true));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rightTab]);

  const activeIdx = useMemo(
    () => indices.find((i) => matchesIndexSymbol(i.symbol, activeSymbol)),
    [indices, activeSymbol]
  );

  const spot = useMemo(() => {
    return activeIdx?.last ?? chain?.spotPrice ?? candles[candles.length - 1]?.close ?? 25670;
  }, [activeIdx, chain, candles]);

  const unrealizedPnl = useMemo(() => {
    return positions.reduce((sum, p) => {
      const row = chain?.rows.find((r) => r.strike === p.strike);
      const leg = p.optionType === 'CE' ? row?.ce : row?.pe;
      const ltp = leg?.lastPrice ?? p.avgPrice;
      return sum + (ltp - p.avgPrice) * p.netQty;
    }, 0);
  }, [positions, chain]);

  const handleSelectSymbol = (nextSymbol: string) => {
    if (nextSymbol === activeSymbol) return;
    setActiveSymbol(nextSymbol);
    setSelectedExpiry(undefined);
    setSelectedLeg(null);
    setActiveBreakeven(null);
    setChain(null);
    setOiShifts([]);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr(null);
    setAuthSubmitting(true);
    try {
      if (authMode === 'SIGNUP') {
        if (password !== confirmPassword) {
          setLoginErr('Passwords do not match');
          return;
        }
        const res = await api.signup(username.trim(), email.trim(), password);
        setStoredToken(res.token);
        setCurrentUser(res.user);
        setToken(res.token);
      } else {
        const res = await api.login(username.trim(), password);
        setStoredToken(res.token);
        if (res.user) setCurrentUser(res.user);
        setToken(res.token);
      }
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setLoginErr((err as Error).message);
    } finally {
      setAuthSubmitting(false);
    }
  };

  if (!token) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
        <form
          onSubmit={handleAuthSubmit}
          className="w-full max-w-sm bg-surface border border-hairline rounded-lg p-6 space-y-4 shadow-sm"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#00D09C] to-[#2563EB] flex items-center justify-center">
              <div className="w-3.5 h-3.5 rounded-full border-2 border-white/90" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-ink-primary">StrikeLab</h1>
              <p className="text-xs text-ink-secondary">Options &amp; Paper Trading Desk</p>
            </div>
          </div>

          <div className="grid grid-cols-2 rounded-md bg-elevated p-0.5 border border-hairline text-xs font-medium">
            <button
              type="button"
              onClick={() => {
                setAuthMode('LOGIN');
                setLoginErr(null);
              }}
              className={`py-1.5 rounded transition-colors ${
                authMode === 'LOGIN'
                  ? 'bg-surface text-ink-primary shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('SIGNUP');
                setLoginErr(null);
                if (username === 'trader') setUsername('');
              }}
              className={`py-1.5 rounded transition-colors ${
                authMode === 'SIGNUP'
                  ? 'bg-surface text-ink-primary shadow-sm'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Create Account
            </button>
          </div>

          <div className="space-y-3 pt-1">
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={authMode === 'LOGIN' ? 'Username or Email' : 'Username (letters, numbers, _)'}
              required
              autoComplete="username"
              className="w-full h-10 px-3 rounded-md bg-canvas border border-hairline text-sm text-ink-primary"
            />
            {authMode === 'SIGNUP' && (
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email ID"
                required
                autoComplete="email"
                className="w-full h-10 px-3 rounded-md bg-canvas border border-hairline text-sm text-ink-primary"
              />
            )}
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={authMode === 'SIGNUP' ? 'Password (min 8 characters)' : 'Password'}
              required
              minLength={authMode === 'SIGNUP' ? 8 : 1}
              autoComplete={authMode === 'SIGNUP' ? 'new-password' : 'current-password'}
              className="w-full h-10 px-3 rounded-md bg-canvas border border-hairline text-sm text-ink-primary"
            />
            {authMode === 'SIGNUP' && (
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm Password"
                required
                minLength={8}
                autoComplete="new-password"
                className="w-full h-10 px-3 rounded-md bg-canvas border border-hairline text-sm text-ink-primary"
              />
            )}
          </div>
          {loginErr && <p className="text-xs text-bear-text">{loginErr}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={authSubmitting}>
            {authSubmitting
              ? authMode === 'SIGNUP'
                ? 'Creating Desk...'
                : 'Signing In...'
              : authMode === 'SIGNUP'
                ? 'Create ₹10,00,000 Paper Desk'
                : 'Enter StrikeLab'}
          </Button>
        </form>
      </div>
    );
  }

  return (
    <WorkspaceShell
      username={currentUser?.username}
      activeSymbol={activeSymbol}
      onSelectSymbol={handleSelectSymbol}
      indices={indices}
      macro={macro}
      replayStatus={replayStatus}
      onReplayControl={async (body) => {
        const next = await api.controlReplay(body);
        setReplayStatus(next);
        if (body.action === 'RESTART') {
          setOiShifts([]);
          setCandles([]);
          setIndicators([]);
        }
        const [cRes, idxRes, chRes] = await Promise.all([
          api.getCandles(activeSymbol, timeframe, 600, next.mode).catch(() => null),
          api.getIndices().catch(() => null),
          api.getOptionChain(chainSymbol, selectedExpiry).catch(() => null)
        ]);
        if (cRes) {
          setCandles(cRes.candles);
          setIndicators(cRes.indicators);
        }
        if (idxRes?.payload) setIndices(idxRes.payload);
        if (chRes) setChain(chRes);
        await loadTradingState(next.mode);
      }}
      wsConnected={wsConnected}
      rttMs={rttMs}
      account={account}
      unrealizedPnl={unrealizedPnl}
      unreadAlerts={unreadAlerts}
      theme={theme}
      onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      onOpenMacro={() => setMacroOpen(true)}
      onOpenAlerts={() => {
        setUnreadAlerts(0);
        setRightTab('AI');
        setAiSubTab('ALERTS');
        setRightPanelOpen(true);
      }}
      onOpenWizard={() => setWizardOpen(true)}
      showMacro={workspacePrefs.showMacro}
      showAlerts={workspacePrefs.showAiCopilot}
      onLogout={() => {
        clearStoredToken();
        setToken('');
        setCurrentUser(null);
        setAccount(null);
        setOrders([]);
        setPositions([]);
        setExecutions([]);
        setJournal([]);
        setSelectedLeg(null);
        setActiveBreakeven(null);
      }}
    >
      {/* Left/Center: Edge-to-edge TradingView Chart with Left Tool Rail & Position Hold */}
      <CandleWorkspace
        symbol={activeSymbol}
        onSelectSymbol={handleSelectSymbol}
        activeQuote={activeIdx}
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        candles={candles}
        indicators={indicators}
        patternMarkers={patternMarkers}
        oiShifts={oiShifts}
        chain={chain}
        activeBreakeven={activeBreakeven}
        theme={theme}
        showChartExtras={workspacePrefs.showChartExtras}
        defaultQuickSession={workspacePrefs.defaultRange}
        rightPanelOpen={rightPanelOpen}
        onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
        onInspectChain={() => {
          setRightTab('CHAIN');
          setRightPanelOpen(true);
        }}
        onOpenPatternStudio={() => setPatternModalOpen(true)}
        onAskRange={async (fromTs, toTs, question) => {
          const res = await api.analyzeRange({
            symbol: activeSymbol,
            timeframe,
            fromTs,
            toTs,
            question
          });
          const fmtRangeTs = (tsSec: number) =>
            new Date(tsSec * 1000).toLocaleString('en-IN', {
              timeZone: 'Asia/Kolkata',
              day: '2-digit',
              month: 'short',
              ...(timeframe === '1D'
                ? { year: 'numeric' }
                : { hour: '2-digit', minute: '2-digit', hour12: false })
            });
          setRangeResult({
            label: `${activeSymbol} ${timeframe} · ${fmtRangeTs(fromTs)} → ${fmtRangeTs(toTs)}${timeframe === '1D' ? '' : ' IST'}`,
            text: res.text
          });
          setRightTab('AI');
          setAiSubTab('RANGE');
          setRightPanelOpen(true);
        }}
      />

      {/* Right Split Drawer + Far-Right Vertical Icon Navigation Rail */}
      <RightTerminalDock
        open={rightPanelOpen}
        onToggleOpen={() => setRightPanelOpen((v) => !v)}
        activeTab={rightTab}
        onSelectTab={(t) => {
          if (t === 'AI') setUnreadAlerts(0);
          setRightTab(t);
        }}
        mode={mode}
        spot={spot}
        activeSymbol={activeSymbol}
        chainSymbol={chainSymbol}
        onSelectSymbol={handleSelectSymbol}
        onSelectExpiry={async (exp) => {
          setSelectedExpiry(exp);
          const ch = await api.getOptionChain(chainSymbol, exp).catch(() => null);
          if (ch) setChain(ch);
        }}
        indices={indices}
        macro={macro}
        chain={chain}
        oiShifts={oiShifts}
        selectedLeg={selectedLeg}
        onSelectLeg={setSelectedLeg}
        onDismissLeg={() => setSelectedLeg(null)}
        onBreakevenComputed={setActiveBreakeven}
        onPlaceOrder={async (ord) => {
          await api.placeOrder(ord);
          await loadTradingState(mode);
        }}
        account={account}
        positions={positions}
        orders={orders}
        executions={executions}
        journal={journal}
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
        onResetAccount={async () => {
          const fresh = await api.resetAccount(mode);
          setAccount(fresh);
          await loadTradingState(mode);
        }}
        briefingText={briefingText}
        onRefreshBriefing={async () => {
          const res = await api.getBriefing(activeSymbol, mode);
          setBriefingText(res.text);
        }}
        alerts={alerts}
        unreadAlerts={unreadAlerts}
        rangeResult={rangeResult}
        onSendChat={async (msg) => {
          const res = await api.chatAi(activeSymbol, mode, msg);
          return res.text;
        }}
        aiSubTab={aiSubTab}
        onSelectAiSubTab={setAiSubTab}
        enabledTabs={prefsToEnabledTabs(workspacePrefs)}
      />

      <WorkspaceWizardModal
        open={wizardOpen}
        initialPrefs={workspacePrefs}
        onClose={() => {
          saveWorkspacePrefs(workspacePrefs);
          setWizardOpen(false);
        }}
        onApply={(nextPrefs) => {
          saveWorkspacePrefs(nextPrefs);
          setWorkspacePrefs(nextPrefs);
          setActiveSymbol(nextPrefs.defaultSymbol);
          setTimeframe(rangeToTimeframe(nextPrefs.defaultRange));
          const tabs = prefsToEnabledTabs(nextPrefs);
          if (tabs.length === 0) {
            setRightPanelOpen(false);
          } else {
            if (!tabs.includes(rightTab)) {
              setRightTab(tabs[0]!);
            }
            setRightPanelOpen(true);
          }
          setWizardOpen(false);
        }}
      />

      <Suspense fallback={null}>
        {macroOpen && <MacroDrawer open={macroOpen} onClose={() => setMacroOpen(false)} macro={macro} />}
        {patternModalOpen && (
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
        )}
      </Suspense>
    </WorkspaceShell>
  );
}
