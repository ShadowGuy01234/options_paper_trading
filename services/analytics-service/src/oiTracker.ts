import type { OiShiftKind, OiShiftSignal, OptionChainAnalytics } from '@paper-trade/shared';

interface StrikeOiState {
  ceOi: number;
  peOi: number;
  ceChg: number;
  peChg: number;
}

interface ChainSnapshotPoint {
  ts: number;
  spot: number;
  atm: number;
  strikes: Map<number, StrikeOiState>;
  topPutStrikes: Set<number>;
  topCallStrikes: Set<number>;
}

function toIndexSymbol(chainSymbol: string): string {
  const upper = chainSymbol.toUpperCase();
  if (upper === 'BANKNIFTY') return 'NIFTY BANK';
  if (upper === 'FINNIFTY') return 'NIFTY FIN SERVICE';
  return 'NIFTY 50';
}

function fmtK(v: number): string {
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(0)}k`;
  return `${sign}${Math.round(abs)}`;
}

/**
 * Tracks rolling per-strike Call/Put Open Interest dynamics and emits
 * movement-triggered signals when writers unwind, build, or flip a floor <-> ceiling.
 */
export class OiMovementTracker {
  private readonly historyBySymbol = new Map<string, ChainSnapshotPoint[]>();
  private readonly cooldownMap = new Map<string, number>();
  private readonly signalsBySymbol = new Map<string, OiShiftSignal[]>();

  private readonly maxHistoryPoints = 24;
  private readonly maxStoredSignals = 40;
  private readonly cooldownSec = 240; // 4 minutes per strike/signal-type

  reset(symbol?: string): void {
    if (symbol) {
      const u = symbol.toUpperCase();
      this.historyBySymbol.delete(u);
      this.signalsBySymbol.delete(u);
      const prefix = `${u}:`;
      for (const k of this.cooldownMap.keys()) {
        if (k.startsWith(prefix)) this.cooldownMap.delete(k);
      }
    } else {
      this.historyBySymbol.clear();
      this.cooldownMap.clear();
      this.signalsBySymbol.clear();
    }
  }

  getSignals(symbol: string): OiShiftSignal[] {
    return this.signalsBySymbol.get(symbol.toUpperCase()) ?? [];
  }

  evaluate(chain: OptionChainAnalytics, overrideTsSec?: number): OiShiftSignal[] {
    const symbol = chain.symbol.toUpperCase();
    const ts =
      overrideTsSec ?? (Math.floor(Date.parse(chain.sourceTimestamp) / 1000) || Math.floor(Date.now() / 1000));

    const currentStrikes = new Map<number, StrikeOiState>();
    for (const row of chain.rows) {
      currentStrikes.set(row.strike, {
        ceOi: row.ce?.openInterest ?? 0,
        peOi: row.pe?.openInterest ?? 0,
        ceChg: row.ce?.changeInOpenInterest ?? 0,
        peChg: row.pe?.changeInOpenInterest ?? 0
      });
    }

    const currentPoint: ChainSnapshotPoint = {
      ts,
      spot: chain.spotPrice,
      atm: chain.atmStrike,
      strikes: currentStrikes,
      topPutStrikes: new Set(chain.topPutWalls.map((w) => w.strike)),
      topCallStrikes: new Set(chain.topCallWalls.map((w) => w.strike))
    };

    const hist = this.historyBySymbol.get(symbol) ?? [];
    if (hist.length === 0) {
      hist.push(currentPoint);
      this.historyBySymbol.set(symbol, hist);
      return [];
    }

    // Ignore duplicate timestamp snapshots if spot/OI didn't advance
    const latestHist = hist[hist.length - 1]!;
    if (ts < latestHist.ts) {
      // Session restarted (e.g. Replay RESTART): reset rolling history cleanly
      this.reset(symbol);
      this.historyBySymbol.set(symbol, [currentPoint]);
      return [];
    }

    // Pick baseline ~3-5 minutes earlier if available, else the immediate prior snapshot
    let baseline = hist[0]!;
    for (let i = hist.length - 1; i >= 0; i--) {
      const candidate = hist[i]!;
      baseline = candidate;
      if (ts - candidate.ts >= 180) break;
    }

    // Focus on active strikes (ATM +/- 6 rows or key walls)
    const atmIdx = chain.rows.findIndex((r) => r.strike === chain.atmStrike);
    const activeRows =
      atmIdx >= 0
        ? chain.rows.slice(Math.max(0, atmIdx - 6), Math.min(chain.rows.length, atmIdx + 7))
        : chain.rows;

    const emitted: OiShiftSignal[] = [];

    const tryEmit = (
      strike: number,
      kind: OiShiftKind,
      direction: 'BULLISH' | 'BEARISH',
      cur: StrikeOiState,
      ceOiDelta: number,
      peOiDelta: number,
      severity: 'MEDIUM' | 'HIGH',
      summary: string
    ) => {
      const cdKey = `${symbol}:${strike}:${kind}`;
      const lastCd = this.cooldownMap.get(cdKey);
      if (lastCd !== undefined && Math.abs(ts - lastCd) < this.cooldownSec) {
        return;
      }
      this.cooldownMap.set(cdKey, ts);
      const sig: OiShiftSignal = {
        id: `${symbol}:${strike}:${kind}:${ts}`,
        symbol,
        indexSymbol: toIndexSymbol(symbol),
        ts,
        strike,
        spotPrice: chain.spotPrice,
        kind,
        direction,
        ceOi: cur.ceOi,
        peOi: cur.peOi,
        ceOiDelta,
        peOiDelta,
        ceChgOiIntraday: cur.ceChg,
        peChgOiIntraday: cur.peChg,
        severity,
        summary
      };
      emitted.push(sig);
    };

    for (const row of activeRows) {
      const prev = baseline.strikes.get(row.strike);
      const cur = currentStrikes.get(row.strike);
      if (!prev || !cur) continue;

      const ceDelta = cur.ceOi - prev.ceOi;
      const peDelta = cur.peOi - prev.peOi;
      const prevGap = prev.peOi - prev.ceOi; // >0 means Put floor dominance
      const curGap = cur.peOi - cur.ceOi;
      const minFlipDrop = Math.max(40_000, prev.peOi * 0.05);
      const minFlipBuild = Math.max(40_000, prev.ceOi * 0.05);
      const minUnwind = Math.max(60_000, Math.max(prev.peOi, prev.ceOi) * 0.08);
      const minSurge = Math.max(100_000, Math.max(prev.peOi, prev.ceOi) * 0.14);

      const wasPutFloor = prevGap > 0 || baseline.topPutStrikes.has(row.strike);
      const wasCallCeiling = prevGap < 0 || baseline.topCallStrikes.has(row.strike);

      // 1. Classic Floor -> Ceiling flip (Put support unwinds + Call resistance takes over)
      if (wasPutFloor && curGap <= 0 && peDelta <= -minFlipDrop && ceDelta >= minFlipBuild) {
        tryEmit(
          row.strike,
          'FLOOR_TO_CEILING',
          'BEARISH',
          cur,
          ceDelta,
          peDelta,
          'HIGH',
          `${row.strike} Floor→Ceiling flip: PE ${fmtK(peDelta)} unwinding while CE ${fmtK(ceDelta)} writers stacked (${fmtK(cur.ceOi)} CE vs ${fmtK(cur.peOi)} PE).`
        );
        continue;
      }

      // 2. Bullish Ceiling -> Floor flip (Call writers cover + Put writers establish floor)
      if (
        wasCallCeiling &&
        curGap >= 0 &&
        ceDelta <= -Math.max(40_000, prev.ceOi * 0.05) &&
        peDelta >= Math.max(40_000, prev.peOi * 0.05)
      ) {
        tryEmit(
          row.strike,
          'CEILING_TO_FLOOR',
          'BULLISH',
          cur,
          ceDelta,
          peDelta,
          'HIGH',
          `${row.strike} Ceiling→Floor flip: CE ${fmtK(ceDelta)} short covering as PE ${fmtK(peDelta)} floor built (${fmtK(cur.peOi)} PE vs ${fmtK(cur.ceOi)} CE).`
        );
        continue;
      }

      // 3. Sharp Put Unwinding (Put support cracking)
      const isNearSpot = Math.abs(row.strike - chain.spotPrice) <= (symbol === 'BANKNIFTY' ? 400 : 200);
      if ((baseline.topPutStrikes.has(row.strike) || isNearSpot) && peDelta <= -minUnwind) {
        tryEmit(
          row.strike,
          'PUT_UNWINDING',
          'BEARISH',
          cur,
          ceDelta,
          peDelta,
          Math.abs(peDelta) >= prev.peOi * 0.14 ? 'HIGH' : 'MEDIUM',
          `Put unwinding at ${row.strike}: PE OI dropped ${fmtK(peDelta)} (intraday chg ${fmtK(cur.peChg)}). Support weakening.`
        );
        continue;
      }

      // 4. Sharp Call Short Covering (Call resistance breaking)
      if ((baseline.topCallStrikes.has(row.strike) || isNearSpot) && ceDelta <= -minUnwind) {
        tryEmit(
          row.strike,
          'CALL_SHORT_COVERING',
          'BULLISH',
          cur,
          ceDelta,
          peDelta,
          Math.abs(ceDelta) >= prev.ceOi * 0.14 ? 'HIGH' : 'MEDIUM',
          `Call short covering at ${row.strike}: CE OI fell ${fmtK(ceDelta)} (intraday chg ${fmtK(cur.ceChg)}). Upside squeeze active.`
        );
        continue;
      }

      // 5. Heavy single-window Call or Put writer surge near ATM
      if (isNearSpot && ceDelta >= minSurge && ceDelta > peDelta * 1.6) {
        tryEmit(
          row.strike,
          'HEAVY_CALL_BUILDUP',
          'BEARISH',
          cur,
          ceDelta,
          peDelta,
          'MEDIUM',
          `Heavy Call writing at ${row.strike}: CE OI surged ${fmtK(ceDelta)} forming overhead resistance.`
        );
      } else if (isNearSpot && peDelta >= minSurge && peDelta > ceDelta * 1.6) {
        tryEmit(
          row.strike,
          'HEAVY_PUT_BUILDUP',
          'BULLISH',
          cur,
          ceDelta,
          peDelta,
          'MEDIUM',
          `Heavy Put writing at ${row.strike}: PE OI surged ${fmtK(peDelta)} defending support floor.`
        );
      }
    }

    hist.push(currentPoint);
    if (hist.length > this.maxHistoryPoints) hist.shift();
    this.historyBySymbol.set(symbol, hist);

    if (emitted.length > 0) {
      const existing = this.signalsBySymbol.get(symbol) ?? [];
      const updated = [...existing, ...emitted].slice(-this.maxStoredSignals);
      this.signalsBySymbol.set(symbol, updated);
    }

    return emitted;
  }
}
