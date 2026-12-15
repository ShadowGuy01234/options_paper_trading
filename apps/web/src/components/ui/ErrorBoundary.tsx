import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

/**
 * Catches unexpected render/lifecycle errors so a single widget failure
 * never blanks out the entire trading desk.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected UI error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[StrikeLab ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas text-ink-primary flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface border border-hairline rounded-lg p-6 space-y-4 shadow-sm">
            <h2 className="text-base font-semibold">Workspace encountered an error</h2>
            <p className="text-xs font-mono text-ink-secondary break-words">{this.state.message}</p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="px-3 py-1.5 rounded bg-cobalt text-white text-xs font-medium hover:opacity-90"
              >
                Recover View
              </button>
              <button
                onClick={() => window.location.reload()}
                className="px-3 py-1.5 rounded bg-elevated border border-hairline text-xs font-medium text-ink-primary hover:bg-canvas"
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
