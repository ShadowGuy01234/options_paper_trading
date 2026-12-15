import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  createChart,
  LineStyle,
  PriceScaleMode,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp
} from 'lightweight-charts';
import {
  SUPPORTED_TIMEFRAMES,
  type BreakevenResult,
  type Candle,
  type IndexQuote,
  type IndicatorSnapshot,
  type OiShiftSignal,
  type OptionChainAnalytics,
  type Timeframe
} from '@paper-trade/shared';
import {
  ArrowRightToLine,
  Camera,
  ChevronDown,
  Crosshair,
  Eye,
  EyeOff,
  Lock,
  Magnet,
  Maximize2,
  Minimize2,
  Minus,
  RotateCcw,
  Ruler,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TrendingUp,
  Unlock,
  X,
  Zap,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { Badge, Button } from '../ui/Primitives';

export interface ChartPatternMarker {
  ts: number;
  name: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export type ChartTheme = 'light' | 'dark';
type DrawingTool = 'CURSOR' | 'RANGE' | 'HLINE' | 'TREND' | 'MEASURE';
type QuickSession = '1y' | '3m' | '1m' | '5d' | '1d';

interface SavedViewport {
  from: number;
  to: number;
  pinned?: boolean;
}

interface TrendDrawing {
  id: string;
  ts1: number;
  p1: number;
  ts2: number;
  p2: number;
}

interface MeasureDrawing {
  ts1: number;
  p1: number;
  ts2: number;
  p2: number;
}

const VIEWPORT_STORAGE_KEY = 'pt_chart_viewports_v1';

const IST_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

const IST_CLOCK = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

const IST_DATE_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function readStoredViewports(): Record<string, SavedViewport> {
  try {
    const raw = localStorage.getItem(VIEWPORT_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, SavedViewport>) : {};
  } catch {
    return {};
  }
}

function writeStoredViewports(map: Record<string, SavedViewport>): void {
  try {
    localStorage.setItem(VIEWPORT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota failures
  }
}

function shortPatternLabel(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('pinbar') || lower.includes('hammer')) return 'Pin';
  if (lower.includes('shooting')) return 'Star';
  if (lower.includes('engulf')) return 'Eng';
  if (lower.includes('inside')) return 'In';
  if (lower.includes('morning')) return 'M-Star';
  if (lower.includes('evening')) return 'E-Star';
  if (lower.includes('doji')) return 'Doji';
  return name.slice(0, 6);
}

function formatPriceNum(v: number): string {
  return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatOiCompact(v: number): string {
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(0)}k`;
  return `${sign}${Math.round(abs)}`;
}

function oiShiftTag(sig: OiShiftSignal): string {
  switch (sig.kind) {
    case 'FLOOR_TO_CEILING':
      return `F→C ${sig.strike}`;
    case 'CEILING_TO_FLOOR':
      return `C→F ${sig.strike}`;
    case 'PUT_UNWINDING':
      return `PE↓ ${sig.strike}`;
    case 'CALL_SHORT_COVERING':
      return `CE↓ ${sig.strike}`;
    case 'HEAVY_CALL_BUILDUP':
      return `CE+ ${sig.strike}`;
    case 'HEAVY_PUT_BUILDUP':
      return `PE+ ${sig.strike}`;
  }
}

function oiShiftTitle(kind: OiShiftSignal['kind']): string {
  switch (kind) {
    case 'FLOOR_TO_CEILING':
      return 'Floor → Ceiling Flip';
    case 'CEILING_TO_FLOOR':
      return 'Ceiling → Floor Flip';
    case 'PUT_UNWINDING':
      return 'Put Support Unwinding';
    case 'CALL_SHORT_COVERING':
      return 'Call Resistance Covering';
    case 'HEAVY_CALL_BUILDUP':
      return 'Heavy Call Writing';
    case 'HEAVY_PUT_BUILDUP':
      return 'Heavy Put Writing';
  }
}

function snapTsToCandle(targetTs: number, bars: Candle[]): number | null {
  if (bars.length === 0) return null;
  if (targetTs < bars[0]!.ts) return null;
  let match = bars[0]!.ts;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    if (b.ts <= targetTs) {
      match = b.ts;
    } else {
      break;
    }
  }
  return match;
}

function isValidLogicalRange(r: { from: number; to: number } | null | undefined): r is { from: number; to: number } {
  return Boolean(r && Number.isFinite(r.from) && Number.isFinite(r.to) && r.to > r.from);
}

function sanitizeCandles(raw: Candle[]): Candle[] {
  const valid = raw.filter(
    (c) =>
      Number.isFinite(c.ts) &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close)
  );
  valid.sort((a, b) => a.ts - b.ts);
  const deduped: Candle[] = [];
  for (const c of valid) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.ts === c.ts) {
      deduped[deduped.length - 1] = c;
    } else {
      deduped.push(c);
    }
  }
  return deduped;
}

function sanitizeIndicators(raw: IndicatorSnapshot[]): IndicatorSnapshot[] {
  const valid = raw.filter((i) => Number.isFinite(i.ts));
  valid.sort((a, b) => a.ts - b.ts);
  const deduped: IndicatorSnapshot[] = [];
  for (const item of valid) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.ts === item.ts) {
      deduped[deduped.length - 1] = item;
    } else {
      deduped.push(item);
    }
  }
  return deduped;
}

function themeColors(theme: ChartTheme) {
  if (theme === 'dark') {
    return {
      bg: '#12151B',
      text: '#949BA6',
      grid: '#1A2029',
      border: '#1E242E',
      crosshair: '#64748B',
      labelBg: '#191E26',
      up: '#089981',
      down: '#F23645',
      volUp: 'rgba(8, 153, 129, 0.22)',
      volDown: 'rgba(242, 54, 69, 0.22)',
      hudBg: 'rgba(18, 21, 27, 0.78)'
    };
  }
  return {
    bg: '#FFFFFF',
    text: '#6B7280',
    grid: '#F1F5F9',
    border: '#E5E7EB',
    crosshair: '#94A3B8',
    labelBg: '#111827',
    up: '#00B386',
    down: '#EB5B3C',
    volUp: 'rgba(0, 179, 134, 0.18)',
    volDown: 'rgba(235, 91, 60, 0.18)',
    hudBg: 'rgba(255, 255, 255, 0.85)'
  };
}

export const CandleWorkspace = memo(function CandleWorkspace({
  symbol,
  onSelectSymbol,
  availableSymbols = ['NIFTY 50', 'NIFTY BANK', 'NIFTY FIN SERVICE'],
  activeQuote,
  timeframe,
  onSelectTimeframe,
  candles,
  indicators,
  patternMarkers,
  oiShifts = [],
  chain,
  activeBreakeven,
  theme = 'light',
  rightPanelOpen = true,
  onToggleRightPanel,
  onInspectChain,
  onOpenPatternStudio,
  onAskRange,
  showChartExtras = true,
  defaultQuickSession = '1y'
}: {
  symbol: string;
  onSelectSymbol?: (symbol: string) => void;
  availableSymbols?: string[];
  activeQuote?: IndexQuote;
  timeframe: Timeframe;
  onSelectTimeframe: (tf: Timeframe) => void;
  candles: Candle[];
  indicators: IndicatorSnapshot[];
  patternMarkers: ChartPatternMarker[];
  oiShifts?: OiShiftSignal[];
  chain?: OptionChainAnalytics | null;
  activeBreakeven: BreakevenResult | null;
  theme?: ChartTheme;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onInspectChain?: () => void;
  onOpenPatternStudio: () => void;
  onAskRange: (fromTs: number, toTs: number, question: string) => Promise<void>;
  showChartExtras?: boolean;
  defaultQuickSession?: QuickSession;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const vwapRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpperRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerRef = useRef<ISeriesApi<'Line'> | null>(null);
  const beLinesRef = useRef<IPriceLine[]>([]);
  const oiLinesRef = useRef<IPriceLine[]>([]);
  const userHLineRefs = useRef<IPriceLine[]>([]);

  const loadedSeriesKeyRef = useRef<string>('');
  const loadedCountRef = useRef<number>(0);
  const loadedFirstTsRef = useRef<number | null>(null);
  const loadedLastTsRef = useRef<number | null>(null);
  const suppressRangeSaveRef = useRef<boolean>(false);
  const isPointerHoldingRef = useRef<boolean>(false);
  const pendingQuickRangeRef = useRef<number | null>(null);
  const viewportStoreRef = useRef<Record<string, SavedViewport>>(readStoredViewports());

  const candlesRef = useRef<Candle[]>(candles);
  const indicatorsRef = useRef<IndicatorSnapshot[]>(indicators);
  const candleMapRef = useRef<Map<number, Candle>>(new Map());
  const indMapRef = useRef<Map<number, IndicatorSnapshot>>(new Map());
  const persistTimerRef = useRef<number | null>(null);
  candlesRef.current = candles;
  indicatorsRef.current = indicators;

  useEffect(() => {
    const cm = new Map<number, Candle>();
    for (const c of candles) cm.set(c.ts, c);
    candleMapRef.current = cm;
  }, [candles]);

  useEffect(() => {
    const im = new Map<number, IndicatorSnapshot>();
    for (const i of indicators) im.set(i.ts, i);
    indMapRef.current = im;
  }, [indicators]);

  const [symbolMenuOpen, setSymbolMenuOpen] = useState(false);
  const [indMenuOpen, setIndMenuOpen] = useState(false);
  const [showEma, setShowEma] = useState(true);
  const [showVwap, setShowVwap] = useState(false);
  const [showBb, setShowBb] = useState(false);
  const [showVol, setShowVol] = useState(true);
  const [showOiShifts, setShowOiShifts] = useState(showChartExtras);
  const [showOiWalls, setShowOiWalls] = useState(false);
  const [dismissedShiftId, setDismissedShiftId] = useState<string | null>(null);
  const [showOverlays, setShowOverlays] = useState(true);

  const [activeTool, setActiveTool] = useState<DrawingTool>('CURSOR');
  const [magnetOn, setMagnetOn] = useState(true);
  const [holdPosition, setHoldPosition] = useState(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const [scaleMode, setScaleMode] = useState<PriceScaleMode>(PriceScaleMode.Normal);
  const [autoScale, setAutoScale] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [quickSession, setQuickSession] = useState<QuickSession | null>(defaultQuickSession);

  useEffect(() => {
    setShowOiShifts(showChartExtras);
    if (!showChartExtras) {
      setActiveTool('CURSOR');
    }
  }, [showChartExtras]);

  const [rangeStart, setRangeStart] = useState<number | null>(null);
  const [rangeEnd, setRangeEnd] = useState<number | null>(null);
  const [rangeQuestion, setRangeQuestion] = useState(
    'Explain price action, structure, and key risks in this range'
  );
  const [asking, setAsking] = useState(false);

  const [hLines, setHLines] = useState<number[]>([]);
  const [trends, setTrends] = useState<TrendDrawing[]>([]);
  const [pendingTrend, setPendingTrend] = useState<{ ts: number; p: number } | null>(null);
  const [measure, setMeasure] = useState<MeasureDrawing | null>(null);
  const [pendingMeasure, setPendingMeasure] = useState<{ ts: number; p: number } | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ ts: number; p: number } | null>(null);
  const [, setOverlayTick] = useState(0);

  const [clockText, setClockText] = useState(() => `${IST_CLOCK.format(new Date())} UTC+5:30`);
  const [hoverBar, setHoverBar] = useState<{
    candle: Candle;
    ind?: IndicatorSnapshot;
  } | null>(null);

  const activeToolRef = useRef(activeTool);
  const magnetOnRef = useRef(magnetOn);
  const holdPositionRef = useRef(holdPosition);
  const scrolledAwayRef = useRef(scrolledAway);
  const rangeStartRef = useRef(rangeStart);
  const pendingTrendRef = useRef(pendingTrend);
  const pendingMeasureRef = useRef(pendingMeasure);
  const symbolRef = useRef(symbol);
  const timeframeRef = useRef(timeframe);

  activeToolRef.current = activeTool;
  magnetOnRef.current = magnetOn;
  holdPositionRef.current = holdPosition;
  scrolledAwayRef.current = scrolledAway;
  rangeStartRef.current = rangeStart;
  pendingTrendRef.current = pendingTrend;
  pendingMeasureRef.current = pendingMeasure;
  symbolRef.current = symbol;
  timeframeRef.current = timeframe;

  useEffect(() => {
    const id = window.setInterval(() => {
      setClockText(`${IST_CLOCK.format(new Date())} UTC+5:30`);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const persistViewport = useCallback((sym: string, tf: Timeframe, range: SavedViewport) => {
    const k = `${sym}:${tf}`;
    viewportStoreRef.current[k] = range;
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      writeStoredViewports(viewportStoreRef.current);
    }, 250);
  }, []);

  const applyBarWindow = useCallback(
    (bars: number | 'ALL', totalBars: number) => {
      const chart = chartRef.current;
      if (!chart || totalBars === 0) return;
      suppressRangeSaveRef.current = true;
      try {
        if (bars === 'ALL') {
          chart.timeScale().fitContent();
        } else {
          const visible = Math.min(bars, totalBars);
          const nextRange = {
            from: Math.max(-2, totalBars - visible),
            to: totalBars + 8
          };
          chart.timeScale().setVisibleLogicalRange(nextRange);
          persistViewport(`${symbolRef.current}`, timeframeRef.current, {
            ...nextRange,
            pinned: holdPositionRef.current
          });
        }
        setScrolledAway(false);
      } finally {
        requestAnimationFrame(() => {
          suppressRangeSaveRef.current = false;
        });
      }
    },
    [persistViewport]
  );

  const zoomBy = (factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const nextSpan = Math.max(8, Math.min(360, span * factor));
    const right = range.to;
    const nextRange = { from: right - nextSpan, to: right };
    suppressRangeSaveRef.current = true;
    chart.timeScale().setVisibleLogicalRange(nextRange);
    persistViewport(symbol, timeframe, { ...nextRange, pinned: holdPosition });
    requestAnimationFrame(() => {
      suppressRangeSaveRef.current = false;
    });
  };

  const resetToAutoAndLatest = () => {
    const chart = chartRef.current;
    if (!chart) return;
    setHoldPosition(false);
    setScrolledAway(false);
    setAutoScale(true);
    setScaleMode(PriceScaleMode.Normal);
    chart.priceScale('right').applyOptions({
      autoScale: true,
      mode: PriceScaleMode.Normal
    });
    chart.timeScale().applyOptions({ shiftVisibleRangeOnNewBar: true });
    applyBarWindow(60, candlesRef.current.length);
  };

  const toggleHoldPosition = () => {
    setHoldPosition((prev) => {
      const next = !prev;
      const chart = chartRef.current;
      if (chart) {
        chart.timeScale().applyOptions({
          shiftVisibleRangeOnNewBar: !next && !scrolledAwayRef.current
        });
        const r = chart.timeScale().getVisibleLogicalRange();
        if (r) {
          persistViewport(symbol, timeframe, { from: r.from, to: r.to, pinned: next });
        }
      }
      return next;
    });
  };

  const handleQuickSession = (q: QuickSession) => {
    setQuickSession(q);
    setHoldPosition(false);
    const target: Record<QuickSession, { tf: Timeframe; bars: number }> = {
      '1y': { tf: '1D', bars: 250 },
      '3m': { tf: '1D', bars: 66 },
      '1m': { tf: '1D', bars: 22 },
      '5d': { tf: '15m', bars: 135 },
      '1d': { tf: '5m', bars: 80 }
    };
    const cfg = target[q];
    if (cfg.tf === timeframe) {
      applyBarWindow(cfg.bars, candlesRef.current.length);
    } else {
      pendingQuickRangeRef.current = cfg.bars;
      onSelectTimeframe(cfg.tf);
    }
  };

  const handleSnapshot = () => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      const canvas = chart.takeScreenshot();
      const link = document.createElement('a');
      link.download = `${symbol.replace(/\s+/g, '_')}_${timeframe}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch {
      // ignore if canvas screenshot fails
    }
  };

  // Initialize TradingView Lightweight Charts once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const palette = themeColors(theme);
    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 11
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid }
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.labelBg
        },
        horzLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.labelBg
        }
      },
      rightPriceScale: {
        borderColor: palette.border,
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.18 },
        minimumWidth: 74
      },
      timeScale: {
        borderColor: palette.border,
        rightOffset: 10,
        barSpacing: 12,
        minBarSpacing: 3.5,
        timeVisible: true,
        secondsVisible: false,
        shiftVisibleRangeOnNewBar: true,
        tickMarkFormatter: (time: Time) =>
          typeof time === 'number' ? IST_TIME.format(new Date(time * 1000)) : ''
      },
      localization: {
        timeFormatter: (time: Time) =>
          typeof time === 'number' ? IST_DATE_TIME.format(new Date(time * 1000)) : ''
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true
      },
      handleScale: {
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
        mouseWheel: true,
        pinch: true
      },
      kineticScroll: {
        mouse: true,
        touch: true
      }
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: palette.up,
      downColor: palette.down,
      borderUpColor: palette.up,
      borderDownColor: palette.down,
      wickUpColor: palette.up,
      wickDownColor: palette.down,
      priceLineColor: palette.up,
      priceLineStyle: LineStyle.Dotted
    });

    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false
    });
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });

    const ema9 = chart.addLineSeries({
      color: '#2563EB',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    const ema21 = chart.addLineSeries({
      color: '#D97706',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    const vwap = chart.addLineSeries({
      color: '#7C3AED',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    const bbUpper = chart.addLineSeries({
      color: '#64748B',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    const bbLower = chart.addLineSeries({
      color: '#64748B',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });

    let disposed = false;

    const onPointerDown = () => {
      isPointerHoldingRef.current = true;
    };
    const onPointerUp = () => {
      isPointerHoldingRef.current = false;
      if (disposed) return;
      try {
        const r = chart.timeScale().getVisibleLogicalRange();
        if (isValidLogicalRange(r) && candlesRef.current.length > 0) {
          const away = r.to < candlesRef.current.length - 1.5;
          setScrolledAway(away);
          persistViewport(symbolRef.current, timeframeRef.current, {
            from: r.from,
            to: r.to,
            pinned: holdPositionRef.current
          });
        }
      } catch {
        // ignore transient chart disposal during unmount
      }
    };
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (disposed) return;
      setOverlayTick((n) => n + 1);
      if (suppressRangeSaveRef.current || !isValidLogicalRange(range)) return;
      const total = candlesRef.current.length;
      if (total > 0) {
        const away = range.to < total - 1.5;
        setScrolledAway(away);
        chart.timeScale().applyOptions({
          shiftVisibleRangeOnNewBar: !away && !holdPositionRef.current
        });
        persistViewport(symbolRef.current, timeframeRef.current, {
          from: range.from,
          to: range.to,
          pinned: holdPositionRef.current
        });
      }
    });

    const snapBarAndPrice = (ts: number, rawPrice: number | null) => {
      const bar = candlesRef.current.find((c) => c.ts === ts);
      if (rawPrice === null) return bar ? bar.close : 0;
      if (!bar || !magnetOnRef.current) return rawPrice;
      const candidates = [bar.open, bar.high, bar.low, bar.close];
      let best = candidates[0]!;
      let bestDist = Math.abs(rawPrice - best);
      for (const c of candidates) {
        const d = Math.abs(rawPrice - c);
        if (d < bestDist) {
          best = c;
          bestDist = d;
        }
      }
      return best;
    };

    chart.subscribeClick((param) => {
      const tool = activeToolRef.current;
      if (tool === 'CURSOR') return;

      const price =
        param.point ? (candleSeries.coordinateToPrice(param.point.y) as number | null) : null;

      if (tool === 'HLINE' && price !== null) {
        const ts = typeof param.time === 'number' ? param.time : undefined;
        const snapped = ts ? snapBarAndPrice(ts, price) : price;
        setHLines((prev) => [...prev, Number(snapped.toFixed(2))]);
        setActiveTool('CURSOR');
        return;
      }

      if (typeof param.time !== 'number') return;
      const clickedTs = param.time;

      if (tool === 'RANGE') {
        if (rangeStartRef.current === null) {
          setRangeStart(clickedTs);
          setRangeEnd(null);
        } else {
          const a = Math.min(rangeStartRef.current, clickedTs);
          const b = Math.max(rangeStartRef.current, clickedTs);
          setRangeStart(a);
          setRangeEnd(b);
        }
        return;
      }

      const snappedPrice = snapBarAndPrice(clickedTs, price);
      if (tool === 'TREND') {
        if (!pendingTrendRef.current) {
          setPendingTrend({ ts: clickedTs, p: snappedPrice });
        } else {
          setTrends((prev) => [
            ...prev,
            {
              id: `tr-${Date.now()}`,
              ts1: pendingTrendRef.current!.ts,
              p1: pendingTrendRef.current!.p,
              ts2: clickedTs,
              p2: snappedPrice
            }
          ]);
          setPendingTrend(null);
          setActiveTool('CURSOR');
        }
        return;
      }

      if (tool === 'MEASURE') {
        if (!pendingMeasureRef.current) {
          setPendingMeasure({ ts: clickedTs, p: snappedPrice });
          setMeasure(null);
        } else {
          setMeasure({
            ts1: pendingMeasureRef.current.ts,
            p1: pendingMeasureRef.current.p,
            ts2: clickedTs,
            p2: snappedPrice
          });
          setPendingMeasure(null);
          setActiveTool('CURSOR');
        }
      }
    });

    chart.subscribeCrosshairMove((param) => {
      if (typeof param.time !== 'number') {
        setHoverBar(null);
        setHoverPoint(null);
        return;
      }
      const ts = param.time;
      const bar = candleMapRef.current.get(ts);
      if (bar) {
        const ind = indMapRef.current.get(ts);
        setHoverBar({ candle: bar, ind });
      } else {
        setHoverBar(null);
      }

      if (pendingTrendRef.current || pendingMeasureRef.current) {
        const raw = param.point
          ? (candleSeries.coordinateToPrice(param.point.y) as number | null)
          : null;
        if (raw !== null) {
          setHoverPoint({ ts, p: snapBarAndPrice(ts, raw) });
        }
      }
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volSeriesRef.current = volSeries;
    ema9Ref.current = ema9;
    ema21Ref.current = ema21;
    vwapRef.current = vwap;
    bbUpperRef.current = bbUpper;
    bbLowerRef.current = bbLower;

    // Hold chart logical viewport smoothly across panel resizes / right-drawer toggles
    const ro = new ResizeObserver((entries) => {
      if (disposed) return;
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        if (w <= 0 || h <= 0) continue;
        try {
          const prev = chart.timeScale().getVisibleLogicalRange();
          suppressRangeSaveRef.current = true;
          chart.applyOptions({ width: w, height: h });
          if (isValidLogicalRange(prev)) {
            chart.timeScale().setVisibleLogicalRange(prev);
          }
          setOverlayTick((n) => n + 1);
        } catch {
          // ignore transient resize errors
        } finally {
          requestAnimationFrame(() => {
            suppressRangeSaveRef.current = false;
          });
        }
      }
    });
    ro.observe(el);

    return () => {
      disposed = true;
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      loadedSeriesKeyRef.current = '';
      loadedCountRef.current = 0;
      loadedFirstTsRef.current = null;
      loadedLastTsRef.current = null;
    };
  }, [persistViewport]);

  // Dynamically re-theme chart without losing viewport position
  useEffect(() => {
    const chart = chartRef.current;
    const cs = candleSeriesRef.current;
    const vs = volSeriesRef.current;
    if (!chart || !cs || !vs) return;
    const p = themeColors(theme);
    const prev = chart.timeScale().getVisibleLogicalRange();
    suppressRangeSaveRef.current = true;
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: p.bg },
        textColor: p.text
      },
      grid: {
        vertLines: { color: p.grid },
        horzLines: { color: p.grid }
      },
      crosshair: {
        vertLine: { color: p.crosshair, labelBackgroundColor: p.labelBg },
        horzLine: { color: p.crosshair, labelBackgroundColor: p.labelBg }
      },
      rightPriceScale: { borderColor: p.border },
      timeScale: { borderColor: p.border }
    });
    cs.applyOptions({
      upColor: p.up,
      downColor: p.down,
      borderUpColor: p.up,
      borderDownColor: p.down,
      wickUpColor: p.up,
      wickDownColor: p.down,
      priceLineColor: p.up
    });
    if (prev) chart.timeScale().setVisibleLogicalRange(prev);
    requestAnimationFrame(() => {
      suppressRangeSaveRef.current = false;
    });
  }, [theme]);

  // Clear stale hover state on symbol/timeframe switch
  useEffect(() => {
    setHoverBar(null);
  }, [symbol, timeframe]);

  // Sync candle + volume data while strictly holding/preserving user's scrolled or held position
  useEffect(() => {
    const chart = chartRef.current;
    const cs = candleSeriesRef.current;
    const vs = volSeriesRef.current;
    if (!chart || !cs || !vs) return;

    const cleanCandles = sanitizeCandles(candles);
    if (cleanCandles.length === 0) {
      cs.setData([]);
      vs.setData([]);
      loadedCountRef.current = 0;
      loadedFirstTsRef.current = null;
      loadedLastTsRef.current = null;
      return;
    }

    const palette = themeColors(theme);
    const seriesKey = `${symbol}:${timeframe}`;
    const isNewSeries = loadedSeriesKeyRef.current !== seriesKey;
    const shouldHold =
      holdPositionRef.current || scrolledAwayRef.current || isPointerHoldingRef.current;
    const prevRange = chart.timeScale().getVisibleLogicalRange();

    const firstTs = cleanCandles[0]!.ts;
    const lastTs = cleanCandles[cleanCandles.length - 1]!.ts;
    const isDifferentDataset =
      loadedFirstTsRef.current !== firstTs ||
      loadedLastTsRef.current === null ||
      lastTs < loadedLastTsRef.current;

    const isFullReset =
      isNewSeries ||
      isDifferentDataset ||
      loadedCountRef.current === 0 ||
      cleanCandles.length < loadedCountRef.current ||
      cleanCandles.length - loadedCountRef.current > 2;

    suppressRangeSaveRef.current = true;
    try {
      if (isFullReset) {
        cs.setData(
          cleanCandles.map((c) => ({
            time: c.ts as UTCTimestamp,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close
          }))
        );
        vs.setData(
          showVol
            ? cleanCandles.map((c) => ({
                time: c.ts as UTCTimestamp,
                value: Number.isFinite(c.volume) ? c.volume : 0,
                color: c.close >= c.open ? palette.volUp : palette.volDown
              }))
            : []
        );

        if (isNewSeries || isDifferentDataset) {
          const pendingBars = pendingQuickRangeRef.current;
          pendingQuickRangeRef.current = null;
          const saved = viewportStoreRef.current[seriesKey];
          if (pendingBars !== null) {
            const visible = Math.min(pendingBars, cleanCandles.length);
            chart.timeScale().setVisibleLogicalRange({
              from: Math.max(-2, cleanCandles.length - visible),
              to: cleanCandles.length + 8
            });
            setScrolledAway(false);
          } else if (isValidLogicalRange(saved)) {
            chart.timeScale().setVisibleLogicalRange({ from: saved.from, to: saved.to });
            setScrolledAway(saved.to < cleanCandles.length - 1.5);
            if (saved.pinned) setHoldPosition(true);
          } else {
            const visible = Math.min(60, cleanCandles.length);
            chart.timeScale().setVisibleLogicalRange({
              from: Math.max(-2, cleanCandles.length - visible),
              to: cleanCandles.length + 8
            });
            setScrolledAway(false);
          }
        } else if (shouldHold && isValidLogicalRange(prevRange)) {
          chart.timeScale().setVisibleLogicalRange(prevRange);
        }

        loadedSeriesKeyRef.current = seriesKey;
        loadedCountRef.current = cleanCandles.length;
        loadedFirstTsRef.current = firstTs;
        loadedLastTsRef.current = lastTs;
      } else {
        const last = cleanCandles[cleanCandles.length - 1]!;
        cs.update({
          time: last.ts as UTCTimestamp,
          open: last.open,
          high: last.high,
          low: last.low,
          close: last.close
        });
        if (showVol) {
          vs.update({
            time: last.ts as UTCTimestamp,
            value: Number.isFinite(last.volume) ? last.volume : 0,
            color: last.close >= last.open ? palette.volUp : palette.volDown
          });
        }
        if (shouldHold && isValidLogicalRange(prevRange)) {
          chart.timeScale().setVisibleLogicalRange(prevRange);
        }
        loadedCountRef.current = cleanCandles.length;
        loadedLastTsRef.current = lastTs;
      }
      setOverlayTick((n) => n + 1);
    } catch (err) {
      console.error('[CandleWorkspace] chart data sync error:', err);
    } finally {
      requestAnimationFrame(() => {
        suppressRangeSaveRef.current = false;
      });
    }
  }, [candles, symbol, timeframe, showVol, theme]);

  // Separate effect for indicator overlays so toggling indicators NEVER resets candles or viewport!
  useEffect(() => {
    const chart = chartRef.current;
    const e9 = ema9Ref.current;
    const e21 = ema21Ref.current;
    const vw = vwapRef.current;
    const bu = bbUpperRef.current;
    const bl = bbLowerRef.current;
    if (!chart || !e9 || !e21 || !vw || !bu || !bl) return;

    const prev = chart.timeScale().getVisibleLogicalRange();
    const cleanInds = sanitizeIndicators(indicators);
    suppressRangeSaveRef.current = true;
    try {
      e9.setData(
        showEma && showOverlays
          ? cleanInds
              .filter((i) => typeof i.ema9 === 'number' && Number.isFinite(i.ema9))
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.ema9! }))
          : []
      );
      e21.setData(
        showEma && showOverlays
          ? cleanInds
              .filter((i) => typeof i.ema21 === 'number' && Number.isFinite(i.ema21))
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.ema21! }))
          : []
      );
      vw.setData(
        showVwap && showOverlays
          ? cleanInds
              .filter((i) => typeof i.vwap === 'number' && Number.isFinite(i.vwap))
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.vwap! }))
          : []
      );
      bu.setData(
        showBb && showOverlays
          ? cleanInds
              .filter((i) => typeof i.bb?.upper === 'number' && Number.isFinite(i.bb.upper))
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.bb!.upper }))
          : []
      );
      bl.setData(
        showBb && showOverlays
          ? cleanInds
              .filter((i) => typeof i.bb?.lower === 'number' && Number.isFinite(i.bb.lower))
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.bb!.lower }))
          : []
      );
      if (isValidLogicalRange(prev)) chart.timeScale().setVisibleLogicalRange(prev);
    } catch (err) {
      console.error('[CandleWorkspace] indicator sync error:', err);
    } finally {
      requestAnimationFrame(() => {
        suppressRangeSaveRef.current = false;
      });
    }
  }, [indicators, showEma, showVwap, showBb, showOverlays]);

  // Pattern markers + movement-triggered OI shift markers + range pins
  useEffect(() => {
    const cs = candleSeriesRef.current;
    if (!cs) return;
    if (!showOverlays || candles.length === 0) {
      cs.setMarkers([]);
      return;
    }

    const p = themeColors(theme);
    const markers: SeriesMarker<Time>[] = [];
    const seenPatternTs = new Set<number>();
    for (const m of patternMarkers) {
      if (seenPatternTs.has(m.ts)) continue;
      seenPatternTs.add(m.ts);
      markers.push({
        time: m.ts as UTCTimestamp,
        position: m.direction === 'BEARISH' ? 'aboveBar' : 'belowBar',
        color:
          m.direction === 'BEARISH' ? p.down : m.direction === 'BULLISH' ? p.up : '#2563EB',
        shape: m.direction === 'BEARISH' ? 'arrowDown' : 'arrowUp',
        text: shortPatternLabel(m.name)
      });
    }

    if (showOiShifts && oiShifts.length > 0 && candles.length > 0) {
      const seenOiKey = new Set<string>();
      for (const sig of oiShifts) {
        const barTs = snapTsToCandle(sig.ts, candles);
        if (barTs === null) continue;
        const dedupKey = `${barTs}:${sig.kind}:${sig.strike}`;
        if (seenOiKey.has(dedupKey)) continue;
        seenOiKey.add(dedupKey);
        const isBear = sig.direction === 'BEARISH';
        markers.push({
          time: barTs as UTCTimestamp,
          position: isBear ? 'aboveBar' : 'belowBar',
          color:
            sig.kind === 'PUT_UNWINDING'
              ? '#D97706'
              : isBear
                ? p.down
                : p.up,
          shape: isBear ? 'arrowDown' : 'arrowUp',
          text: oiShiftTag(sig)
        });
      }
    }

    if (rangeStart !== null) {
      markers.push({
        time: rangeStart as UTCTimestamp,
        position: 'aboveBar',
        color: '#2563EB',
        shape: 'circle',
        text: 'START'
      });
    }
    if (rangeEnd !== null) {
      markers.push({
        time: rangeEnd as UTCTimestamp,
        position: 'aboveBar',
        color: '#2563EB',
        shape: 'circle',
        text: 'END'
      });
    }

    try {
      const validMarkers = markers
        .filter((m) => Number.isFinite(Number(m.time)))
        .sort((a, b) => Number(a.time) - Number(b.time));
      cs.setMarkers(validMarkers);
    } catch (err) {
      console.error('[CandleWorkspace] setMarkers error:', err);
    }
  }, [patternMarkers, oiShifts, candles, showOiShifts, rangeStart, rangeEnd, showOverlays, theme]);

  // Dynamic OI Reversal Levels & Wall Lines (renders ONLY on detected movement or when OI Walls enabled)
  useEffect(() => {
    const cs = candleSeriesRef.current;
    if (!cs) return;
    for (const pl of oiLinesRef.current) cs.removePriceLine(pl);
    oiLinesRef.current = [];
    if (!showOverlays) return;

    const p = themeColors(theme);
    const plottedStrikes = new Set<number>();

    if (showOiShifts && oiShifts.length > 0) {
      const keyShifts = oiShifts
        .filter(
          (s) =>
            s.kind === 'FLOOR_TO_CEILING' ||
            s.kind === 'CEILING_TO_FLOOR' ||
            s.kind === 'PUT_UNWINDING' ||
            s.kind === 'CALL_SHORT_COVERING'
        )
        .slice(-4)
        .reverse();

      for (const sig of keyShifts) {
        if (plottedStrikes.has(sig.strike) || plottedStrikes.size >= 2) continue;
        plottedStrikes.add(sig.strike);
        const isFlipBear = sig.kind === 'FLOOR_TO_CEILING';
        const isFlipBull = sig.kind === 'CEILING_TO_FLOOR' || sig.kind === 'CALL_SHORT_COVERING';
        const color = isFlipBear ? p.down : isFlipBull ? p.up : '#D97706';
        oiLinesRef.current.push(
          cs.createPriceLine({
            price: sig.strike,
            color,
            lineWidth: sig.severity === 'HIGH' ? 2 : 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: oiShiftTag(sig)
          })
        );
      }
    }

    if (showOiWalls && chain) {
      const topCall = chain.topCallWalls[0];
      const topPut = chain.topPutWalls[0];
      if (topCall && !plottedStrikes.has(topCall.strike)) {
        oiLinesRef.current.push(
          cs.createPriceLine({
            price: topCall.strike,
            color: p.down,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: `Call Wall (${formatOiCompact(topCall.oi).replace('+', '')})`
          })
        );
      }
      if (topPut && !plottedStrikes.has(topPut.strike)) {
        oiLinesRef.current.push(
          cs.createPriceLine({
            price: topPut.strike,
            color: p.up,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: `Put Wall (${formatOiCompact(topPut.oi).replace('+', '')})`
          })
        );
      }
    }
  }, [oiShifts, chain, showOiShifts, showOiWalls, showOverlays, theme]);

  // BSM Breakeven price lines
  useEffect(() => {
    const cs = candleSeriesRef.current;
    if (!cs) return;
    for (const pl of beLinesRef.current) cs.removePriceLine(pl);
    beLinesRef.current = [];
    if (!activeBreakeven || !showOverlays) return;

    if (activeBreakeven.nearestExpiryBreakeven !== null) {
      const pts = activeBreakeven.expiryJumpPoints ?? 0;
      beLinesRef.current.push(
        cs.createPriceLine({
          price: activeBreakeven.nearestExpiryBreakeven,
          color: '#2563EB',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `Exp BE (${pts >= 0 ? '+' : ''}${pts})`
        })
      );
    }
    if (
      activeBreakeven.nearestHorizonBreakeven !== null &&
      activeBreakeven.nearestHorizonBreakeven !== activeBreakeven.nearestExpiryBreakeven
    ) {
      const pts = activeBreakeven.horizonJumpPoints ?? 0;
      beLinesRef.current.push(
        cs.createPriceLine({
          price: activeBreakeven.nearestHorizonBreakeven,
          color: '#D97706',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `2h BE (${pts >= 0 ? '+' : ''}${pts})`
        })
      );
    }
  }, [activeBreakeven, showOverlays]);

  // User-drawn Horizontal Price Levels
  useEffect(() => {
    const cs = candleSeriesRef.current;
    if (!cs) return;
    for (const pl of userHLineRefs.current) cs.removePriceLine(pl);
    userHLineRefs.current = [];
    if (!showOverlays) return;

    for (const price of hLines) {
      userHLineRefs.current.push(
        cs.createPriceLine({
          price,
          color: '#2563EB',
          lineWidth: 1,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: 'Lvl'
        })
      );
    }
  }, [hLines, showOverlays]);

  // Sync PriceScaleMode without losing viewport
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale('right').applyOptions({ mode: scaleMode, autoScale });
  }, [scaleMode, autoScale]);

  const activeBar = hoverBar?.candle ?? candles[candles.length - 1];
  const activeInd = hoverBar?.ind ?? indicators[indicators.length - 1];
  const barDiff = activeBar ? activeBar.close - activeBar.open : 0;
  const barPct = activeBar && activeBar.open ? (barDiff / activeBar.open) * 100 : 0;

  const coordX = (ts: number): number | null => {
    const chart = chartRef.current;
    if (!chart) return null;
    const x = chart.timeScale().timeToCoordinate(ts as UTCTimestamp);
    if (x !== null) return x;
    const idx = candlesRef.current.findIndex((c) => c.ts === ts);
    return idx >= 0 ? chart.timeScale().logicalToCoordinate(idx as never) : null;
  };
  const coordY = (price: number): number | null => {
    const cs = candleSeriesRef.current;
    if (!cs) return null;
    return cs.priceToCoordinate(price);
  };

  const handleRangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rangeStart === null || rangeEnd === null || !rangeQuestion.trim()) return;
    setAsking(true);
    try {
      await onAskRange(rangeStart, rangeEnd, rangeQuestion.trim());
    } finally {
      setAsking(false);
    }
  };

  const renderTrendSvg = (t: { ts1: number; p1: number; ts2: number; p2: number }, key: string) => {
    const x1 = coordX(t.ts1);
    const y1 = coordY(t.p1);
    const x2 = coordX(t.ts2);
    const y2 = coordY(t.p2);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    return (
      <g key={key}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#2563EB" strokeWidth={1.75} />
        <circle cx={x1} cy={y1} r={3} fill="#2563EB" />
        <circle cx={x2} cy={y2} r={3} fill="#2563EB" />
      </g>
    );
  };

  const activeMeasure =
    pendingMeasure && hoverPoint
      ? { ts1: pendingMeasure.ts, p1: pendingMeasure.p, ts2: hoverPoint.ts, p2: hoverPoint.p }
      : measure;

  const measureCoords = (() => {
    if (!activeMeasure || !showOverlays) return null;
    const x1 = coordX(activeMeasure.ts1);
    const y1 = coordY(activeMeasure.p1);
    const x2 = coordX(activeMeasure.ts2);
    const y2 = coordY(activeMeasure.p2);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    const diff = activeMeasure.p2 - activeMeasure.p1;
    const pct = activeMeasure.p1 ? (diff / activeMeasure.p1) * 100 : 0;
    const i1 = candles.findIndex((c) => c.ts === activeMeasure.ts1);
    const i2 = candles.findIndex((c) => c.ts === activeMeasure.ts2);
    const bars = i1 >= 0 && i2 >= 0 ? Math.abs(i2 - i1) + 1 : 0;
    return {
      left: Math.min(x1, x2),
      top: Math.min(y1, y2),
      width: Math.max(2, Math.abs(x2 - x1)),
      height: Math.max(2, Math.abs(y2 - y1)),
      isUp: diff >= 0,
      diff,
      pct,
      bars
    };
  })();

  const rangeBand = (() => {
    if (rangeStart === null || rangeEnd === null || !showOverlays) return null;
    const x1 = coordX(rangeStart);
    const x2 = coordX(rangeEnd);
    if (x1 === null || x2 === null) return null;
    return { left: Math.min(x1, x2), width: Math.max(6, Math.abs(x2 - x1)) };
  })();

  return (
    <section
      className={`flex-1 bg-surface flex flex-col overflow-hidden min-w-0 select-none ${
        expanded ? 'min-h-[640px]' : 'h-full'
      }`}
    >
      {/* Chart Top Toolbar */}
      <div className="h-10 px-3 border-b border-hairline flex items-center justify-between gap-2 bg-surface shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {/* Symbol Selector */}
          <div className="relative">
            <button
              onClick={() => setSymbolMenuOpen((v) => !v)}
              className="h-7 px-2 rounded hover:bg-elevated flex items-center gap-1.5 text-xs font-semibold text-ink-primary"
            >
              <Search className="w-3.5 h-3.5 text-ink-muted" />
              <span>{symbol}</span>
              <ChevronDown className="w-3 h-3 text-ink-muted" />
            </button>
            {symbolMenuOpen && (
              <div className="absolute left-0 top-8 z-30 w-48 bg-surface border border-hairline rounded-md py-1 shadow-sm">
                {availableSymbols.map((s) => (
                  <button
                    key={s}
                    onClick={() => {
                      onSelectSymbol?.(s);
                      setSymbolMenuOpen(false);
                    }}
                    className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between hover:bg-elevated ${
                      s === symbol ? 'font-semibold text-cobalt' : 'text-ink-primary'
                    }`}
                  >
                    <span>{s}</span>
                    {s === symbol && <span className="w-1.5 h-1.5 rounded-full bg-cobalt" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="h-4 w-px bg-hairline mx-0.5" />

          {/* Timeframes */}
          <div className="flex items-center gap-0.5">
            {SUPPORTED_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                onClick={() => {
                  setQuickSession(null);
                  onSelectTimeframe(tf);
                }}
                className={`h-7 px-2 rounded text-xs font-medium transition-colors ${
                  tf === timeframe
                    ? 'bg-elevated text-ink-primary font-semibold'
                    : 'text-ink-secondary hover:text-ink-primary hover:bg-elevated/60'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <span className="h-4 w-px bg-hairline mx-0.5" />

          {/* Indicators Popover */}
          <div className="relative">
            <button
              onClick={() => setIndMenuOpen((v) => !v)}
              className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 hover:bg-elevated ${
                indMenuOpen ? 'bg-elevated text-ink-primary' : 'text-ink-secondary'
              }`}
            >
              <span className="font-serif italic text-[13px]">fx</span>
              <span>Indicators</span>
            </button>
            {indMenuOpen && (
              <div className="absolute left-0 top-8 z-30 w-60 bg-surface border border-hairline rounded-md p-2 space-y-1 text-xs shadow-sm">
                {[
                  {
                    label: 'OI Shift / Flip (Reversal)',
                    checked: showOiShifts,
                    toggle: () => setShowOiShifts((v) => !v)
                  },
                  {
                    label: 'OI Floor & Ceiling Walls',
                    checked: showOiWalls,
                    toggle: () => setShowOiWalls((v) => !v)
                  },
                  { label: 'EMA 9 & 21', checked: showEma, toggle: () => setShowEma((v) => !v) },
                  { label: 'Session VWAP', checked: showVwap, toggle: () => setShowVwap((v) => !v) },
                  { label: 'Bollinger Bands', checked: showBb, toggle: () => setShowBb((v) => !v) },
                  { label: 'Volume Histogram', checked: showVol, toggle: () => setShowVol((v) => !v) }
                ].map((item) => (
                  <label
                    key={item.label}
                    className="flex items-center justify-between px-2 py-1.5 rounded hover:bg-elevated cursor-pointer text-ink-primary"
                  >
                    <span>{item.label}</span>
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={item.toggle}
                      className="accent-cobalt"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>

          {showChartExtras && (
            <>
              <button
                onClick={onOpenPatternStudio}
                className="h-7 px-2 rounded text-xs text-ink-secondary hover:text-ink-primary hover:bg-elevated flex items-center gap-1"
                title="Custom candlestick pattern rules"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Patterns</span>
              </button>

              <button
                onClick={() => {
                  const next = activeTool === 'RANGE' ? 'CURSOR' : 'RANGE';
                  setActiveTool(next);
                  if (next === 'RANGE') {
                    setRangeStart(null);
                    setRangeEnd(null);
                  }
                }}
                className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1 border ${
                  activeTool === 'RANGE'
                    ? 'bg-cobalt/10 text-cobalt border-cobalt/30'
                    : 'border-transparent text-ink-secondary hover:text-ink-primary hover:bg-elevated'
                }`}
                title="Select a candle range to ask AI"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="hidden md:inline">
                  {activeTool === 'RANGE' ? 'Pick 2 bars' : 'AI Range'}
                </span>
              </button>
            </>
          )}
        </div>

        {/* Right Controls: Hold Lock, Auto, Screenshot, Expand, Side Panel Toggle */}
        <div className="flex items-center gap-1">
          {showChartExtras && (
            <button
              onClick={toggleHoldPosition}
              className={`h-7 px-2 rounded text-xs font-medium flex items-center gap-1 border transition-colors ${
                holdPosition
                  ? 'bg-cobalt/10 text-cobalt border-cobalt/30'
                  : 'border-transparent text-ink-secondary hover:text-ink-primary hover:bg-elevated'
              }`}
              title="Hold chart position & zoom across live ticks and panel resizes"
            >
              {holdPosition ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              <span className="hidden xl:inline">{holdPosition ? 'Holding Pos' : 'Hold Pos'}</span>
            </button>
          )}

          {(holdPosition || scrolledAway) && (
            <button
              onClick={resetToAutoAndLatest}
              className="h-7 px-2 rounded text-xs font-medium bg-elevated text-ink-primary hover:bg-hairline/70 flex items-center gap-1"
              title="Jump to latest candle and re-enable auto scroll"
            >
              <ArrowRightToLine className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Latest</span>
            </button>
          )}

          {showChartExtras && (
            <button
              onClick={handleSnapshot}
              className="p-1.5 rounded text-ink-secondary hover:text-ink-primary hover:bg-elevated"
              title="Save chart PNG snapshot"
            >
              <Camera className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={() => setExpanded((v) => !v)}
            className="p-1.5 rounded text-ink-secondary hover:text-ink-primary hover:bg-elevated"
            title={expanded ? 'Fit viewport height' : 'Expand chart height'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          {onToggleRightPanel && (
            <button
              onClick={onToggleRightPanel}
              className={`px-2 h-7 rounded text-xs border border-hairline text-ink-secondary hover:text-ink-primary hover:bg-elevated hidden lg:inline-flex items-center`}
              title={rightPanelOpen ? 'Hide side terminal panel' : 'Show side terminal panel'}
            >
              {rightPanelOpen ? 'Wide' : 'Dock'}
            </button>
          )}
        </div>
      </div>

      {/* Inline AI Chart Range Query Bar */}
      {(activeTool === 'RANGE' || (rangeStart !== null && rangeEnd !== null)) && (
        <form
          onSubmit={handleRangeSubmit}
          className="px-3 py-1.5 bg-elevated/70 border-b border-hairline flex flex-wrap items-center gap-2 text-xs shrink-0"
        >
          <Badge tone="cobalt">
            {rangeStart === null
              ? 'Click start candle on chart'
              : rangeEnd === null
                ? 'Click end candle on chart'
                : `${IST_TIME.format(new Date(rangeStart * 1000))} → ${IST_TIME.format(new Date(rangeEnd * 1000))} IST`}
          </Badge>
          {rangeStart !== null && rangeEnd !== null && (
            <>
              <input
                value={rangeQuestion}
                onChange={(e) => setRangeQuestion(e.target.value)}
                className="flex-1 min-w-[180px] h-7 px-2.5 rounded bg-surface border border-hairline text-xs text-ink-primary"
                placeholder="Ask AI about this selected candle range..."
              />
              <Button type="submit" size="sm" variant="primary" disabled={asking}>
                <Sparkles className="w-3 h-3" />
                {asking ? 'Analyzing...' : 'Ask AI'}
              </Button>
              <button
                type="button"
                onClick={() => {
                  setRangeStart(null);
                  setRangeEnd(null);
                  setActiveTool('CURSOR');
                }}
                className="px-2 h-7 text-xs text-ink-muted hover:text-ink-primary"
              >
                Clear
              </button>
            </>
          )}
        </form>
      )}

      {/* Middle Split: Left Drawing Tool Rail + Main Canvas */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* TradingView-style Left Vertical Tool Rail */}
        {showChartExtras && (
          <aside className="w-11 border-r border-hairline bg-surface flex flex-col items-center py-2 gap-1 shrink-0 text-ink-secondary">
          {(
            [
              { id: 'CURSOR', icon: Crosshair, title: 'Crosshair & Pan (hold mouse to drag)' },
              { id: 'RANGE', icon: Sparkles, title: 'Select Candle Range for AI Analysis' },
              { id: 'HLINE', icon: Minus, title: 'Horizontal Support / Resistance Line' },
              { id: 'TREND', icon: TrendingUp, title: 'Draw Trendline (2 clicks)' },
              { id: 'MEASURE', icon: Ruler, title: 'Measure Price & Bars (2 clicks)' }
            ] as const
          ).map((tool) => {
            const Icon = tool.icon;
            const active = activeTool === tool.id;
            return (
              <button
                key={tool.id}
                onClick={() => {
                  setActiveTool(tool.id);
                  setPendingTrend(null);
                  setPendingMeasure(null);
                }}
                className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
                  active
                    ? 'bg-cobalt/12 text-cobalt'
                    : 'hover:bg-elevated hover:text-ink-primary'
                }`}
                title={tool.title}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}

          <div className="w-5 h-px bg-hairline my-1" />

          <button
            onClick={() => zoomBy(0.75)}
            className="w-8 h-8 rounded flex items-center justify-center hover:bg-elevated hover:text-ink-primary"
            title="Zoom in"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            onClick={() => zoomBy(1.33)}
            className="w-8 h-8 rounded flex items-center justify-center hover:bg-elevated hover:text-ink-primary"
            title="Zoom out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <button
            onClick={() => setMagnetOn((v) => !v)}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              magnetOn ? 'bg-elevated text-cobalt' : 'hover:bg-elevated hover:text-ink-primary'
            }`}
            title="OHLC Magnet snap for lines & ruler"
          >
            <Magnet className="w-4 h-4" />
          </button>

          <button
            onClick={toggleHoldPosition}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              holdPosition
                ? 'bg-cobalt/12 text-cobalt'
                : 'hover:bg-elevated hover:text-ink-primary'
            }`}
            title="Lock / Hold Chart Viewport Position"
          >
            <Lock className="w-4 h-4" />
          </button>

          <button
            onClick={() => setShowOverlays((v) => !v)}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              !showOverlays ? 'bg-elevated text-ink-primary' : 'hover:bg-elevated hover:text-ink-primary'
            }`}
            title={showOverlays ? 'Hide drawings & indicators' : 'Show drawings & indicators'}
          >
            {showOverlays ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
          </button>

          <button
            onClick={() => {
              setHLines([]);
              setTrends([]);
              setMeasure(null);
              setPendingTrend(null);
              setPendingMeasure(null);
              setRangeStart(null);
              setRangeEnd(null);
            }}
            className="w-8 h-8 rounded flex items-center justify-center hover:bg-elevated hover:text-bear-text mt-auto"
            title="Clear all drawings & range pins"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </aside>
        )}

        {/* Chart Drawing Canvas */}
        <div className="relative flex-1 min-w-0 min-h-0 bg-surface">
          {/* TradingView-style Clean Top-Left Inline OHLCV Legend */}
          {activeBar && (
            <div
              className="pointer-events-none absolute top-2 left-3 z-10 flex flex-col gap-0.5 text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded"
              style={{ backgroundColor: themeColors(theme).hudBg }}
            >
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <span className="font-sans font-semibold text-ink-primary">
                  {symbol} · {timeframe} · NSE
                </span>
                <span className="w-2 h-2 rounded-full bg-bull inline-block" />
                <span className="text-ink-muted">
                  O<span className={barDiff >= 0 ? 'text-bull-text' : 'text-bear-text'}>{formatPriceNum(activeBar.open)}</span>
                </span>
                <span className="text-ink-muted">
                  H<span className={barDiff >= 0 ? 'text-bull-text' : 'text-bear-text'}>{formatPriceNum(activeBar.high)}</span>
                </span>
                <span className="text-ink-muted">
                  L<span className={barDiff >= 0 ? 'text-bull-text' : 'text-bear-text'}>{formatPriceNum(activeBar.low)}</span>
                </span>
                <span className="text-ink-muted">
                  C<span className={barDiff >= 0 ? 'text-bull-text' : 'text-bear-text'}>{formatPriceNum(activeBar.close)}</span>
                </span>
                <span className={barDiff >= 0 ? 'text-bull-text' : 'text-bear-text'}>
                  {barDiff >= 0 ? '+' : ''}
                  {barDiff.toFixed(2)} ({barPct >= 0 ? '+' : ''}
                  {barPct.toFixed(2)}%)
                </span>
                {activeQuote && (
                  <span className="text-ink-muted hidden xl:inline">
                    Day{' '}
                    <span className={activeQuote.percentChange >= 0 ? 'text-bull-text' : 'text-bear-text'}>
                      {activeQuote.percentChange >= 0 ? '+' : ''}
                      {activeQuote.percentChange.toFixed(2)}%
                    </span>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 text-[10px]">
                {showOverlays && showEma && activeInd?.ema9 !== undefined && (
                  <span className="text-cobalt">EMA9 {activeInd.ema9.toFixed(1)}</span>
                )}
                {showOverlays && showEma && activeInd?.ema21 !== undefined && (
                  <span className="text-amber-text">EMA21 {activeInd.ema21.toFixed(1)}</span>
                )}
                {showOverlays && showVwap && activeInd?.vwap !== undefined && (
                  <span className="text-purple-600 dark:text-purple-400">
                    VWAP {activeInd.vwap.toFixed(1)}
                  </span>
                )}
                {activeInd?.rsi14 !== undefined && (
                  <span className="text-ink-muted">RSI14 {activeInd.rsi14.toFixed(1)}</span>
                )}
                {activeInd?.atr14 !== undefined && (
                  <span className="text-ink-muted">ATR {activeInd.atr14.toFixed(1)}</span>
                )}
              </div>
            </div>
          )}

          {/* Main Lightweight Charts Mount */}
          <div ref={containerRef} className="w-full h-full cursor-crosshair" />

          {/* Synced SVG Drawing Overlay (Range highlight, Trendlines, Ruler Measure) */}
          <svg className="pointer-events-none absolute inset-0 w-full h-full z-[6]">
            {rangeBand && (
              <rect
                x={rangeBand.left}
                y={0}
                width={rangeBand.width}
                height="100%"
                fill="rgba(37, 99, 235, 0.08)"
                stroke="rgba(37, 99, 235, 0.35)"
                strokeWidth={1}
              />
            )}

            {showOverlays &&
              trends.map((t) => renderTrendSvg(t, t.id))}

            {showOverlays &&
              pendingTrend &&
              hoverPoint &&
              renderTrendSvg(
                { ts1: pendingTrend.ts, p1: pendingTrend.p, ts2: hoverPoint.ts, p2: hoverPoint.p },
                'pending-trend'
              )}

            {measureCoords && (
              <g>
                <rect
                  x={measureCoords.left}
                  y={measureCoords.top}
                  width={measureCoords.width}
                  height={measureCoords.height}
                  fill={measureCoords.isUp ? 'rgba(0, 179, 134, 0.12)' : 'rgba(235, 91, 60, 0.12)'}
                  stroke={measureCoords.isUp ? '#00B386' : '#EB5B3C'}
                  strokeWidth={1}
                />
                <rect
                  x={measureCoords.left}
                  y={Math.max(4, measureCoords.top - 26)}
                  width={158}
                  height={22}
                  rx={4}
                  fill={measureCoords.isUp ? '#00B386' : '#EB5B3C'}
                />
                <text
                  x={measureCoords.left + 8}
                  y={Math.max(19, measureCoords.top - 11)}
                  fill="#FFFFFF"
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {measureCoords.diff >= 0 ? '+' : ''}
                  {measureCoords.diff.toFixed(1)} ({measureCoords.pct >= 0 ? '+' : ''}
                  {measureCoords.pct.toFixed(2)}%) · {measureCoords.bars}b
                </text>
              </g>
            )}
          </svg>

          {/* Auto-Surfacing OI Movement / Floor-Ceiling Reversal Banner (appears ONLY when detected) */}
          {showOverlays &&
            showOiShifts &&
            oiShifts.length > 0 &&
            (() => {
              const latest = oiShifts[oiShifts.length - 1]!;
              if (latest.id === dismissedShiftId) return null;
              const isBear = latest.direction === 'BEARISH';
              return (
                <div
                  className={`absolute top-2 right-24 z-10 max-w-sm bg-surface/95 border rounded-md px-3 py-2 shadow-sm flex items-start gap-2.5 text-xs ${
                    isBear ? 'border-bear/40' : 'border-bull/40'
                  }`}
                >
                  <Zap
                    className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                      isBear ? 'text-bear-text' : 'text-bull-text'
                    }`}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          isBear ? 'text-bear-text' : 'text-bull-text'
                        }`}
                      >
                        {oiShiftTitle(latest.kind)} @ {latest.strike.toLocaleString('en-IN')}
                      </span>
                      <span className="text-[10px] font-mono text-ink-muted">
                        {IST_TIME.format(new Date(latest.ts * 1000))} IST
                      </span>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-ink-secondary">
                      CE {formatOiCompact(latest.ceOiDelta)} · PE {formatOiCompact(latest.peOiDelta)}
                      {oiShifts.length > 1 ? ` · ${oiShifts.length} shifts` : ''}
                    </div>
                    <div className="flex items-center gap-3 pt-0.5 text-[11px]">
                      {onInspectChain && (
                        <button
                          onClick={onInspectChain}
                          className="text-cobalt font-medium hover:underline"
                        >
                          Inspect Chain
                        </button>
                      )}
                      <button
                        onClick={() => setShowOiWalls(true)}
                        className="text-ink-secondary hover:text-ink-primary"
                      >
                        Show OI Walls
                      </button>
                    </div>
                  </div>
                  <button
                    onClick={() => setDismissedShiftId(latest.id)}
                    className="p-0.5 text-ink-muted hover:text-ink-primary"
                    title="Dismiss alert until next OI shift"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })()}

          {/* Subtle Floating Position Status Pill when Holding or Scrolled Back */}
          {(holdPosition || scrolledAway) && (
            <div className="absolute bottom-8 right-24 z-10 flex items-center gap-1.5 bg-surface/95 border border-hairline rounded-full px-2.5 py-1 text-[11px] shadow-sm">
              <Lock className="w-3 h-3 text-cobalt" />
              <span className="text-ink-secondary">
                {holdPosition ? 'Position Locked' : 'Scrolled Back'}
              </span>
              <button
                onClick={resetToAutoAndLatest}
                className="text-cobalt font-medium hover:underline ml-1"
              >
                Reset
              </button>
            </div>
          )}
        </div>
      </div>

      {/* TradingView-style Bottom Axis Control Strip */}
      <footer className="h-8 px-3 border-t border-hairline bg-surface flex items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex items-center gap-1">
          {(['1y', '3m', '1m', '5d', '1d'] as const).map((q) => (
            <button
              key={q}
              onClick={() => handleQuickSession(q)}
              className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                quickSession === q
                  ? 'bg-elevated text-ink-primary font-semibold'
                  : 'text-ink-secondary hover:text-ink-primary hover:bg-elevated/60'
              }`}
            >
              {q}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] text-ink-secondary">
          <span className="hidden sm:inline">{clockText}</span>
          <span className="h-3.5 w-px bg-hairline hidden sm:inline" />
          <div className="flex items-center gap-1 font-sans">
            <button
              onClick={toggleHoldPosition}
              className={`px-1.5 py-0.5 rounded transition-colors ${
                holdPosition
                  ? 'bg-cobalt/12 text-cobalt font-semibold'
                  : 'hover:bg-elevated text-ink-secondary'
              }`}
              title="Hold current chart viewport across updates"
            >
              hold
            </button>
            <button
              onClick={() =>
                setScaleMode((m) =>
                  m === PriceScaleMode.Percentage ? PriceScaleMode.Normal : PriceScaleMode.Percentage
                )
              }
              className={`px-1.5 py-0.5 rounded transition-colors ${
                scaleMode === PriceScaleMode.Percentage
                  ? 'bg-cobalt/12 text-cobalt font-semibold'
                  : 'hover:bg-elevated text-ink-secondary'
              }`}
              title="Toggle Percentage Scale"
            >
              %
            </button>
            <button
              onClick={() =>
                setScaleMode((m) =>
                  m === PriceScaleMode.Logarithmic
                    ? PriceScaleMode.Normal
                    : PriceScaleMode.Logarithmic
                )
              }
              className={`px-1.5 py-0.5 rounded transition-colors ${
                scaleMode === PriceScaleMode.Logarithmic
                  ? 'bg-cobalt/12 text-cobalt font-semibold'
                  : 'hover:bg-elevated text-ink-secondary'
              }`}
              title="Toggle Logarithmic Scale"
            >
              log
            </button>
            <button
              onClick={resetToAutoAndLatest}
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 transition-colors ${
                autoScale && !holdPosition
                  ? 'bg-elevated text-ink-primary font-semibold'
                  : 'hover:bg-elevated text-ink-secondary'
              }`}
              title="Auto scale Y-axis & fit latest candles"
            >
              <RotateCcw className="w-3 h-3" />
              auto
            </button>
          </div>
        </div>
      </footer>
    </section>
  );
});
