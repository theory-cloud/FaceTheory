import { resolveSafeHref } from '../safe-href.js';

/**
 * Normalizes clickable metadata hrefs to the schemes browsers can navigate to
 * without executing script.
 *
 * The policy itself lives in `../safe-href.ts` so stitch-admin, stitch-shell and
 * the Svelte components cannot drift apart on it. That module decodes character
 * references before deciding, because the browser does: `&#106;avascript:…`
 * reaches the DOM as a script URL even though the raw string looks relative.
 */
export function safeMetadataHref(
  href: string | null | undefined,
): string | undefined {
  return resolveSafeHref(href);
}
