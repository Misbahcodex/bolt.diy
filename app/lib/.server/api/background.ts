import { createScopedLogger } from '~/utils/logger';

const logger = createScopedLogger('api.background');

/**
 * Registers background work with Cloudflare Workers `ctx.waitUntil` when available so
 * post-stream billing settlement, audit logging, and turn accounting complete even
 * after the HTTP response stream closes. Always attaches a `.catch` handler so
 * background errors are logged rather than throwing unhandled rejections.
 */
export function runInBackground(
  context: unknown,
  work: Promise<unknown> | (() => Promise<unknown>),
  label = 'background.task',
): void {
  const safePromise = Promise.resolve()
    .then(() => (typeof work === 'function' ? work() : work))
    .catch((error: unknown) => {
      logger.error(`${label} failed:`, error instanceof Error ? error.message : String(error));
    });

  const ctx = (
    context as
      | {
          cloudflare?: {
            ctx?: {
              waitUntil?: (promise: Promise<unknown>) => void;
            };
          };
        }
      | undefined
  )?.cloudflare?.ctx;

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(safePromise);
  }
}
