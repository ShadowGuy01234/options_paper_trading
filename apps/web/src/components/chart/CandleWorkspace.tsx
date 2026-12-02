import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ColorType,
  CrosshairMode,
  createChart,
  LineStyle,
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
  type IndicatorSnapshot,
  type Timeframe
} from '@paper-trade/shared';
import {
  Crosshair,
  Maximize2,
  Minimize2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { Badge, Button } from '../ui/Primitives';

export interface ChartPatternMarker {
  ts: number;
  name: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

type BarWindowPreset = 25 | 45 | 80 | 'ALL';

const IST_TIME = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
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

function shortPatternLabel(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('pinbar') || lower.includes('hammer')) return 'Pinbar';
  if (lower.includes('shooting')) return 'Star';
  if (lower.includes('engulf')) return 'Engulf';
  if (lower.includes('inside')) return 'Inside';
  if (lower.includes('morning')) return 'M-Star';
  if (lower.includes('evening')) return 'E-Star';
  if (lower.includes('doji')) return 'Doji';
  return name.slice(0, 8);
}

export function CandleWorkspace({
  symbol,
  timeframe,
  onSelectTimeframe,
  candles,
  indicators,
  patternMarkers,
  activeBreakeven,
  onOpenPatternStudio,
  onAskRange
}: {
  symbol: string;
  timeframe: Timeframe;
  onSelectTimeframe: (tf: Timeframe) => void;
  candles: Candle[];
  indicators: IndicatorSnapshot[];
  patternMarkers: ChartPatternMarker[];
  activeBreakeven: BreakevenResult | null;
  onOpenPatternStudio: () => void;
  onAskRange: (fromTs: number, toTs: number, question: string) => Promise<void>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const vwapRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);

  const loadedKeyRef = useRef<string>('');
  const loadedCountRef = useRef<number>(0);
  const candlesRef = useRef<Candle[]>(candles);
  const indicatorsRef = useRef<IndicatorSnapshot[]>(indicators);
  candlesRef.current = candles;
  indicatorsRef.current = indicators;

  const [showEma, setShowEma] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [barWindow, setBarWindow] = useState<BarWindowPreset>(45);
  const [expanded, setExpanded] = useState(false);
  const [rangeMode, setRangeMode] = useState(false);
  const [rangeStart, setRangeStart] = useState<number | null>(null);
  const [rangeEnd, setRangeEnd] = useState<number | null>(null);
  const [rangeQuestion, setRangeQuestion] = useState(
    'Explain price action & key risks in this range'
  );
  const [asking, setAsking] = useState(false);
  const [hoverBar, setHoverBar] = useState<{
    candle: Candle;
    ind?: IndicatorSnapshot;
  } | null>(null);

  const rangeModeRef = useRef(rangeMode);
  const rangeStartRef = useRef(rangeStart);
  const barWindowRef = useRef(barWindow);
  rangeModeRef.current = rangeMode;
  rangeStartRef.current = rangeStart;
  barWindowRef.current = barWindow;

  const applyBarWindow = useCallback((preset: BarWindowPreset, totalBars: number) => {
    const chart = chartRef.current;
    if (!chart || totalBars === 0) return;
    if (preset === 'ALL') {
      chart.timeScale().fitContent();
      return;
    }
    const visible = Math.min(preset, totalBars);
    chart.timeScale().setVisibleLogicalRange({
      from: Math.max(-2, totalBars - visible),
      to: totalBars + 3
    });
  }, []);

  const zoomBy = (factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const nextSpan = Math.max(8, Math.min(350, span * factor));
    const right = range.to;
    chart.timeScale().setVisibleLogicalRange({
      from: right - nextSpan,
      to: right
    });
  };

  const resetAutoScale = () => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale('right').applyOptions({ autoScale: true });
    applyBarWindow(barWindowRef.current, candlesRef.current.length);
  };

  // Initialize TradingView Lightweight Charts with smooth scroll, pinch/wheel zoom, and axis pull-stretch
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#0F131A' },
        textColor: '#8B94A3',
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 11
      },
      grid: {
        vertLines: { color: '#171C24' },
        horzLines: { color: '#171C24' }
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: '#3B82F6',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#191E26'
        },
        horzLine: {
          color: '#3B82F6',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: '#191E26'
        }
      },
      rightPriceScale: {
        borderColor: '#1E242E',
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.22 },
        minimumWidth: 74
      },
      timeScale: {
        borderColor: '#1E242E',
        rightOffset: 6,
        barSpacing: 14,
        minBarSpacing: 4,
        timeVisible: true,
        secondsVisible: false,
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
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderUpColor: '#22C55E',
      borderDownColor: '#EF4444',
      wickUpColor: '#22C55E',
      wickDownColor: '#EF4444',
      priceLineColor: '#3B82F6',
      priceLineStyle: LineStyle.Dotted
    });

    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false
    });
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    const ema9 = chart.addLineSeries({
      color: '#3B82F6',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    const ema21 = chart.addLineSeries({
      color: '#F59E0B',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });
    const vwap = chart.addLineSeries({
      color: '#94A3B8',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false
    });

    chart.subscribeClick((param) => {
      if (!rangeModeRef.current || typeof param.time !== 'number') return;
      const clickedTs = param.time;
      if (rangeStartRef.current === null) {
        setRangeStart(clickedTs);
        setRangeEnd(null);
      } else {
        const a = Math.min(rangeStartRef.current, clickedTs);
        const b = Math.max(rangeStartRef.current, clickedTs);
        setRangeStart(a);
        setRangeEnd(b);
      }
    });

    chart.subscribeCrosshairMove((param) => {
      if (typeof param.time !== 'number') {
        setHoverBar(null);
        return;
      }
      const ts = param.time;
      const bar = candlesRef.current.find((c) => c.ts === ts);
      if (!bar) {
        setHoverBar(null);
        return;
      }
      const ind = indicatorsRef.current.find((i) => i.ts === ts);
      setHoverBar({ candle: bar, ind });
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volSeriesRef.current = volSeries;
    ema9Ref.current = ema9;
    ema21Ref.current = ema21;
    vwapRef.current = vwap;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        chart.applyOptions({
          width: Math.floor(entry.contentRect.width),
          height: Math.floor(entry.contentRect.height)
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      loadedKeyRef.current = '';
      loadedCountRef.current = 0;
    };
  }, []);

  // Push full dataset only on symbol/tf switch; use .update() on live ticks so scroll/zoom/stretch stays locked
  useEffect(() => {
    const cs = candleSeriesRef.current;
    const vs = volSeriesRef.current;
    const e9 = ema9Ref.current;
    const e21 = ema21Ref.current;
    const vw = vwapRef.current;
    if (!cs || !vs || !e9 || !e21 || !vw || candles.length === 0) return;

    const currentKey = `${symbol}:${timeframe}:${showEma}:${showVwap}`;
    const isFullReset =
      loadedKeyRef.current !== currentKey ||
      loadedCountRef.current === 0 ||
      candles.length < loadedCountRef.current ||
      candles.length - loadedCountRef.current > 2;

    if (isFullReset) {
      cs.setData(
        candles.map((c) => ({
          time: c.ts as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close
        }))
      );
      vs.setData(
        candles.map((c) => ({
          time: c.ts as UTCTimestamp,
          value: c.volume,
          color: c.close >= c.open ? 'rgba(22, 163, 74, 0.25)' : 'rgba(220, 38, 38, 0.25)'
        }))
      );
      e9.setData(
        showEma
          ? indicators
              .filter((i) => i.ema9 !== undefined)
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.ema9! }))
          : []
      );
      e21.setData(
        showEma
          ? indicators
              .filter((i) => i.ema21 !== undefined)
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.ema21! }))
          : []
      );
      vw.setData(
        showVwap
          ? indicators
              .filter((i) => i.vwap !== undefined)
              .map((i) => ({ time: i.ts as UTCTimestamp, value: i.vwap! }))
          : []
      );

      if (loadedKeyRef.current.split(':').slice(0, 2).join(':') !== `${symbol}:${timeframe}`) {
        applyBarWindow(barWindowRef.current, candles.length);
      }
      loadedKeyRef.current = currentKey;
      loadedCountRef.current = candles.length;
    } else {
      const last = candles[candles.length - 1]!;
      const lastInd = indicators[indicators.length - 1];
      cs.update({
        time: last.ts as UTCTimestamp,
        open: last.open,
        high: last.high,
        low: last.low,
        close: last.close
      });
      vs.update({
        time: last.ts as UTCTimestamp,
        value: last.volume,
        color: last.close >= last.open ? 'rgba(22, 163, 74, 0.25)' : 'rgba(220, 38, 38, 0.25)'
      });
      if (showEma && lastInd?.ema9 !== undefined) {
        e9.update({ time: lastInd.ts as UTCTimestamp, value: lastInd.ema9 });
      }
      if (showEma && lastInd?.ema21 !== undefined) {
        e21.update({ time: lastInd.ts as UTCTimestamp, value: lastInd.ema21 });
      }
      if (showVwap && lastInd?.vwap !== undefined) {
        vw.update({ time: lastInd.ts as UTCTimestamp, value: lastInd.vwap });
      }
      loadedCountRef.current = candles.length;
    }
  }, [candles, indicators, symbol, timeframe, showEma, showVwap, applyBarWindow]);

  // Deduplicated markers (max 1 concise marker per candle ts) + range selection pins
  useEffect(() => {
    const cs = candleSeriesRef.current;
    if (!cs) return;

    const byTs = new Map<number, SeriesMarker<Time>>();
    for (const m of patternMarkers) {
      if (byTs.has(m.ts)) continue;
      byTs.set(m.ts, {
        time: m.ts as UTCTimestamp,
        position: m.direction === 'BEARISH' ? 'aboveBar' : 'belowBar',
        color:
          m.direction === 'BEARISH'
            ? '#EF4444'
            : m.direction === 'BULLISH'
              ? '#22C55E'
              : '#3B82F6',
        shape: m.direction === 'BEARISH' ? 'arrowDown' : 'arrowUp',
        text: shortPatternLabel(m.name)
      });
    }

    if (rangeStart !== null) {
      byTs.set(rangeStart - 0.1, {
        time: rangeStart as UTCTimestamp,
        position: 'aboveBar',
        color: '#3B82F6',
        shape: 'circle',
        text: 'START'
      });
    }
    if (rangeEnd !== null) {
      byTs.set(rangeEnd + 0.1, {
        time: rangeEnd as UTCTimestamp,
        position: 'aboveBar',
        color: '#3B82F6',
        shape: 'circle',
        text: 'END'
      });
    }

    const sorted = Array.from(byTs.values()).sort((a, b) => Number(a.time) - Number(b.time));
    cs.setMarkers(sorted);
  }, [patternMarkers, rangeStart, rangeEnd]);

  // Project live BSM Breakeven ruler lines onto the spot chart
  useEffect(() => {
    const cs = candleSeriesRef.current;
    if (!cs) return;
    for (const pl of priceLinesRef.current) {
      cs.removePriceLine(pl);
    }
    priceLinesRef.current = [];

    if (!activeBreakeven) return;
    if (activeBreakeven.nearestExpiryBreakeven !== null) {
      const pts = activeBreakeven.expiryJumpPoints ?? 0;
      priceLinesRef.current.push(
        cs.createPriceLine({
          price: activeBreakeven.nearestExpiryBreakeven,
          color: '#3B82F6',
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
      priceLinesRef.current.push(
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
  }, [activeBreakeven]);

  const activeBar = hoverBar?.candle ?? candles[candles.length - 1];
  const activeInd = hoverBar?.ind ?? indicators[indicators.length - 1];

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

  return (
    <section
      className={`bg-surface border border-hairline rounded-lg flex flex-col overflow-hidden transition-[height] duration-150 ${
        expanded ? 'h-[620px]' : 'h-[490px]'
      }`}
    >
      {/* Toolbar: Timeframe, Limited View Size, Zoom/Auto, Indicators, Range AI & Patterns */}
      <div className="px-4 py-2 border-b border-hairline flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="text-xs font-semibold tracking-wide text-ink-primary">{symbol}</span>

          <div className="flex items-center gap-0.5 bg-canvas border border-hairline rounded p-0.5">
            {SUPPORTED_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                onClick={() => onSelectTimeframe(tf)}
                className={`px-2 py-0.5 rounded text-xs font-mono ${
                  tf === timeframe
                    ? 'bg-cobalt text-white'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          {/* Limited Graph Window Selector */}
          <div
            className="flex items-center gap-0.5 bg-canvas border border-hairline rounded p-0.5"
            title="Visible candle window size"
          >
            {([25, 45, 80, 'ALL'] as const).map((preset) => (
              <button
                key={String(preset)}
                onClick={() => {
                  setBarWindow(preset);
                  applyBarWindow(preset, candles.length);
                }}
                className={`px-2 py-0.5 rounded text-[11px] font-mono ${
                  barWindow === preset
                    ? 'bg-elevated text-ink-primary'
                    : 'text-ink-muted hover:text-ink-secondary'
                }`}
              >
                {preset === 'ALL' ? 'All' : `${preset}b`}
              </button>
            ))}
          </div>

          {/* Smooth Zoom & Price-Axis Auto Reset */}
          <div className="flex items-center gap-0.5 bg-canvas border border-hairline rounded p-0.5">
            <button
              onClick={() => zoomBy(0.75)}
              className="p-1 text-ink-secondary hover:text-ink-primary"
              title="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => zoomBy(1.33)}
              className="p-1 text-ink-secondary hover:text-ink-primary"
              title="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={resetAutoScale}
              className="px-1.5 py-0.5 text-[11px] text-ink-secondary hover:text-ink-primary flex items-center gap-1"
              title="Reset Y-axis stretch & fit window"
            >
              <RotateCcw className="w-3 h-3" />
              Auto
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setShowEma((v) => !v)}
            className={`px-2 py-1 rounded text-xs border ${
              showEma
                ? 'bg-elevated border-hairline text-ink-primary'
                : 'border-transparent text-ink-muted hover:text-ink-secondary'
            }`}
          >
            EMA 9/21
          </button>
          <button
            onClick={() => setShowVwap((v) => !v)}
            className={`px-2 py-1 rounded text-xs border ${
              showVwap
                ? 'bg-elevated border-hairline text-ink-primary'
                : 'border-transparent text-ink-muted hover:text-ink-secondary'
            }`}
          >
            VWAP
          </button>
          <Button
            size="sm"
            variant={rangeMode ? 'primary' : 'secondary'}
            onClick={() => {
              setRangeMode((v) => !v);
              setRangeStart(null);
              setRangeEnd(null);
            }}
          >
            <Crosshair className="w-3.5 h-3.5" />
            {rangeMode ? 'Selecting' : 'Select Range'}
          </Button>
          <Button size="sm" variant="secondary" onClick={onOpenPatternStudio}>
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Patterns
          </Button>
          <button
            onClick={() => setExpanded((v) => !v)}
            className="p-1.5 rounded bg-canvas border border-hairline text-ink-secondary hover:text-ink-primary"
            title={expanded ? 'Compact chart height' : 'Expand chart height'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Inline AI Chart-Range Lens prompt when Range Mode active */}
      {rangeMode && (
        <form
          onSubmit={handleRangeSubmit}
          className="px-4 py-2 bg-elevated/60 border-b border-hairline flex flex-wrap items-center gap-2.5 text-xs"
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
                className="flex-1 min-w-[200px] h-7 px-2.5 rounded bg-canvas border border-hairline text-xs text-ink-primary"
                placeholder="Ask AI about this selected candle range..."
              />
              <Button type="submit" size="sm" variant="primary" disabled={asking}>
                <Sparkles className="w-3 h-3" />
                {asking ? 'Analyzing...' : 'Ask AI'}
              </Button>
            </>
          )}
        </form>
      )}

      {/* Chart Canvas + Clean Floating OHLCV HUD */}
      <div className="relative flex-1 w-full min-h-0">
        {activeBar && (
          <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums bg-[#0F131A]/85 px-2.5 py-1 rounded border border-hairline/70">
            <span className="text-ink-muted">
              O <span className="text-ink-primary">{activeBar.open.toFixed(1)}</span>
            </span>
            <span className="text-ink-muted">
              H <span className="text-ink-primary">{activeBar.high.toFixed(1)}</span>
            </span>
            <span className="text-ink-muted">
              L <span className="text-ink-primary">{activeBar.low.toFixed(1)}</span>
            </span>
            <span className="text-ink-muted">
              C{' '}
              <span
                className={
                  activeBar.close >= activeBar.open ? 'text-bull-text' : 'text-bear-text'
                }
              >
                {activeBar.close.toFixed(1)}
              </span>
            </span>
            {activeInd?.ema9 !== undefined && showEma && (
              <span className="text-cobalt">EMA9 {activeInd.ema9.toFixed(1)}</span>
            )}
            {activeInd?.ema21 !== undefined && showEma && (
              <span className="text-amber-text">EMA21 {activeInd.ema21.toFixed(1)}</span>
            )}
            {activeInd?.vwap !== undefined && showVwap && (
              <span className="text-ink-secondary">VWAP {activeInd.vwap.toFixed(1)}</span>
            )}
            {activeInd?.rsi14 !== undefined && (
              <span className="text-ink-muted">RSI {activeInd.rsi14.toFixed(1)}</span>
            )}
          </div>
        )}

        <div ref={containerRef} className="w-full h-full" />

        <div className="pointer-events-none absolute bottom-2 left-3 z-10 text-[10px] text-ink-muted">
          Scroll: pan · Wheel/Pinch: zoom · Drag right price axis: pull/stretch · Double-click axis: reset
        </div>
      </div>
    </section>
  );
}
