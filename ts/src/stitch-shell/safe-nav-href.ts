import { resolveSafeHref } from '../safe-href.js';

/**
 * Shell-navigation href policy: HTTP(S) and relative paths survive;
 * `javascript:`, `data:`, entity- and control-character-obfuscated schemes,
 * and malformed values are omitted so the adapter renders an inert label
 * instead of a navigable anchor.
 *
 * Delegates to `../safe-href.ts` — the same policy the stitch-admin surfaces
 * use — so navigation and metadata links cannot disagree about a value.
 */
export function safeNavHref(
  href: string | null | undefined,
): string | undefined {
  return resolveSafeHref(href);
}
