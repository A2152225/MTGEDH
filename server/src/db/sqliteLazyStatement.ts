import type Database from 'better-sqlite3';
import { registerSqliteStatementReleaserForTests } from './sqliteTestHandleRegistry.js';

/**
 * A prepared statement that re-prepares itself when its owning connection was closed
 * and reopened. db/decks.ts and db/users.ts cache prepared statements at module load;
 * after the vitest teardown closes those connections, a later use in the same worker
 * reopens the DB (see getDecksDatabase / getUsersDatabase) and needs fresh statements.
 */
export function createLazySqliteStatement(getDb: () => Database.Database, sql: string): Database.Statement {
  let stmt: Database.Statement | null = null;
  let owner: Database.Database | null = null;
  const current = (): Database.Statement => {
    const handle = getDb();
    if (!stmt || owner !== handle || !handle.open) {
      stmt = handle.prepare(sql);
      owner = handle;
    }
    return stmt;
  };
  // Drop the native Statement wrapper so it can be garbage-collected before the worker exits.
  registerSqliteStatementReleaserForTests(() => {
    stmt = null;
    owner = null;
  });
  return new Proxy({} as Database.Statement, {
    get(_target, prop) {
      const statement = current() as unknown as Record<PropertyKey, unknown>;
      const value = statement[prop];
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(statement) : value;
    },
  });
}
