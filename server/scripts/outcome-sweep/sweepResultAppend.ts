/**
 * Outcome sweep worker result append. Windows reports EBUSY / EPERM / EACCES when another process
 * (a progress read) holds results.<worker>.jsonl open; a short synchronous retry keeps that from
 * crashing the worker and recording the in-flight card as worker_crash.
 */
import fs from 'node:fs';

const RETRYABLE = new Set(['EBUSY', 'EPERM', 'EACCES']);

export type AppendOptions = {
  append?: (file: string, data: string, encoding: BufferEncoding) => void;
  attempts?: number;
  delayMs?: number;
};

function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Returns the number of retries used. Non-retryable errors and the last failed attempt are rethrown. */
export function appendSweepResultLine(file: string, line: string, options: AppendOptions = {}): number {
  const append = options.append ?? ((target, data, encoding) => fs.appendFileSync(target, data, encoding));
  const attempts = Math.max(1, options.attempts ?? 10);
  const delayMs = options.delayMs ?? 50;
  for (let attempt = 1; ; attempt++) {
    try {
      append(file, line, 'utf8');
      return attempt - 1;
    } catch (error) {
      const code = String((error as { code?: unknown })?.code || '');
      if (!RETRYABLE.has(code) || attempt >= attempts) throw error;
      sleepSync(delayMs * attempt);
    }
  }
}
