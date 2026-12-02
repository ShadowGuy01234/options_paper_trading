import type pg from 'pg';
import type { ReplayStatus, TickEnvelope, TradingMode } from '@paper-trade/shared';

export interface ReplayRow {
  seq: number;
  recorded_at: Date | string;
  payload_type: 'INDICES' | 'CHAIN' | 'QUOTE' | 'MACRO';
  symbol: string;
  payload: unknown;
}

export class ReplayDriver {
  private status: ReplayStatus = {
    mode: (process.env.DEFAULT_MODE as TradingMode) === 'LIVE' ? 'LIVE' : 'REPLAY',
    isPlaying: true,
    speed: 1,
    sessionDate: null,
    currentSeq: 0,
    totalSeq: 0,
    currentTimestamp: null
  };

  private rows: ReplayRow[] = [];
  private cursor = 0;

  getStatus(): ReplayStatus {
    return { ...this.status };
  }

  setMode(mode: TradingMode): void {
    this.status.mode = mode;
  }

  setPlaying(isPlaying: boolean): void {
    this.status.isPlaying = isPlaying;
  }

  setSpeed(speed: 1 | 5 | 10): void {
    this.status.speed = speed;
  }

  restart(): void {
    this.cursor = 0;
    this.status.currentSeq = this.rows[0]?.seq ?? 0;
    this.status.currentTimestamp = this.rows[0]
      ? new Date(this.rows[0].recorded_at).toISOString()
      : null;
  }

  loadInMemory(sessionDate: string, rows: ReplayRow[]): void {
    this.rows = rows;
    this.cursor = 0;
    this.status.sessionDate = sessionDate;
    this.status.totalSeq = rows.length;
    this.status.currentSeq = rows[0]?.seq ?? 0;
    this.status.currentTimestamp = rows[0] ? new Date(rows[0].recorded_at).toISOString() : null;
  }

  async loadFromDb(pool: pg.Pool, requestedDate?: string): Promise<void> {
    const dateRes = requestedDate
      ? { rows: [{ session_date: requestedDate }] }
      : await pool.query<{ session_date: string }>(
          `SELECT session_date::text AS session_date
           FROM replay_snapshots
           ORDER BY session_date DESC
           LIMIT 1`
        );

    const sessionDate = dateRes.rows[0]?.session_date;
    if (!sessionDate) {
      this.loadInMemory('', []);
      this.status.sessionDate = null;
      return;
    }

    const snapRes = await pool.query<ReplayRow>(
      `SELECT seq, recorded_at, payload_type, symbol, payload
       FROM replay_snapshots
       WHERE session_date = $1::date
       ORDER BY seq ASC, id ASC`,
      [sessionDate]
    );
    this.loadInMemory(sessionDate, snapRes.rows);
  }

  /**
   * Emits all snapshots sharing the next `seq` number (e.g., INDICES + NIFTY CHAIN + BANKNIFTY CHAIN)
   * as normalized TickEnvelopes for deterministic replay advancement.
   */
  step(): TickEnvelope[] {
    if (this.rows.length === 0) return [];
    if (this.cursor >= this.rows.length) {
      this.cursor = 0;
    }

    const targetSeq = this.rows[this.cursor]!.seq;
    const batch: TickEnvelope[] = [];

    while (this.cursor < this.rows.length && this.rows[this.cursor]!.seq === targetSeq) {
      const row = this.rows[this.cursor]!;
      const iso = new Date(row.recorded_at).toISOString();
      this.status.currentSeq = row.seq;
      this.status.currentTimestamp = iso;

      batch.push({
        type: row.payload_type,
        symbol: row.symbol,
        mode: 'REPLAY',
        sourceTimestamp: iso,
        ingestedAt: new Date().toISOString(),
        isStale: false,
        payload: row.payload
      });
      this.cursor++;
    }

    return batch;
  }
}
