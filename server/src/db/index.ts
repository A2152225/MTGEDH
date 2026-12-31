import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { debug, debugWarn, debugError } from "../utils/debug.js";
import { games } from '../socket/socket.js';
import { isGameRestoring } from '../gameRestoreState.js';
import { registerSqliteCloserForTests } from './sqliteTestHandleRegistry.js';

type DB = Database.Database;

let db: DB | null = null;

// Historical default was process.cwd()-relative, which means the DB location varies
// depending on where the server process was launched from.
// We keep that behavior for backwards compatibility, but allow overrides via env.
const LEGACY_DATA_DIR = path.join(process.cwd(), 'server', 'data');
const LEGACY_DB_FILE = path.join(LEGACY_DATA_DIR, 'mtgedh.sqlite');

function resolveDbFile(): string {
  const configured = (process.env.SQLITE_FILE || process.env.SQLITE_PATH || '').trim();
  if (!configured) return LEGACY_DB_FILE;
  if (configured === ':memory:') return configured;
  // If relative, resolve from current working directory.
  return path.isAbsolute(configured)
    ? configured
    : path.resolve(process.cwd(), configured);
}

export async function initDb(): Promise<void> {
  if (db) return;

  const dbFile = resolveDbFile();
  if (dbFile !== ':memory:') {
    const dir = path.dirname(dbFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  // Open database
  db = new Database(dbFile);
  registerSqliteCloserForTests(closeDbForTests);
  // Pragmas for WAL and durability
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  // Schema: minimal games + events for event-sourced replay
  db.exec(`
    CREATE TABLE IF NOT EXISTS games (
      game_id TEXT PRIMARY KEY,
      format TEXT NOT NULL,
      starting_life INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      created_by_socket_id TEXT,
      created_by_player_id TEXT,
      game_over INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload TEXT,        -- JSON string of the event payload
      turn_number INTEGER,
      phase TEXT,
      step TEXT,
      ts INTEGER NOT NULL, -- epoch ms
      FOREIGN KEY (game_id) REFERENCES games(game_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS events_game_idx ON events(game_id, id);
    CREATE INDEX IF NOT EXISTS events_game_seq_idx ON events(game_id, seq);
  `);
  
  // Migration: add created_by columns if they don't exist (for existing databases)
  try {
    // Check if columns exist by attempting to select them
    db.prepare('SELECT created_by_socket_id FROM games LIMIT 1').get();
  } catch {
    // Column doesn't exist, add it
    try {
      db.exec('ALTER TABLE games ADD COLUMN created_by_socket_id TEXT');
      debug(2, '[DB] Added created_by_socket_id column');
    } catch (e: any) {
      // Log migration failure unless it's a "duplicate column" error
      const errMsg = String(e?.message || '');
      if (!errMsg.toLowerCase().includes('duplicate column')) {
        debugWarn(1, '[DB] Migration warning for created_by_socket_id:', errMsg);
      }
    }
  }
  
  try {
    db.prepare('SELECT created_by_player_id FROM games LIMIT 1').get();
  } catch {
    try {
      db.exec('ALTER TABLE games ADD COLUMN created_by_player_id TEXT');
      debug(2, '[DB] Added created_by_player_id column');
    } catch (e: any) {
      // Log migration failure unless it's a "duplicate column" error
      const errMsg = String(e?.message || '');
      if (!errMsg.toLowerCase().includes('duplicate column')) {
        debugWarn(1, '[DB] Migration warning for created_by_player_id:', errMsg);
      }
    }
  }

  try {
    db.prepare('SELECT turn_number FROM events LIMIT 1').get();
  } catch {
    try {
      db.exec('ALTER TABLE events ADD COLUMN turn_number INTEGER');
      debug(2, '[DB] Added events.turn_number column');
    } catch (e: any) {
      const errMsg = String(e?.message || '');
      if (!errMsg.toLowerCase().includes('duplicate column')) {
        debugWarn(1, '[DB] Migration warning for events.turn_number:', errMsg);
      }
    }
  }

  try {
    db.prepare('SELECT phase FROM events LIMIT 1').get();
  } catch {
    try {
      db.exec('ALTER TABLE events ADD COLUMN phase TEXT');
      debug(2, '[DB] Added events.phase column');
    } catch (e: any) {
      const errMsg = String(e?.message || '');
      if (!errMsg.toLowerCase().includes('duplicate column')) {
        debugWarn(1, '[DB] Migration warning for events.phase:', errMsg);
      }
    }
  }

  try {
    db.prepare('SELECT game_over FROM games LIMIT 1').get();
  } catch {
    try {
      db.exec('ALTER TABLE games ADD COLUMN game_over INTEGER NOT NULL DEFAULT 0');
      debug(2, '[DB] Added games.game_over column');
    } catch (e: any) {
      const errMsg = String(e?.message || '');
      if (!errMsg.toLowerCase().includes('duplicate column')) {
        debugWarn(1, '[DB] Migration warning for games.game_over:', errMsg);
      }
    }
  }

  try {
    db.prepare('SELECT step FROM events LIMIT 1').get();
  } catch {
    try {
      db.exec('ALTER TABLE events ADD COLUMN step TEXT');
      debug(2, '[DB] Added events.step column');
    } catch (e: any) {
      const errMsg = String(e?.message || '');
      if (!errMsg.toLowerCase().includes('duplicate column')) {
        debugWarn(1, '[DB] Migration warning for events.step:', errMsg);
      }
    }
  }
}

/**
 * Ensure a row exists in games; keeps format/starting_life updated.
 * Optionally tracks who created the game via socketId and playerId.
 */
export function createGameIfNotExists(
  gameId: string, 
  format: string, 
  startingLife: number,
  createdBySocketId?: string,
  createdByPlayerId?: string
): void {
  ensureDB();

  // Defensive guard: invalid or empty gameId should never be persisted.
  if (!gameId || typeof gameId !== 'string' || gameId.trim() === '') {
    debugError(1, "[DB] createGameIfNotExists called with invalid gameId:", String(gameId));
    // Do not proceed — caller should be fixed. Return early to avoid inserting bad rows.
    return;
  }

  const now = Date.now();

  const insertSql = `
    INSERT OR IGNORE INTO games (game_id, format, starting_life, created_at, created_by_socket_id, created_by_player_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `;
  const updateSql = `UPDATE games SET format = ?, starting_life = ? WHERE game_id = ?`;

  try {
    const insert = db!.prepare(insertSql);
    // Log exact SQL and args to diagnose binding issues
    try {
      debug(2, "[DB] Running insert:", insertSql.trim().replace(/\s+/g, " "));
      debug(2, "[DB] Params:", { gameId, format, startingLife: startingLife | 0, now, createdBySocketId, createdByPlayerId });
      insert.run(gameId, format, startingLife | 0, now, createdBySocketId || null, createdByPlayerId || null);
    } catch (runErr) {
      debugError(1, "[DB] insert.run failed:", runErr && (runErr as Error).message);
      debugError(1, "[DB] insert statement source:", (insert as any).source ?? insertSql);
      // rethrow so caller sees failure after logging
      throw runErr;
    }

    // Keep metadata up to date (non-critical)
    const update = db!.prepare(updateSql);
    try {
      debug(2, "[DB] Running update:", updateSql.trim().replace(/\s+/g, " "));
      debug(2, "[DB] Params:", { format, startingLife: startingLife | 0, gameId });
      update.run(format, startingLife | 0, gameId);
    } catch (runErr) {
      debugError(1, "[DB] update.run failed:", runErr && (runErr as Error).message);
      debugError(1, "[DB] update statement source:", (update as any).source ?? updateSql);
      // rethrow so we can see debugging info
      throw runErr;
    }
  } catch (err) {
    // Bubble the original error after logging contextual info.
    debugError(1, "[DB] createGameIfNotExists error:", err && (err as Error).message);
    throw err;
  }
}

export type PersistedEvent = {
  type: string;
  payload?: unknown;
  turnNumber?: number;
  phase?: string;
  step?: string;
};

type EventBoundaryMetadata = {
  turnNumber?: number;
  phase?: string;
  step?: string;
};

function getLiveEventBoundaryMetadata(gameId: string, _seq: number): EventBoundaryMetadata {
  const liveGame = games.get(gameId);
  if (!liveGame) return {};

  // Always stamp from the live in-memory game when available. Gating on seq equality
  // dropped turn/phase/step for many append paths (applyEvent bumps seq first, or
  // callers pass a stale seq), which made smart-undo step/phase/turn counts collapse.
  const stateAny = ((liveGame as any)?.state || {}) as any;
  const rawTurnNumber = Number(stateAny?.turnNumber ?? stateAny?.turn);
  const turnNumber = Number.isFinite(rawTurnNumber) && rawTurnNumber > 0 ? rawTurnNumber : undefined;
  const phase = typeof stateAny?.phase === 'undefined' ? undefined : String(stateAny.phase);
  const step = typeof stateAny?.step === 'undefined' ? undefined : String(stateAny.step);

  if (typeof turnNumber === 'undefined' && typeof phase === 'undefined' && typeof step === 'undefined') {
    return {};
  }

  return { turnNumber, phase, step };
}

/**
 * Return all persisted events for a game in insertion order.
 * socket.ts expects array items with shape { type, payload? }.
 */
export function getEvents(gameId: string): PersistedEvent[] {
  ensureDB();
  const stmt = db!.prepare(
    `SELECT type, payload, turn_number, phase, step FROM events WHERE game_id = ? ORDER BY id ASC`
  );
  const rows = stmt.all(gameId) as Array<{
    type: string;
    payload: string | null;
    turn_number: number | null;
    phase: string | null;
    step: string | null;
  }>;
  return rows.map((r) => ({
    type: r.type,
    payload: safeParseJSON(r.payload),
    turnNumber: typeof r.turn_number === 'number' ? r.turn_number : undefined,
    phase: r.phase ?? undefined,
    step: r.step ?? undefined,
  }));
}

/**
 * Append one event to the log (used by socket handlers).
 *
 * Robustness:
 * - If the insert fails due to a missing games FK, create a minimal games row
 *   (INSERT OR IGNORE) with safe defaults and retry the insert once.
 */
export function appendEvent(gameId: string, seq: number, type: string, payload: unknown): number {
  ensureDB();

  // Loop Shortcut compressed batches suppress per-action event spam; allowlist
  // markers / the final state patch still persist for replay.
  try {
    const liveGame = games.get(gameId) as any;
    // replayAsync yields to the event loop mid-restore; socket/AI handlers can race
    // and append with mid-replay turn/phase stamps. Those regressive rows break
    // undo boundary history after reconnect (live turn N, metadata tip stuck earlier).
    if (liveGame?.isReplaying || isGameRestoring(gameId)) {
      return -1;
    }
    const suppressCount = Number(liveGame?.state?._suppressEventAppendCount || 0);
    if (suppressCount > 0) {
      const allowed =
        type === 'loopShortcutBatchStart' ||
        type === 'loopShortcutBatchApply' ||
        type === 'loopShortcutBatchEnd';
      if (!allowed) {
        return -1;
      }
    }
  } catch {
    // best-effort; fall through to normal append
  }

  const boundary = getLiveEventBoundaryMetadata(gameId, seq);

  const stmt = db!.prepare(
    `INSERT INTO events (game_id, seq, type, payload, turn_number, phase, step, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const payloadJson = payload == null ? null : JSON.stringify(payload);

  // attempt and on FK error try to create games row then retry
  try {
    const info = stmt.run(
      gameId,
      seq | 0,
      type,
      payloadJson,
      boundary.turnNumber ?? null,
      boundary.phase ?? null,
      boundary.step ?? null,
      Date.now(),
    );
    return Number(info.lastInsertRowid);
  } catch (err: any) {
    const msg = String(err?.message || err || "");
    const isFk =
      err?.code === "SQLITE_CONSTRAINT_FOREIGNKEY" ||
      /foreign key constraint failed/i.test(msg) ||
      /SQLITE_CONSTRAINT_FOREIGNKEY/i.test(msg);

    if (!isFk) {
      // not a FK error — rethrow
      throw err;
    }

    // FK error: create minimal games row and retry once
    try {
      // Use createGameIfNotExists if DB initialized (it will run INSERT OR IGNORE too)
      try {
        createGameIfNotExists(gameId, "commander", 40);
      } catch (createErr) {
        // Fallback: run direct insert-or-ignore using db handle
        try {
          db!.prepare("INSERT OR IGNORE INTO games (game_id, format, starting_life, created_at) VALUES (?, ?, ?, ?)").run(
            gameId,
            "commander",
            40,
            Date.now()
          );
        } catch (e2) {
          debugWarn(1, "appendEvent: failed to create games row on FK error (createGameIfNotExists fallback failed):", e2);
          throw err; // rethrow original
        }
      }

      // retry insert
      const info2 = stmt.run(
        gameId,
        seq | 0,
        type,
        payloadJson,
        boundary.turnNumber ?? null,
        boundary.phase ?? null,
        boundary.step ?? null,
        Date.now(),
      );
      return Number(info2.lastInsertRowid);
    } catch (retryErr) {
      debugError(1, "appendEvent: retry after creating games row failed:", retryErr);
      throw retryErr;
    }
  }
}

/**
 * Idempotent close of the game DB (vitest teardown). Statements are prepared per call,
 * so a later initDb() simply reopens it.
 */
export function closeDbForTests(): void {
  const handle = db;
  db = null;
  if (!handle) return;
  try {
    if (handle.open) handle.close();
  } catch {
    // ignore close failures during teardown
  }
}

/* ====================== helpers ====================== */

function ensureDB(): void {
  if (!db) throw new Error('DB not initialized. Call initDb() first.');
}

/** True once initDb() has opened the database; callers with an in-memory fallback can skip DB lookups. */
export function isDbInitialized(): boolean {
  return db !== null;
}

function safeParseJSON(text: string | null): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/**
 * After nextStep() runs, the row was inserted with the *previous* step's
 * turn/phase/step (append-before-apply). Restamp the latest matching row from
 * live state and optionally merge payload fields (draw-step card ids).
 */
export function restampLatestEvent(
  gameId: string,
  type: string,
  boundary?: { turnNumber?: number; phase?: string; step?: string },
  payloadPatch?: Record<string, unknown>,
): boolean {
  if (!gameId || !type) return false;
  try {
    ensureDB();
  } catch {
    return false;
  }
  const row = db!.prepare(
    `SELECT id, payload FROM events WHERE game_id = ? AND type = ? ORDER BY id DESC LIMIT 1`,
  ).get(gameId, type) as { id: number; payload: string | null } | undefined;
  if (!row) return false;

  const prev = safeParseJSON(row.payload);
  const mergedPayload = payloadPatch && typeof payloadPatch === 'object'
    ? { ...(prev && typeof prev === 'object' && !Array.isArray(prev) ? prev as Record<string, unknown> : {}), ...payloadPatch }
    : prev;
  const payloadJson = mergedPayload == null ? null : JSON.stringify(mergedPayload);
  const turnNumber = typeof boundary?.turnNumber === 'number' && Number.isFinite(boundary.turnNumber)
    ? Math.floor(boundary.turnNumber)
    : null;
  const phase = typeof boundary?.phase === 'undefined' ? null : String(boundary.phase);
  const step = typeof boundary?.step === 'undefined' ? null : String(boundary.step);

  db!.prepare(
    `UPDATE events SET payload = ?, turn_number = COALESCE(?, turn_number), phase = COALESCE(?, phase), step = COALESCE(?, step) WHERE id = ?`,
  ).run(payloadJson, turnNumber, phase, step, row.id);
  return true;
}

/**
 * Return a list of persisted games (basic metadata including creator info).
 */
export function listGames(): { 
  game_id: string; 
  format: string; 
  starting_life: number; 
  created_at: number;
  created_by_socket_id: string | null;
  created_by_player_id: string | null;
  game_over: number;
}[] {
  ensureDB();
  const stmt = db!.prepare(`SELECT game_id, format, starting_life, created_at, created_by_socket_id, created_by_player_id, game_over FROM games ORDER BY created_at DESC`);
  return stmt.all() as { 
    game_id: string; 
    format: string; 
    starting_life: number; 
    created_at: number;
    created_by_socket_id: string | null;
    created_by_player_id: string | null;
    game_over: number;
  }[];
}

/** Remember that this game has ended so the lobby can hide it after a restart. */
export function markGameOver(gameId: string): boolean {
  if (!gameId) return false;
  // Best-effort lobby bookkeeping: called from broadcastGame, so a missing DB (tests, tools,
  // shutdown) must not throw out of the broadcast; report not-persisted and retry later.
  if (!db) return false;
  try {
    db!.prepare(`UPDATE games SET game_over = 1 WHERE game_id = ? AND IFNULL(game_over, 0) = 0`).run(gameId);
    return true;
  } catch (err) {
    debugWarn(1, '[DB] markGameOver failed:', (err as Error).message);
    return false;
  }
}

/**
 * Check if a game exists in the database.
 * Used to prevent re-creating games that were previously deleted.
 * 
 * @param gameId The game ID to check
 * @returns true if the game exists in the database, false otherwise
 */
export function gameExistsInDb(gameId: string): boolean {
  ensureDB();
  try {
    const stmt = db!.prepare(`SELECT 1 FROM games WHERE game_id = ? LIMIT 1`);
    const result = stmt.get(gameId);
    return result !== undefined;
  } catch (err) {
    debugError(1, "[DB] gameExistsInDb failed:", (err as Error).message);
    return false;
  }
}

/**
 * Delete persisted events and game metadata for a gameId.
 * Returns true on success.
 */
export function deleteGame(gameId: string): boolean {
  ensureDB();
  const delEvents = db!.prepare(`DELETE FROM events WHERE game_id = ?`);
  const delGame = db!.prepare(`DELETE FROM games WHERE game_id = ?`);
  const tx = db!.transaction((id: string) => {
    delEvents.run(id);
    const info = delGame.run(id);
    return info.changes > 0;
  });
  try {
    return tx(gameId);
  } catch (err) {
    debugError(1, "[DB] deleteGame failed:", (err as Error).message);
    return false;
  }
}

/**
 * Truncate events for a game to support undo functionality.
 * Keeps only the first `keepCount` events and deletes the rest.
 * Returns the number of events deleted.
 */
export function truncateEventsForUndo(gameId: string, keepCount: number): number {
  ensureDB();
  
  // First get the IDs of events to keep (the first keepCount events)
  const getEventsStmt = db!.prepare(
    `SELECT id FROM events WHERE game_id = ? ORDER BY id ASC LIMIT ?`
  );
  const eventsToKeep = getEventsStmt.all(gameId, keepCount) as Array<{ id: number }>;
  
  if (eventsToKeep.length === 0) {
    // No events to keep, delete all
    const delAll = db!.prepare(`DELETE FROM events WHERE game_id = ?`);
    const info = delAll.run(gameId);
    return info.changes;
  }
  
  // Get the max ID to keep using reduce (safer than Math.max with spread for large arrays)
  // Use first element as initial value to handle edge cases correctly
  const maxIdToKeep = eventsToKeep.reduce((max, e) => Math.max(max, e.id), eventsToKeep[0].id);
  
  // Delete events with ID greater than the max ID to keep
  const delStmt = db!.prepare(
    `DELETE FROM events WHERE game_id = ? AND id > ?`
  );
  try {
    const info = delStmt.run(gameId, maxIdToKeep);
    debug(2, `[DB] truncateEventsForUndo: deleted ${info.changes} events for game ${gameId}, kept ${keepCount}`);
    return info.changes;
  } catch (err) {
    debugError(1, "[DB] truncateEventsForUndo failed:", (err as Error).message);
    return 0;
  }
}

/**
 * Get the count of events for a game.
 */
export function getEventCount(gameId: string): number {
  ensureDB();
  const stmt = db!.prepare(`SELECT COUNT(*) as count FROM events WHERE game_id = ?`);
  const result = stmt.get(gameId) as { count: number } | undefined;
  return result?.count || 0;
}

/**
 * Get creator info for a game.
 */
export function getGameCreator(gameId: string): { 
  created_by_socket_id: string | null; 
  created_by_player_id: string | null 
} | null {
  ensureDB();
  const stmt = db!.prepare(`SELECT created_by_socket_id, created_by_player_id FROM games WHERE game_id = ?`);
  const result = stmt.get(gameId) as { 
    created_by_socket_id: string | null; 
    created_by_player_id: string | null 
  } | undefined;
  return result || null;
}

/**
 * Check if a player is the creator of a game.
 * Returns true if the playerId matches the game's created_by_player_id.
 */
export function isGameCreator(gameId: string, playerId: string): boolean {
  const creator = getGameCreator(gameId);
  if (!creator || !creator.created_by_player_id) {
    return false;
  }
  return creator.created_by_player_id === playerId;
}

/**
 * Update the creator's player ID for a game.
 * This is called when the first player joins a game, as the initial socket ID
 * might not have a player ID yet.
 */
export function updateGameCreatorPlayerId(gameId: string, playerId: string): void {
  ensureDB();
  try {
    const stmt = db!.prepare(`UPDATE games SET created_by_player_id = ? WHERE game_id = ? AND created_by_player_id IS NULL`);
    stmt.run(playerId, gameId);
  } catch (err) {
    debugError(1, "[DB] updateGameCreatorPlayerId failed:", (err as Error).message);
  }
}


