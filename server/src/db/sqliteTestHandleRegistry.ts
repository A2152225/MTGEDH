/**
 * Registry of long-lived better-sqlite3 connections, used by the vitest setup file.
 *
 * Several server DB modules (db/decks.ts, db/users.ts, the game DB in db/index.ts, ...)
 * keep a connection open for the life of the module. When a vitest worker thread exits
 * with those connections still open, better-sqlite3 finalizes them after the native addon
 * has been unloaded, which intermittently crashes the process with an access violation
 * (exit code 3221225477 / 0xC0000005) after every test has already passed.
 *
 * Each module registers an idempotent closer; the setup file's afterAll runs them all.
 */
type SqliteCloser = () => void;

const closers = new Set<SqliteCloser>();
const statementReleasers = new Set<SqliteCloser>();

/** Register a callback that drops a cached native Statement reference (lazy statements). */
export function registerSqliteStatementReleaserForTests(release: SqliteCloser): void {
  statementReleasers.add(release);
}

/** Drop every cached native Statement reference so the wrappers become collectable. */
export function releaseRegisteredSqliteStatementsForTests(): void {
  for (const release of statementReleasers) {
    try {
      release();
    } catch {
      // best-effort teardown
    }
  }
}

/** Register an idempotent close function for a module-owned SQLite connection. */
export function registerSqliteCloserForTests(close: SqliteCloser): void {
  closers.add(close);
}

/** Run every registered closer. Returns how many closers ran without throwing. */
export function closeRegisteredSqliteHandlesForTests(): number {
  let closed = 0;
  for (const close of closers) {
    try {
      close();
      closed++;
    } catch {
      // best-effort teardown
    }
  }
  return closed;
}
