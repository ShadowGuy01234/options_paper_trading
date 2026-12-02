import type { MacroAsset, MacroSnapshot } from '@paper-trade/shared';
import { Badge, Drawer } from '../ui/Primitives';

const CATEGORY_LABELS: Record<MacroAsset['category'], string> = {
  GIFT_NIFTY: 'India Overnight Benchmark',
  US_INDEX: 'US Equities',
  ASIA_INDEX: 'Asia Markets',
  EU_INDEX: 'Europe',
  COMMODITY: 'Commodities',
  FX_RATE: 'FX & Rates'
};

export function MacroDrawer({
  open,
  onClose,
  macro
}: {
  open: boolean;
  onClose: () => void;
  macro?: MacroSnapshot;
}) {
  const assets = macro?.assets ?? [];
  const groups = (Object.keys(CATEGORY_LABELS) as Array<MacroAsset['category']>)
    .map((cat) => ({
      cat,
      label: CATEGORY_LABELS[cat],
      items: assets.filter((a) => a.category === cat)
    }))
    .filter((g) => g.items.length > 0);

  return (
    <Drawer open={open} onClose={onClose} title="Global Macro & Commodities" widthClass="w-[420px]">
      {groups.length === 0 ? (
        <p className="text-sm text-ink-secondary">
          Global macro feed is warming up. Updates refresh every 45 seconds.
        </p>
      ) : (
        <div className="space-y-6">
          <div className="flex items-center justify-between text-xs text-ink-muted">
            <span>Fed directly into AI Co-Pilot context</span>
            <Badge tone={macro?.isStale ? 'amber' : 'bull'}>
              {macro?.isStale ? 'Stale' : 'Live'}
            </Badge>
          </div>
          {groups.map((g) => (
            <section key={g.cat} className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wider text-ink-muted">
                {g.label}
              </h3>
              <div className="border border-hairline rounded-md divide-y divide-hairline bg-canvas">
                {g.items.map((item) => (
                  <div
                    key={item.ticker}
                    className="px-3.5 py-2.5 flex items-center justify-between text-sm"
                  >
                    <div>
                      <div className="font-medium text-ink-primary">{item.label}</div>
                      <div className="text-[11px] font-mono text-ink-muted">{item.ticker}</div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="font-medium text-ink-primary">{item.price.toFixed(2)}</div>
                      <div
                        className={`text-xs ${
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
            </section>
          ))}
        </div>
      )}
    </Drawer>
  );
}
