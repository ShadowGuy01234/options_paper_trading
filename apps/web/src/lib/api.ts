import type {
  Account,
  BreakevenRequest,
  BreakevenResult,
  CandleSeriesResponse,
  CreateOrderInput,
  CreatePatternInput,
  IndexQuote,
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

const TOKEN_KEY = 'pt_jwt_token';

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? '';
}

export function setStoredToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers
    }
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    if (res.status === 401 && path !== '/api/auth/login') {
      clearStoredToken();
      window.dispatchEvent(new Event('pt:unauthorized'));
    }
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export interface AuthUser {
  id: string;
  username: string;
  email: string;
}

export const api = {
  login: (username: string, password: string) =>
    apiFetch<{ token: string; username: string; user?: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }),

  signup: (username: string, email: string, password: string) =>
    apiFetch<{ token: string; username: string; user: AuthUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ username, email, password })
    }),

  getMe: () => apiFetch<{ user: AuthUser }>('/api/auth/me'),

  getIndices: () =>
    apiFetch<{ payload?: IndexQuote[]; mode?: string; sourceTimestamp?: string }>('/api/market/indices'),

  getMacro: () =>
    apiFetch<{ payload?: MacroSnapshot }>('/api/market/macro'),

  getReplayStatus: () => apiFetch<ReplayStatus>('/api/market/replay/status'),

  controlReplay: (body: {
    mode?: TradingMode;
    action?: 'PLAY' | 'PAUSE' | 'RESTART' | 'STEP';
    speed?: 1 | 5 | 10;
  }) =>
    apiFetch<ReplayStatus>('/api/market/replay/control', {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  getCandles: (symbol: string, tf: Timeframe, limit = 250, mode?: TradingMode) =>
    apiFetch<CandleSeriesResponse>(
      `/api/analytics/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&limit=${limit}${mode ? `&mode=${mode}` : ''}`
    ),

  getOptionChain: (symbol: string, expiry?: string) =>
    apiFetch<OptionChainAnalytics>(
      `/api/analytics/option-chain/${encodeURIComponent(symbol)}${expiry ? `?expiry=${encodeURIComponent(expiry)}` : ''}`
    ),

  getOiShifts: (symbol: string) =>
    apiFetch<OiShiftSignal[]>(`/api/analytics/oi-shifts/${encodeURIComponent(symbol)}`),

  calcBreakeven: (req: BreakevenRequest) =>
    apiFetch<BreakevenResult>('/api/analytics/breakeven', {
      method: 'POST',
      body: JSON.stringify(req)
    }),

  calcWhatIf: (body: {
    spot: number;
    strike: number;
    expiry: string;
    volatility: number;
    optionType: 'CE' | 'PE';
    spotShift: number;
    hoursElapsed: number;
    ivShiftPct: number;
  }) =>
    apiFetch<{
      theoreticalPrice: number;
      delta: number;
      gamma: number;
      thetaPerDay: number;
      thetaPerHour: number;
      vega: number;
    }>('/api/analytics/what-if', {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  getPatterns: () => apiFetch<PatternConfig[]>('/api/analytics/patterns'),

  savePattern: (body: CreatePatternInput) =>
    apiFetch<PatternConfig>('/api/analytics/patterns', {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  deletePattern: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/analytics/patterns/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),

  getPatternHits: (symbol: string, tf: Timeframe) =>
    apiFetch<
      Array<{
        id: string;
        pattern_name: string;
        candle_ts: number;
        direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
        confidence: number;
        confluence_tags: string[];
        ai_summary: string | null;
      }>
    >(`/api/analytics/pattern-hits?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}`),

  getAccount: (mode: TradingMode) => apiFetch<Account>(`/api/trading/account?mode=${mode}`),

  resetAccount: (mode: TradingMode) =>
    apiFetch<Account>('/api/trading/account/reset', {
      method: 'POST',
      body: JSON.stringify({ mode })
    }),

  getOrders: (mode: TradingMode) => apiFetch<Order[]>(`/api/trading/orders?mode=${mode}`),

  placeOrder: (order: CreateOrderInput) =>
    apiFetch<{ order: Order; account: Account }>('/api/trading/orders', {
      method: 'POST',
      body: JSON.stringify(order)
    }),

  cancelOrder: (id: string) =>
    apiFetch<Order>(`/api/trading/orders/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getPositions: (mode: TradingMode) => apiFetch<Position[]>(`/api/trading/positions?mode=${mode}`),

  squareOffPosition: (key: string, mode: TradingMode) =>
    apiFetch<Account>(`/api/trading/positions/${encodeURIComponent(key)}/square-off?mode=${mode}`, {
      method: 'POST'
    }),

  flattenPositions: (mode: TradingMode) =>
    apiFetch<Account>('/api/trading/positions/flatten', {
      method: 'POST',
      body: JSON.stringify({ mode })
    }),

  getExecutions: (mode: TradingMode) =>
    apiFetch<
      Array<{
        id: string;
        instrument_key: string;
        side: 'BUY' | 'SELL';
        qty: number;
        fill_price: string;
        total_charges: string;
        executed_at: string;
      }>
    >(`/api/trading/executions?mode=${mode}`),

  getBriefing: (symbol: string, mode: TradingMode) =>
    apiFetch<{ text: string; providerUsed: string; usedFallback: boolean }>('/api/ai/briefing', {
      method: 'POST',
      body: JSON.stringify({ symbol, mode })
    }),

  chatAi: (symbol: string, mode: TradingMode, message: string) =>
    apiFetch<{ text: string; providerUsed: string; usedFallback: boolean }>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ symbol, mode, message })
    }),

  analyzeRange: (body: {
    symbol: string;
    timeframe: Timeframe;
    fromTs: number;
    toTs: number;
    question: string;
  }) =>
    apiFetch<{
      text: string;
      providerUsed: string;
      usedFallback: boolean;
      stats: Record<string, unknown>;
    }>('/api/ai/analyze-range', {
      method: 'POST',
      body: JSON.stringify(body)
    }),

  riskCheck: (mode: TradingMode, order: CreateOrderInput) =>
    apiFetch<{
      riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
      warnings: string[];
      breakeven: BreakevenResult | null;
      analysis: { text: string; providerUsed: string };
    }>('/api/ai/risk-check', {
      method: 'POST',
      body: JSON.stringify({ mode, order })
    }),

  getAiAlerts: () =>
    apiFetch<
      Array<{
        id: string;
        symbol: string;
        timeframe: string;
        patternName: string;
        direction: string;
        candleTs: number;
        summary: string;
        createdAt: string;
      }>
    >('/api/ai/alerts'),

  getAiJournal: (mode: TradingMode) =>
    apiFetch<
      Array<{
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
        created_at: string;
      }>
    >(`/api/ai/journal?mode=${mode}`)
};

export interface WsFrame {
  type: string;
  data?: unknown;
  pingTs?: number;
}

export function connectGatewayWs(
  token: string,
  onFrame: (frame: WsFrame) => void,
  onLatency: (rttMs: number) => void,
  onStatus: (connected: boolean) => void
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let pingTimer: number | null = null;
  let retryTimer: number | null = null;
  let retryDelayMs = 2500;

  const openSocket = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${window.location.host}/ws?token=${encodeURIComponent(token)}`);

    ws.onopen = () => {
      retryDelayMs = 2500;
      onStatus(true);
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = window.setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ pingTs: Date.now() }));
        }
      }, 5000);
    };

    ws.onmessage = (evt) => {
      try {
        const frame = JSON.parse(evt.data as string) as WsFrame;
        if (frame.type === 'pong' && frame.pingTs) {
          onLatency(Math.max(1, Date.now() - frame.pingTs));
          return;
        }
        onFrame(frame);
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      // onclose will handle reconnect
    };

    ws.onclose = () => {
      onStatus(false);
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (!closed) {
        const jitter = Math.floor(Math.random() * 500);
        retryTimer = window.setTimeout(openSocket, retryDelayMs + jitter);
        retryDelayMs = Math.min(30_000, Math.round(retryDelayMs * 1.6));
      }
    };
  };

  openSocket();
  return () => {
    closed = true;
    if (pingTimer) clearInterval(pingTimer);
    if (retryTimer) clearTimeout(retryTimer);
    ws?.close();
  };
}
