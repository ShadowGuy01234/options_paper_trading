import { useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import { Badge, Button, Drawer } from '../ui/Primitives';

export interface AiAlertItem {
  id: string;
  symbol: string;
  timeframe: string;
  patternName: string;
  direction: string;
  candleTs: number;
  summary: string;
  createdAt: string;
}

export function CopilotDrawer({
  open,
  onClose,
  symbol,
  briefingText,
  onRefreshBriefing,
  alerts,
  rangeResult,
  onSendChat
}: {
  open: boolean;
  onClose: () => void;
  symbol: string;
  briefingText: string;
  onRefreshBriefing: () => Promise<void>;
  alerts: AiAlertItem[];
  rangeResult: { label: string; text: string } | null;
  onSendChat: (msg: string) => Promise<string>;
}) {
  const [tab, setTab] = useState<'BRIEFING' | 'ALERTS' | 'RANGE' | 'CHAT'>('BRIEFING');
  const [loadingBriefing, setLoadingBriefing] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'ai'; text: string }>>([]);
  const [sending, setSending] = useState(false);

  const handleRefresh = async () => {
    setLoadingBriefing(true);
    try {
      await onRefreshBriefing();
    } finally {
      setLoadingBriefing(false);
    }
  };

  const handleChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = chatInput.trim();
    if (!q) return;
    setChatInput('');
    setChatHistory((prev) => [...prev, { role: 'user', text: q }]);
    setSending(true);
    try {
      const answer = await onSendChat(q);
      setChatHistory((prev) => [...prev, { role: 'ai', text: answer }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} title={`AI Co-Pilot — ${symbol}`} widthClass="w-[420px]">
      <div className="flex flex-col h-full gap-4">
        <div className="grid grid-cols-4 gap-1 bg-canvas p-1 rounded border border-hairline text-xs shrink-0">
          {(
            [
              ['BRIEFING', 'Briefing'],
              ['ALERTS', `5m (${alerts.length})`],
              ['RANGE', 'Range'],
              ['CHAT', 'Chat']
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`py-1.5 rounded font-medium ${
                tab === id
                  ? 'bg-elevated text-ink-primary'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto space-y-3">
          {tab === 'BRIEFING' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-ink-muted">
                  Includes Option Chain + Gift Nifty + Global Macro
                </span>
                <Button size="sm" variant="secondary" onClick={() => void handleRefresh()} disabled={loadingBriefing}>
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingBriefing ? 'animate-spin' : ''}`} />
                  Refresh
                </Button>
              </div>
              <div className="p-3.5 rounded-md bg-canvas border border-hairline text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                {briefingText || 'Click Refresh to generate a live macro + option-chain briefing.'}
              </div>
            </div>
          )}

          {tab === 'ALERTS' && (
            <div className="space-y-2.5">
              {alerts.length === 0 ? (
                <p className="text-xs text-ink-muted py-6 text-center">
                  No pinned 5m candlestick pattern alerts yet.
                </p>
              ) : (
                alerts.map((a) => (
                  <div key={a.id} className="p-3 rounded-md bg-canvas border border-hairline space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Badge tone={a.direction === 'BEARISH' ? 'bear' : 'bull'}>
                        {a.timeframe} · {a.patternName}
                      </Badge>
                      <span className="text-[11px] font-mono text-ink-muted">
                        {new Date(a.candleTs * 1000).toISOString().slice(11, 16)}
                      </span>
                    </div>
                    <p className="text-xs text-ink-secondary leading-relaxed">{a.summary}</p>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'RANGE' && (
            <div className="space-y-3">
              {!rangeResult ? (
                <p className="text-xs text-ink-muted py-6 text-center">
                  Toggle <strong>Select Range</strong> above the chart, click start &amp; end bars,
                  and ask any question about that window.
                </p>
              ) : (
                <div className="p-3.5 rounded-md bg-canvas border border-hairline space-y-2">
                  <Badge tone="cobalt">{rangeResult.label}</Badge>
                  <p className="text-xs text-ink-secondary whitespace-pre-line leading-relaxed">
                    {rangeResult.text}
                  </p>
                </div>
              )}
            </div>
          )}

          {tab === 'CHAT' && (
            <div className="flex flex-col h-full gap-3">
              <div className="flex-1 space-y-2.5 overflow-y-auto">
                {chatHistory.length === 0 && (
                  <p className="text-xs text-ink-muted py-6 text-center">
                    Ask about option breakeven jumps, IV crush, Gift Nifty bias, or open positions.
                  </p>
                )}
                {chatHistory.map((m, idx) => (
                  <div
                    key={idx}
                    className={`p-3 rounded-md text-xs leading-relaxed whitespace-pre-line ${
                      m.role === 'user'
                        ? 'bg-elevated text-ink-primary ml-6'
                        : 'bg-canvas border border-hairline text-ink-secondary mr-4'
                    }`}
                  >
                    {m.text}
                  </div>
                ))}
              </div>
              <form onSubmit={handleChat} className="flex gap-2 pt-2 border-t border-hairline">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Ask AI Co-Pilot..."
                  className="flex-1 h-9 px-3 rounded bg-canvas border border-hairline text-xs text-ink-primary"
                />
                <Button type="submit" size="sm" variant="primary" disabled={sending}>
                  <Send className="w-3.5 h-3.5" />
                </Button>
              </form>
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}
