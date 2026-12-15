import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const childFile = join(dirname(fileURLToPath(import.meta.url)), 'query-child.js');

export class QueryTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`query exceeded the ${timeoutMs}ms time limit and was terminated`);
    this.name = 'QueryTimeoutError';
    this.code = 'QUERY_TIMEOUT';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Execute SQL in a disposable child process with a hard wall-clock timeout.
 * On timeout the child is SIGKILLed, so a runaway recursive CTE cannot
 * freeze the server or keep burning CPU (a worker thread stuck in native
 * SQLite cannot be terminated reliably — verified by test). Sequential
 * use keeps timing fair: no parallel candidates competing for CPU.
 */
export function runIsolated({ dbFile, sql, mode = 'run', maxRows, timingOptions, ordered, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--max-old-space-size=256', childFile,
      JSON.stringify({ dbFile, sql, mode, maxRows, timingOptions, ordered }),
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new QueryTimeoutError(timeoutMs));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const msg = JSON.parse(stdout);
        if (msg.ok) return resolve(msg.result);
        const error = new Error(msg.error.message);
        error.code = msg.error.code;
        error.name = msg.error.name;
        return reject(error);
      } catch {
        return reject(new Error(
          `query child exited (${code}) without a result${stderr ? `: ${stderr.slice(0, 300)}` : ''}`,
        ));
      }
    });
  });
}

export const runQueryIsolated = (opts) => runIsolated({ ...opts, mode: 'run' });
export const timeQueryIsolated = (opts) => runIsolated({ ...opts, mode: 'time' });
export const readSchemaIsolated = ({ dbFile, timeoutMs = 5_000 }) =>
  runIsolated({ dbFile, mode: 'schema', timeoutMs });
/** Parse/plan only (EXPLAIN): catches syntax errors, unknown tables/columns
 *  before a race — and before rate-limit quota is counted. No execution. */
export const validateQueryIsolated = ({ dbFile, sql, timeoutMs = 5_000 }) =>
  runIsolated({ dbFile, sql, mode: 'validate', timeoutMs });
