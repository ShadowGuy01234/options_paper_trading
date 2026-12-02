export interface CircuitBreakerOptions {
  failureThreshold: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}

export class CircuitBreaker {
  private failures = 0;
  private openUntilMs = 0;

  constructor(private readonly opts: CircuitBreakerOptions) {}

  isOpen(nowMs = Date.now()): boolean {
    return nowMs < this.openUntilMs;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openUntilMs = 0;
  }

  recordFailure(nowMs = Date.now()): number {
    this.failures++;
    if (this.failures >= this.opts.failureThreshold) {
      const exponent = Math.min(4, this.failures - this.opts.failureThreshold);
      const backoff = Math.min(this.opts.maxBackoffMs, this.opts.baseBackoffMs * 2 ** exponent);
      this.openUntilMs = nowMs + backoff;
      return backoff;
    }
    return 0;
  }

  getState(nowMs = Date.now()): { open: boolean; failures: number; openUntilMs: number } {
    return {
      open: this.isOpen(nowMs),
      failures: this.failures,
      openUntilMs: this.openUntilMs
    };
  }
}

export class SingleflightCoalescer {
  private readonly inflight = new Map<string, Promise<unknown>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
    const promise = fn().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }
}
