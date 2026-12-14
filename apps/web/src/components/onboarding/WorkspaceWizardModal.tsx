import { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Globe2,
  Layers,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  X
} from 'lucide-react';
import { Button } from '../ui/Primitives';

export type ExperiencePreset = 'beginner' | 'options' | 'pro';
export type ChartRangeDefault = '1y' | '3m' | '1m' | '5d' | '1d';

export interface WorkspacePrefs {
  preset: ExperiencePreset;
  defaultSymbol: 'NIFTY 50' | 'NIFTY BANK' | 'NIFTY FIN SERVICE';
  defaultRange: ChartRangeDefault;
  showOptionChain: boolean;
  showPositionsOrders: boolean;
  showAiCopilot: boolean;
  showMacro: boolean;
  showChartExtras: boolean;
}

export const WORKSPACE_PREFS_STORAGE_KEY = 'pt_workspace_prefs_v1';

export const PRESET_CONFIGS: Record<ExperiencePreset, Omit<WorkspacePrefs, 'defaultSymbol' | 'defaultRange'>> = {
  beginner: {
    preset: 'beginner',
    showOptionChain: true,
    showPositionsOrders: true,
    showAiCopilot: false,
    showMacro: false,
    showChartExtras: false
  },
  options: {
    preset: 'options',
    showOptionChain: true,
    showPositionsOrders: true,
    showAiCopilot: true,
    showMacro: false,
    showChartExtras: true
  },
  pro: {
    preset: 'pro',
    showOptionChain: true,
    showPositionsOrders: true,
    showAiCopilot: true,
    showMacro: true,
    showChartExtras: true
  }
};

export const DEFAULT_BEGINNER_PREFS: WorkspacePrefs = {
  ...PRESET_CONFIGS.beginner,
  defaultSymbol: 'NIFTY 50',
  defaultRange: '1y'
};

export function loadWorkspacePrefs(): { prefs: WorkspacePrefs; isConfigured: boolean } {
  try {
    const raw = localStorage.getItem(WORKSPACE_PREFS_STORAGE_KEY);
    if (!raw) return { prefs: DEFAULT_BEGINNER_PREFS, isConfigured: false };
    const parsed = JSON.parse(raw) as Partial<WorkspacePrefs>;
    return {
      prefs: { ...DEFAULT_BEGINNER_PREFS, ...parsed },
      isConfigured: true
    };
  } catch {
    return { prefs: DEFAULT_BEGINNER_PREFS, isConfigured: false };
  }
}

export function saveWorkspacePrefs(prefs: WorkspacePrefs): void {
  try {
    localStorage.setItem(WORKSPACE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

const MODULES: Array<{
  key: keyof Pick<
    WorkspacePrefs,
    'showOptionChain' | 'showPositionsOrders' | 'showAiCopilot' | 'showMacro' | 'showChartExtras'
  >;
  title: string;
  desc: string;
  icon: typeof Layers;
}> = [
  {
    key: 'showOptionChain',
    title: 'Option Chain & Quick Trade',
    desc: 'View Call & Put prices by strike and place virtual paper trades.',
    icon: Layers
  },
  {
    key: 'showPositionsOrders',
    title: 'Positions & Order Book',
    desc: 'Track your open trades, live profit/loss, and executed orders.',
    icon: Activity
  },
  {
    key: 'showAiCopilot',
    title: 'AI Copilot & Alerts',
    desc: 'Get plain-English market briefings, pattern alerts, and Q&A.',
    icon: Sparkles
  },
  {
    key: 'showMacro',
    title: 'Global Macro & Commodities',
    desc: 'Watch Gift Nifty, S&P 500, Crude Oil, Gold, and USD/INR.',
    icon: Globe2
  },
  {
    key: 'showChartExtras',
    title: 'Advanced Chart Tools',
    desc: 'Show drawing tools, technical indicators (EMA/BB/VWAP), and OI shifts.',
    icon: SlidersHorizontal
  }
];

export function WorkspaceWizardModal({
  open,
  initialPrefs,
  onClose,
  onApply
}: {
  open: boolean;
  initialPrefs: WorkspacePrefs;
  onClose: () => void;
  onApply: (prefs: WorkspacePrefs) => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [draft, setDraft] = useState<WorkspacePrefs>(initialPrefs);

  useEffect(() => {
    if (open) {
      setDraft(initialPrefs);
      setStep(1);
    }
  }, [open, initialPrefs]);

  if (!open) return null;

  const applyPreset = (preset: ExperiencePreset) => {
    setDraft((prev) => ({
      ...prev,
      ...PRESET_CONFIGS[preset]
    }));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-surface border border-hairline rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-hairline flex items-center justify-between bg-canvas/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-cobalt/15 text-cobalt flex items-center justify-center">
              <Wand2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink-primary">
                Customize Your Trading Workspace
              </h2>
              <p className="text-xs text-ink-secondary">
                Step {step} of 2 · Show only what you need, change anytime
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-elevated"
            aria-label="Close wizard"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {step === 1 ? (
            <>
              <div className="space-y-2.5">
                <label className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                  1. Choose a starting layout
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        id: 'beginner',
                        title: 'Beginner (Clean)',
                        desc: 'Simple chart + Option Chain + Orders. Hides advanced clutter.'
                      },
                      {
                        id: 'options',
                        title: 'Options Trader',
                        desc: 'Adds AI Copilot, indicators, and OI shift overlays.'
                      },
                      {
                        id: 'pro',
                        title: 'Full Terminal',
                        desc: 'All tools, Global Macro, drawing rail, and deep dock tabs.'
                      }
                    ] as const
                  ).map((item) => {
                    const active = draft.preset === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => applyPreset(item.id)}
                        className={`text-left p-3.5 rounded-lg border transition-all ${
                          active
                            ? 'border-cobalt bg-cobalt/10 ring-1 ring-cobalt/40'
                            : 'border-hairline bg-canvas hover:border-ink-muted/50'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-semibold text-ink-primary">{item.title}</span>
                          {active && (
                            <span className="w-4 h-4 rounded-full bg-cobalt text-white flex items-center justify-center">
                              <Check className="w-2.5 h-2.5" />
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-ink-secondary leading-relaxed">{item.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                    2. Default Index
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'NIFTY 50', label: 'NIFTY 50' },
                        { id: 'NIFTY BANK', label: 'BANKNIFTY' },
                        { id: 'NIFTY FIN SERVICE', label: 'FINNIFTY' }
                      ] as const
                    ).map((sym) => (
                      <button
                        key={sym.id}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, defaultSymbol: sym.id }))}
                        className={`px-2.5 py-2 rounded-md border text-xs font-medium transition-colors ${
                          draft.defaultSymbol === sym.id
                            ? 'border-cobalt bg-cobalt text-white'
                            : 'border-hairline bg-canvas text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        {sym.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                    3. Default Chart History
                  </label>
                  <div className="grid grid-cols-5 gap-1.5">
                    {(
                      [
                        { id: '1y', label: '52W+' },
                        { id: '3m', label: '3M' },
                        { id: '1m', label: '1M' },
                        { id: '5d', label: '5D' },
                        { id: '1d', label: '1D' }
                      ] as const
                    ).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, defaultRange: r.id }))}
                        className={`px-2 py-2 rounded-md border text-xs font-mono font-medium transition-colors ${
                          draft.defaultRange === r.id
                            ? 'border-cobalt bg-cobalt text-white'
                            : 'border-hairline bg-canvas text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                  Select the panels &amp; tools you want to see
                </label>
                <span className="text-[11px] text-ink-muted flex items-center gap-1">
                  <BarChart3 className="w-3.5 h-3.5 text-bull-text" /> Price Chart is always visible
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {MODULES.map((mod) => {
                  const Icon = mod.icon;
                  const checked = draft[mod.key];
                  return (
                    <button
                      key={mod.key}
                      type="button"
                      onClick={() => setDraft((p) => ({ ...p, [mod.key]: !p[mod.key] }))}
                      className={`flex items-start gap-3 p-3.5 rounded-lg border text-left transition-all ${
                        checked
                          ? 'border-cobalt bg-cobalt/8'
                          : 'border-hairline bg-canvas hover:border-ink-muted/40'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 ${
                          checked ? 'bg-cobalt text-white' : 'bg-elevated text-ink-muted'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-ink-primary">{mod.title}</span>
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                              checked
                                ? 'bg-cobalt border-cobalt text-white'
                                : 'border-hairline bg-surface'
                            }`}
                          >
                            {checked && <Check className="w-2.5 h-2.5" />}
                          </span>
                        </div>
                        <p className="text-[11px] text-ink-secondary mt-0.5 leading-snug">{mod.desc}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-hairline bg-canvas/60 flex items-center justify-between gap-3">
          {step === 1 ? (
            <button
              type="button"
              onClick={() => onApply(DEFAULT_BEGINNER_PREFS)}
              className="text-xs text-ink-secondary hover:text-ink-primary"
            >
              Skip (Use Beginner View)
            </button>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setStep(1)}>
              <ChevronLeft className="w-3.5 h-3.5" /> Back
            </Button>
          )}

          <div className="flex items-center gap-2">
            {step === 1 ? (
              <Button variant="primary" size="sm" onClick={() => setStep(2)}>
                Choose Modules <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={() => onApply(draft)}>
                <Check className="w-3.5 h-3.5" /> Apply Workspace
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
