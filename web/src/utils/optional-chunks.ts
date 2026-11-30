/**
 * Lazy chunks whose failure their loader handles (KaTeX: the formula stays
 * as TeX and the next one retries). While one is loading, a failed chunk
 * must not trigger the after-deploy reload (core/stale-chunks.ts) - a page
 * mid-reply would jump instead of showing the TeX (Nov 30 2026).
 */

// UI-local (F2): optional chunk loads in flight
let pending = 0;

/** Run a lazy import whose failure the caller handles. */
export async function markOptionalChunkLoad<T>(load: () => Promise<T>): Promise<T> {
  pending += 1;
  try {
    return await load();
  } finally {
    pending -= 1;
  }
}

/** Whether an optional chunk is loading (its failure is not a stale page). */
export function optionalChunkLoadPending(): boolean {
  return pending > 0;
}
