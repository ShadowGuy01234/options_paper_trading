import { useEffect, useRef, useState } from 'react';
import {
  ColorType,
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
import { Crosshair, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Badge, Button } from '../ui/Primitives';

export interface ChartPatternMarker {
  ts: number;
  name: string;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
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

  const [showEma, setShowEma] = useState(true);
  const [showVwap, setShowVwap] = useState(true);
  const [rangeMode, setRangeMode] = useState(false);
  const [rangeStart, setRangeStart] = useState<number | null>(null);
  const [rangeEnd, setRangeEnd] = useState<number | null>(null);
  const [rangeQuestion, setRangeQuestion] = useState('Explain price action & key risks in this range');
  const [asking, setAsking] = useState(false);

  const rangeModeRef = useRef(rangeMode);
  const rangeStartRef = useRef(rangeStart);
  rangeModeRef.current = rangeMode;
  rangeStartRef.current = rangeStart;

  // Initialize chart once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#12151B' },
        textColor: '#949BA6',
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 11
      },
      grid: {
        vertLines: { color: '#1B2029' },
        horzLines: { color: '#1B2029' }
      },
      rightPriceScale: {
        borderColor: '#1E242E'
      },
      timeScale: {
        borderColor: '#1E242E',
        timeVisible: true,
        secondsVisible: false
      },
      crosshair: {
        vertLine: { color: '#3B82F6', labelBackgroundColor: '#191E26' },
        horzLine: { color: '#3B82F6', labelBackgroundColor: '#191E26' }
      }
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderUpColor: '#16A34A',
      borderDownColor: '#DC2626',
      wickUpColor: '#22C55E',
      wickDownColor: '#EF4444'
    });

    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: ''
    });
    volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    const ema9 = chart.addLineSeries({ color: '#3B82F6', lineWidth: 1, priceLineVisible: false });
    const ema21 = chart.addLineSeries({ color: '#F59E0B', lineWidth: 1, priceLineVisible: false });
    const vwap = chart.addLineSeries({
      color: '#949BA6',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      priceLineVisible: false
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
    };
  }, []);

  // Push candle, indicator, and pattern markers
  useEffect(() => {
    const cs = candleSeriesRef.current;
    const vs = volSeriesRef.current;
    const e9 = ema9Ref.current;
    const e21 = ema21Ref.current;
    const vw = vwapRef.current;
    if (!cs || !vs || !e9 || !e21 || !vw) return;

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
        color: c.close >= c.open ? 'rgba(22, 163, 74, 0.28)' : 'rgba(220, 38, 38, 0.28)'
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

    const markers: SeriesMarker<Time>[] = patternMarkers.map((m) => ({
      time: m.ts as UTCTimestamp,
      position: m.direction === 'BEARISH' ? 'aboveBar' : 'belowBar',
      color: m.direction === 'BEARISH' ? '#EF4444' : m.direction === 'BULLISH' ? '#22C55E' : '#3B82F6',
      shape: m.direction === 'BEARISH' ? 'arrowDown' : 'arrowUp',
      text: m.name.slice(0, 14)
    }));

    if (rangeStart !== null) {
      markers.push({
        time: rangeStart as UTCTimestamp,
        position: 'aboveBar',
        color: '#3B82F6',
        shape: 'circle',
        text: 'START'
      });
    }
    if (rangeEnd !== null) {
      markers.push({
        time: rangeEnd as UTCTimestamp,
        position: 'aboveBar',
        color: '#3B82F6',
        shape: 'circle',
        text: 'END'
      });
    }
    markers.sort((a, b) => Number(a.time) - Number(b.time));
    cs.setMarkers(markers);
  }, [candles, indicators, patternMarkers, showEma, showVwap, rangeStart, rangeEnd]);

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
      priceLinesRef.current.push(
        cs.createPriceLine({
          price: activeBreakeven.nearestExpiryBreakeven,
          color: '#3B82F6',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `Expiry BE (${activeBreakeven.expiryJumpPoints ?? 0 > 0 ? '+' : ''}${activeBreakeven.expiryJumpPoints})`
        })
      );
    }
    if (
      activeBreakeven.nearestHorizonBreakeven !== null &&
      activeBreakeven.nearestHorizonBreakeven !== activeBreakeven.nearestExpiryBreakeven
    ) {
      priceLinesRef.current.push(
        cs.createPriceLine({
          price: activeBreakeven.nearestHorizonBreakeven,
          color: '#D97706',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `2h BE (${activeBreakeven.horizonJumpPoints ?? 0 > 0 ? '+' : ''}${activeBreakeven.horizonJumpPoints})`
        })
      );
    }
  }, [activeBreakeven]);

  const lastInd = indicators[indicators.length - 1];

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
    <section className="bg-surface border border-hairline rounded-lg flex flex-col overflow-hidden h-[430px] lg:h-[460px]">
      {/* Minimalist Toolbar */}
      <div className="px-4 py-2.5 border-b border-hairline flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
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

          <div className="hidden sm:flex items-center gap-2 text-[11px] font-mono tabular-nums text-ink-muted">
            {lastInd?.rsi14 !== undefined && <span>RSI {lastInd.rsi14.toFixed(1)}</span>}
            {lastInd?.atr14 !== undefined && <span>ATR {lastInd.atr14.toFixed(1)}</span>}
            {lastInd?.vwap !== undefined && <span>VWAP {lastInd.vwap.toFixed(1)}</span>}
          </div>
        </div>

        <div className="flex items-center gap-2">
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
            {rangeMode ? 'Selecting Range' : 'Select Range'}
          </Button>
          <Button size="sm" variant="secondary" onClick={onOpenPatternStudio}>
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Patterns
          </Button>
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
                : `${new Date(rangeStart * 1000).toISOString().slice(11, 16)} → ${new Date(rangeEnd * 1000).toISOString().slice(11, 16)}`}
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

      {/* Lightweight Charts Canvas */}
      <div ref={containerRef} className="flex-1 w-full min-h-0" />
    </section>
  );
}
