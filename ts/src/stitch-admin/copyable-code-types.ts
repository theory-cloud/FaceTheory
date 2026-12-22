/**
 * Framework-neutral contract for copy-with-fallback (G5).
 *
 * Trust boundary:
 *
 *   - The primitive copies text the host already decided to show. It never
 *     fetches, never writes to storage, and never claims an effect beyond the
 *     clipboard write: the success copy says "Copied", never "Connected".
 *   - Clipboard access can fail (denied permission, insecure context, an
 *     unfocused document). FaceTheory therefore renders a selectable fallback
 *     surface the person can copy by hand, and announces the failure politely
 *     once — without moving focus onto the live region.
 *   - The live region is a single polite status node. No other node in the
 *     primitive carries `aria-live`, so an announcement can never be duplicated
 *     or missed.
 */

/** Message announced when the clipboard write resolves. */
export const COPY_SUCCESS_MESSAGE = 'Copied';

/**
 * Message announced when the clipboard write rejects. It names the manual path
 * instead of implying the copy worked.
 */
export const COPY_FAILED_MESSAGE =
  'Could not copy automatically. The text is selected below to copy manually.';

/** Label above the selectable fallback surface. */
export const COPY_FALLBACK_LABEL = 'Selectable text';

/** Class of the single polite status region. */
export const COPY_STATUS_REGION_CLASS = 'facetheory-stitch-copy-status-region';

/** Class of the selectable fallback surface (must never truncate with ellipsis). */
export const COPY_FALLBACK_CLASS = 'facetheory-stitch-copy-fallback';

/** Deterministic ids the primitive wires between button, status and fallback. */
export interface CopyableCodeIds {
  buttonId: string;
  codeId: string;
  statusId: string;
  fallbackId: string;
}

export function resolveCopyableCodeIds(seed: string): CopyableCodeIds {
  const safe = seed.replaceAll(/[^A-Za-z0-9_-]+/g, '-');
  return {
    buttonId: `${safe}-copy`,
    codeId: `${safe}-code`,
    fallbackId: `${safe}-fallback`,
    statusId: `${safe}-status`,
  };
}

/** The rendered outcome of one copy attempt. */
export interface CopyOutcome {
  ok: boolean;
  /** Polite announcement text. Empty before any attempt. */
  message: string;
  /** True when the manual fallback surface must be shown. */
  showFallback: boolean;
  /** True when the copied text itself was replaced with the success message. */
  replacedLabel: boolean;
}

export const COPY_IDLE_OUTCOME: CopyOutcome = {
  message: '',
  ok: false,
  replacedLabel: false,
  showFallback: false,
};

/** Outcome after the clipboard write resolved. */
export function copySucceededOutcome(): CopyOutcome {
  return {
    message: COPY_SUCCESS_MESSAGE,
    ok: true,
    replacedLabel: true,
    showFallback: false,
  };
}

/** Outcome after the clipboard write rejected. */
export function copyFailedOutcome(): CopyOutcome {
  return {
    message: COPY_FAILED_MESSAGE,
    ok: false,
    replacedLabel: false,
    showFallback: true,
  };
}

/**
 * Performs the clipboard write through the ambient navigator, awaiting the
 * promise and normalizing every failure mode into `false`.
 *
 * The helper never throws: a missing clipboard API, a rejected promise and a
 * synchronous throw all become `false`, which is what routes the caller to the
 * selectable fallback.
 */
export async function writeTextToClipboard(text: string): Promise<boolean> {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  const clipboard = nav?.clipboard;
  if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
    return false;
  }
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
