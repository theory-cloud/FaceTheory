/**
 * Framework-neutral focus management helpers (pattern G10: "focus return and
 * reading order").
 *
 * Why this lives in the core: skip-to-main, focus return after a redirect, and
 * "never steal focus on a status change" are behavioural guarantees of the
 * delivery surface, not of any one UI framework. React, Vue and Svelte adapters
 * all call the same helpers so the three adapters behave identically.
 *
 * Trust boundary:
 *
 *   - Client-only. Every export is a no-op when no DOM document exists, so the
 *     module is safe to import from server render paths and never runs during
 *     SSR. Nothing here reads `window` at module scope (SSR/hydration
 *     determinism: the server and the client must not disagree about module
 *     initialization).
 *   - FaceTheory never decides WHERE focus should go on behalf of a consumer:
 *     the caller names the target (an element, an id, or the main region) and
 *     the helper performs the deterministic DOM operation.
 *   - Focus is moved with `preventScroll: false` by default so the browser
 *     scrolls the newly focused region into view; pass `preventScroll: true`
 *     when the caller already manages scroll position.
 */

/** Stable id of the main content region a skip link targets. */
export const SKIP_LINK_TARGET_ID = 'facetheory-main-content';

/** Stable class name of the FaceTheory skip-to-main link. */
export const SKIP_LINK_CLASS_NAME = 'facetheory-rcp-skip-link';

/** Visible label of the skip-to-main link. */
export const SKIP_LINK_LABEL = 'Skip to main content';

/**
 * The `aria-current` value an active navigation item carries. Every adapter
 * emits the same value so a screen reader announces the same thing in React,
 * Vue and Svelte.
 */
export const NAV_ACTIVE_ARIA_CURRENT = 'page';

/** Heading elements a reading-order jump may target, in document order. */
export const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6';

/** Elements that can hold programmatic focus for a reading-order jump. */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface FocusElementOptions {
  /** Skip scrolling the focused element into view. Defaults to `false`. */
  preventScroll?: boolean | undefined;
  /**
   * When the element is not already in the sequential tab order, give it
   * `tabindex="-1"` so it can receive programmatic focus without joining the
   * tab order (the standard "focus the landmark/heading" idiom).
   */
  makeProgrammaticallyFocusable?: boolean | undefined;
}

/**
 * Resolves the DOM document to operate on. Returns `undefined` during SSR (or
 * in any non-browser test environment without a document), which every helper
 * treats as "no-op".
 */
export function resolveFocusDocument(
  documentValue?: Document | undefined,
): Document | undefined {
  if (documentValue !== undefined) return documentValue;
  if (typeof document === 'undefined') return undefined;
  return document;
}

/**
 * True when the element can receive programmatic focus. Deliberately avoids
 * `instanceof HTMLElement` so the guard works in a jsdom document that is not
 * installed as the process global (Node.js server render has no such global).
 */
export function canReceiveFocus(element: Element | null | undefined): boolean {
  if (!element) return false;
  if (!element.isConnected) return false;
  const candidate = element as { focus?: unknown };
  return typeof candidate.focus === 'function';
}

/**
 * Moves focus to `element`. Returns `true` when focus was moved.
 *
 * The element is given `tabindex="-1"` first when
 * `makeProgrammaticallyFocusable` is set and the element is not already
 * focusable, which is how a landmark (`<main>`) or a heading receives focus
 * without joining the tab order.
 */
export function focusElement(
  element: Element | null | undefined,
  options: FocusElementOptions = {},
): boolean {
  if (!canReceiveFocus(element)) return false;
  const target = element as HTMLElement;
  if (
    options.makeProgrammaticallyFocusable !== false &&
    !target.hasAttribute('tabindex') &&
    !target.matches(FOCUSABLE_SELECTOR)
  ) {
    target.setAttribute('tabindex', '-1');
  }
  if (typeof target.focus !== 'function') return false;
  target.focus(
    options.preventScroll === true ? { preventScroll: true } : undefined,
  );
  return true;
}

/** Moves focus to the element carrying `id` within `document`. */
export function focusById(
  id: string,
  options: FocusElementOptions & { document?: Document | undefined } = {},
): boolean {
  if (id.trim() === '') return false;
  const doc = resolveFocusDocument(options.document);
  if (!doc) return false;
  return focusElement(doc.getElementById(id), options);
}

/**
 * Performs the skip-link navigation: moves focus to the main content region.
 * The region is looked up by `SKIP_LINK_TARGET_ID` unless the caller supplies
 * its own element or id.
 */
export function focusMainContent(
  options: FocusElementOptions & {
    document?: Document | undefined;
    id?: string | undefined;
    element?: Element | null | undefined;
  } = {},
): boolean {
  if (options.element !== undefined) {
    return focusElement(options.element, options);
  }
  return focusById(options.id ?? SKIP_LINK_TARGET_ID, options);
}

/**
 * Moves focus to the first heading at or after `from` inside `container`
 * (document order), falling back to the first heading in the container. This
 * is the "next heading after a redirect" reading-order jump.
 */
export function focusNextHeading(
  options: FocusElementOptions & {
    container?: Element | null | undefined;
    from?: Node | null | undefined;
  } = {},
): boolean {
  const container = options.container;
  if (!container) return false;
  const headings = Array.from(container.querySelectorAll(HEADING_SELECTOR));
  if (headings.length === 0) return false;

  const from = options.from ?? null;
  const target =
    from === null
      ? headings[0]
      : (headings.find((heading) => headingAfterNode(heading, from)) ??
        headings[0]);
  return focusElement(target, options);
}

/** True when the `aria-live` nodes in the tree report focus landing on one. */
export function focusedAriaLiveRegion(
  documentValue?: Document | undefined,
): Element | null {
  const doc = resolveFocusDocument(documentValue);
  if (!doc) return null;
  const active = doc.activeElement;
  if (!active) return null;
  if (isAriaLiveElement(active)) return active;
  return active.closest('[aria-live], [role="status"], [role="alert"]');
}

/** True when the element itself announces through a live region role. */
export function isAriaLiveElement(element: Element | null | undefined): boolean {
  if (!element) return false;
  if (element.hasAttribute('aria-live')) {
    const value = element.getAttribute('aria-live');
    return value !== null && value !== 'off';
  }
  const role = element.getAttribute('role');
  return role === 'status' || role === 'alert' || role === 'log';
}

export interface FocusReturnHandle {
  /** Records `element` (or the current active element) as the return target. */
  capture(element?: Element | null | undefined): Element | null;
  /** Records an element id as the return target. */
  captureId(id: string): boolean;
  /** Moves focus back to the captured invoker. Returns `true` when moved. */
  restore(options?: FocusElementOptions): boolean;
  /** The currently captured return target, if any. */
  target(): Element | null;
}

/**
 * Creates a focus-return handle for a client-only interaction (copy button,
 * disclosure toggle, post-redirect return). Capture the invoker before the
 * interaction, restore it afterwards; nothing is captured or restored unless
 * the caller asks, so a status change can never steal focus by itself.
 */
export function createFocusReturn(
  documentValue?: Document | undefined,
): FocusReturnHandle {
  let target: Element | null = null;
  let targetId: string | null = null;

  return {
    capture(element?: Element | null | undefined): Element | null {
      const doc = resolveFocusDocument(documentValue);
      const resolved = element ?? doc?.activeElement ?? null;
      target = resolved && resolved !== doc?.body ? resolved : null;
      targetId = target?.id ? target.id : null;
      return target;
    },
    captureId(id: string): boolean {
      const doc = resolveFocusDocument(documentValue);
      const resolved = doc?.getElementById(id) ?? null;
      target = resolved;
      targetId = resolved ? id : null;
      return resolved !== null;
    },
    restore(options: FocusElementOptions = {}): boolean {
      const doc = resolveFocusDocument(documentValue);
      if (!doc) return false;
      if (target && target.isConnected) {
        return focusElement(target, options);
      }
      if (targetId !== null) {
        return focusById(targetId, { ...options, document: doc });
      }
      return false;
    },
    target(): Element | null {
      return target;
    },
  };
}

/**
 * Deterministic description of the sequential focus order inside a container.
 * Used by the accessibility harness and by consumers asserting their own focus
 * order: it never mutates the DOM.
 */
export function describeFocusOrder(container: Element | null | undefined): Element[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (element) => {
      if (element.hasAttribute('disabled')) return false;
      if (element.getAttribute('aria-hidden') === 'true') return false;
      return !element.hasAttribute('hidden');
    },
  );
}

function headingAfterNode(heading: Element, from: Node): boolean {
  // DOCUMENT_POSITION_PRECEDING (0x02) is a numeric DOM constant; it is spelled
  // out so this module never reads a DOM global at module scope.
  const documentPositionPreceding = 0x02;
  const position = heading.compareDocumentPosition(from);
  // The heading follows `from` when `from` precedes the heading.
  return (position & documentPositionPreceding) !== 0;
}
