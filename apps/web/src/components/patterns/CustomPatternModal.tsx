import { useState } from 'react';
import type { BasePatternName, CreatePatternInput, PatternConfig, Timeframe } from '@paper-trade/shared';
import { Trash2 } from 'lucide-react';
import { Badge, Button, Modal } from '../ui/Primitives';

const BASE_PATTERNS: BasePatternName[] = [
  'BULLISH_PINBAR_HAMMER',
  'BEARISH_SHOOTING_STAR',
  'BULLISH_ENGULFING',
  'BEARISH_ENGULFING',
  'INSIDE_BAR',
  'NR7',
  'MORNING_STAR',
  'EVENING_STAR',
  'DOJI',
  'DRAGONFLY_DOJI',
  'GRAVESTONE_DOJI'
];

export function CustomPatternModal({
  open,
  onClose,
  patterns,
  onSave,
  onDelete
}: {
  open: boolean;
  onClose: () => void;
  patterns: PatternConfig[];
  onSave: (input: CreatePatternInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [basePattern, setBasePattern] = useState<BasePatternName>('BULLISH_PINBAR_HAMMER');
  const [tf, setTf] = useState<Timeframe>('5m');
  const [minWickToBody, setMinWickToBody] = useState('2.0');
  const [minVolRatio, setMinVolRatio] = useState('1.2');
  const [trendFilter, setTrendFilter] = useState<'ANY' | 'ABOVE_EMA21' | 'BELOW_EMA21'>('ANY');
  const [requireVwap, setRequireVwap] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        basePattern,
        isPinned: true,
        enabled: true,
        timeframes: [tf],
        rules: {
          minWickToBody: Number(minWickToBody) || undefined,
          minVolumeRatioVs20SMA: Number(minVolRatio) || undefined,
          trendFilter,
          requireConfluence: requireVwap ? ['VWAP'] : undefined
        }
      });
      setName('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Favorite & Custom Candlestick Patterns" maxWidth="max-w-2xl">
      <div className="space-y-6">
        <form onSubmit={handleSubmit} className="space-y-4 p-4 rounded-md bg-canvas border border-hairline">
          <div className="text-xs font-medium uppercase tracking-wider text-ink-muted">
            Add Custom Pattern Rule
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Rule name (e.g., VWAP Pinbar)"
              className="sm:col-span-2 h-10 px-3 rounded bg-surface border border-hairline text-sm text-ink-primary placeholder:text-ink-muted"
            />
            <select
              value={tf}
              onChange={(e) => setTf(e.target.value as Timeframe)}
              className="h-10 px-3 rounded bg-surface border border-hairline text-sm text-ink-primary"
            >
              <option value="1m">1m</option>
              <option value="5m">5m</option>
              <option value="15m">15m</option>
              <option value="1h">1h</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              value={basePattern}
              onChange={(e) => setBasePattern(e.target.value as BasePatternName)}
              className="h-10 px-3 rounded bg-surface border border-hairline text-sm text-ink-primary"
            >
              {BASE_PATTERNS.map((bp) => (
                <option key={bp} value={bp}>
                  {bp}
                </option>
              ))}
            </select>

            <input
              type="number"
              step="0.1"
              value={minWickToBody}
              onChange={(e) => setMinWickToBody(e.target.value)}
              placeholder="Min wick/body"
              className="h-10 px-3 rounded bg-surface border border-hairline text-sm font-mono text-ink-primary"
              title="Minimum wick-to-body ratio"
            />

            <input
              type="number"
              step="0.1"
              value={minVolRatio}
              onChange={(e) => setMinVolRatio(e.target.value)}
              placeholder="Min vol vs 20SMA"
              className="h-10 px-3 rounded bg-surface border border-hairline text-sm font-mono text-ink-primary"
              title="Minimum volume ratio vs 20-bar average"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4 text-xs text-ink-secondary">
              <select
                value={trendFilter}
                onChange={(e) => setTrendFilter(e.target.value as typeof trendFilter)}
                className="h-8 px-2.5 rounded bg-surface border border-hairline text-xs text-ink-primary"
              >
                <option value="ANY">Trend: Any</option>
                <option value="ABOVE_EMA21">Above EMA 21</option>
                <option value="BELOW_EMA21">Below EMA 21</option>
              </select>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireVwap}
                  onChange={(e) => setRequireVwap(e.target.checked)}
                  className="accent-cobalt"
                />
                Require near VWAP
              </label>
            </div>

            <Button type="submit" variant="primary" size="sm" disabled={saving || !name.trim()}>
              {saving ? 'Saving...' : 'Pin Pattern Rule'}
            </Button>
          </div>
        </form>

        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wider text-ink-muted">
            Active Scanners ({patterns.length})
          </div>
          <div className="border border-hairline rounded-md divide-y divide-hairline bg-canvas">
            {patterns.map((p) => (
              <div key={p.id} className="px-4 py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-ink-primary">{p.name}</span>
                    {p.isPinned && <Badge tone="cobalt">Pinned</Badge>}
                    {p.timeframes.map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </div>
                  <div className="text-xs font-mono text-ink-muted mt-0.5">{p.basePattern}</div>
                </div>
                <button
                  onClick={() => void onDelete(p.id)}
                  className="p-1.5 rounded text-ink-muted hover:text-bear-text hover:bg-elevated"
                  title="Remove pattern rule"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
