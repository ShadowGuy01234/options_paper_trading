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

  // Lightweight DB cursor state to avoid loading multi-hundred-MB JSONB sessions into RAM at boot
  private dbPool: pg.Pool | null = null;
  private seqIndex: Array<{ seq: number; recordedAt: string }> = [];
  private seqCursor = 0;
  private generation = 0;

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
    this.generation++;
    this.cursor = 0;
    this.seqCursor = 0;
    if (this.seqIndex.length > 0) {
      const first = this.seqIndex[0]!;
      this.status.currentSeq = 1;
      this.status.currentTimestamp = first.recordedAt;
      return;
    }
    this.status.currentSeq = this.rows.length > 0 ? 1 : 0;
    this.status.currentTimestamp = this.rows[0]
      ? new Date(this.rows[0].recorded_at).toISOString()
      : null;
  }

  loadInMemory(sessionDate: string, rows: ReplayRow[]): void {
    this.generation++;
    this.dbPool = null;
    this.seqIndex = [];
    this.seqCursor = 0;
    this.rows = rows;
    this.cursor = 0;
    this.status.sessionDate = sessionDate;
    this.status.totalSeq = rows.length;
    this.status.currentSeq = rows[0]?.seq ?? 0;
    this.status.currentTimestamp = rows[0] ? new Date(rows[0].recorded_at).toISOString() : null;
  }

  async loadFromDb(pool: pg.Pool, requestedDate?: string): Promise<void> {
    this.generation++;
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

    const indexRes = await pool.query<{ seq: number; recorded_at: Date | string }>(
      `SELECT DISTINCT ON (seq) seq, recorded_at
       FROM replay_snapshots
       WHERE session_date = $1::date
       ORDER BY seq ASC, id ASC`,
      [sessionDate]
    );

    this.rows = [];
    this.cursor = 0;
    this.dbPool = pool;
    this.seqCursor = 0;
    this.seqIndex = indexRes.rows.map((r) => ({
      seq: Number(r.seq),
      recordedAt: new Date(r.recorded_at).toISOString()
    }));

    this.status.sessionDate = sessionDate;
    this.status.totalSeq = this.seqIndex.length;
    this.status.currentSeq = this.seqIndex.length > 0 ? 1 : 0;
    this.status.currentTimestamp = this.seqIndex[0]?.recordedAt ?? null;
  }

  /**
   * Synchronous in-memory batch step (preserved for unit testing).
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

  /**
   * Streams the next replay `seq` batch either from in-memory rows or lazily from Postgres.
   */
  async nextStep(): Promise<TickEnvelope[]> {
    if (this.rows.length > 0) {
      return this.step();
    }
    if (!this.dbPool || !this.status.sessionDate || this.seqIndex.length === 0) {
      return [];
    }
    if (this.seqCursor >= this.seqIndex.length) {
      this.seqCursor = 0;
    }
    const gen = this.generation;
    const sessionDate = this.status.sessionDate;
    const entry = this.seqIndex[this.seqCursor]!;
    this.seqCursor++;

    const res = await this.dbPool.query<ReplayRow>(
      `SELECT seq, recorded_at, payload_type, symbol, payload
       FROM replay_snapshots
       WHERE session_date = $1::date AND seq = $2
       ORDER BY id ASC`,
      [sessionDate, entry.seq]
    );

    if (gen !== this.generation) {
      return [];
    }

    const nowIso = new Date().toISOString();
    this.status.currentSeq = this.seqCursor;
    this.status.currentTimestamp = entry.recordedAt;

    return res.rows.map((row) => ({
      type: row.payload_type,
      symbol: row.symbol,
      mode: 'REPLAY' as const,
      sourceTimestamp: new Date(row.recorded_at).toISOString(),
      ingestedAt: nowIso,
      isStale: false,
      payload: row.payload
    }));
  }
}
