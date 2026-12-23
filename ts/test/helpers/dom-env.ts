/**
 * One shared jsdom document for the P2-9 journey tests.
 *
 * Why one per process and not one per test: Svelte 5's client DOM layer latches
 * the realm it was first initialised in (`svelte/src/internal/client/dom/
 * operations.js` reads `window`/`document`/`Element.prototype` once, at module
 * scope, and returns early on every later `init_operations()` call). A second
 * jsdom realm in the same process therefore cannot be adopted — so the harness
 * creates one document, installs its globals once, and every React, Vue and
 * Svelte mount in the file renders into a fresh container inside it.
 *
 * Vue has the same shape of constraint for a different reason: `@vue/runtime-dom`
 * captures `document` at module-evaluation time, so `vue` must be imported
 * after these globals exist (`await import('vue')` inside the test body).
 *
 * `node --test` gives each test file its own child process, so "one per process"
 * means "one per file" in practice.
 */
import { JSDOM } from 'jsdom';

/** Minimal surface the journey tests use from the installed globals. */
export interface DomEnvironment {
  dom: JSDOM;
  window: Window;
  document: Document;
  /** Creates a fresh, attached container div for one mount. */
  container: (id?: string) => HTMLElement;
  /** Empties `document.body` between tests. */
  reset: () => void;
}

const DOM_GLOBAL_KEYS = [
  'window',
  'document',
  'Node',
  'Text',
  'Comment',
  'Element',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'HTMLAnchorElement',
  'HTMLMediaElement',
  'HTMLTemplateElement',
  'HTMLSelectElement',
  'HTMLTextAreaElement',
  'Document',
  'DocumentFragment',
  'Event',
  'EventTarget',
  'KeyboardEvent',
  'MouseEvent',
  'CustomEvent',
  'MutationObserver',
  'navigator',
  'SVGElement',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'FocusEvent',
  'InputEvent',
  // Svelte 5's client attribute layer asks whether an element is a custom
  // element (`customElements`); it is a jsdom window property, not a Node
  // global, so it has to be installed with the rest.
  'customElements',
];

/**
 * A `MessageChannel` that does not hold Node's event loop open.
 *
 * antd's `Menu` (the console shell's nav) schedules its overflow measurement
 * through `@rc-component/overflow/lib/hooks/channelUpdate.js`: it constructs a
 * `MessageChannel`, posts once, and never closes either port. In a browser that
 * is harmless; under `node --test` the live `MessagePort` keeps the process
 * alive, so a journey that mounted the shell would run its assertions and then
 * hang until the CI job cap. This shim keeps the contract the component uses
 * (`port1.onmessage` receives what `port2.postMessage` sends) and delivers on
 * `setImmediate`, which leaves no handle behind once it has run.
 */
class LoopFreeMessageChannel {
  readonly port1: { onmessage: ((event: { data: unknown }) => void) | null } =
    { onmessage: null };
  readonly port2: { postMessage: (data: unknown) => void };

  constructor() {
    const port1 = this.port1;
    this.port2 = {
      postMessage: (data: unknown): void => {
        setImmediate(() => port1.onmessage?.({ data }));
      },
    };
  }
}

let environment: DomEnvironment | undefined;
let restoreGlobals: (() => void) | undefined;

/**
 * Creates the process-wide jsdom document, installs its globals on
 * `globalThis`, and returns it. Safe to call repeatedly.
 */
export function getDomEnvironment(): DomEnvironment {
  if (environment !== undefined) return environment;

  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const win = dom.window as unknown as Record<string, unknown> & Window;

  // jsdom has neither `matchMedia` nor a layout engine; give the components a
  // deterministic "no reduced motion, no match" answer instead of throwing.
  const matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
  if (win.matchMedia === undefined) {
    Object.defineProperty(win, 'matchMedia', {
      configurable: true,
      writable: true,
      value: matchMedia,
    });
  }

  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBAL_KEYS) {
    if (win[key] === undefined) continue;
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: win[key],
    });
  }
  if (win.matchMedia !== undefined) {
    previous.set('matchMedia', Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'));
    Object.defineProperty(globalThis, 'matchMedia', {
      configurable: true,
      writable: true,
      value: win.matchMedia,
    });
  }
  // See `LoopFreeMessageChannel`: the real one leaks a port into the loop.
  previous.set(
    'MessageChannel',
    Object.getOwnPropertyDescriptor(globalThis, 'MessageChannel'),
  );
  Object.defineProperty(globalThis, 'MessageChannel', {
    configurable: true,
    writable: true,
    value: LoopFreeMessageChannel,
  });
  restoreGlobals = (): void => {
    for (const [key, descriptor] of previous) {
      if (descriptor === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(globalThis, key, descriptor);
      }
    }
  };

  let containerCount = 0;
  environment = {
    dom,
    window: dom.window as unknown as Window,
    document: dom.window.document,
    container: (id?: string): HTMLElement => {
      containerCount += 1;
      const element = dom.window.document.createElement('div');
      element.id = id ?? `facetheory-journey-root-${containerCount}`;
      dom.window.document.body.append(element);
      return element;
    },
    reset: (): void => {
      dom.window.document.body.replaceChildren();
    },
  };
  return environment;
}

/** Restores the globals this helper replaced. Call from a `finally`/`after`. */
export function disposeDomEnvironment(): void {
  environment?.reset();
  restoreGlobals?.();
  restoreGlobals = undefined;
  environment = undefined;
}

/**
 * Lets queued microtasks and the macrotask queue drain, so a React commit, a
 * Vue flush or an awaited clipboard promise settles before assertions run.
 */
export async function flushDomWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

type KeyboardEventCtor = new (
  type: string,
  init?: KeyboardEventInit,
) => KeyboardEvent;
type MouseEventCtor = new (type: string, init?: MouseEventInit) => MouseEvent;

/** Dispatches a bubbling, cancelable keyboard event from `element`. */
export function pressKey(
  window: Window,
  element: Element,
  key: string,
): KeyboardEvent {
  const Ctor = (window as unknown as { KeyboardEvent: KeyboardEventCtor })
    .KeyboardEvent;
  const event = new Ctor('keydown', {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
  });
  element.dispatchEvent(event);
  return event;
}

/** Dispatches a bubbling, cancelable click event from `element`. */
export function clickElement(window: Window, element: Element): MouseEvent {
  const Ctor = (window as unknown as { MouseEvent: MouseEventCtor }).MouseEvent;
  const event = new Ctor('click', {
    bubbles: true,
    cancelable: true,
    button: 0,
  });
  element.dispatchEvent(event);
  return event;
}

/**
 * Activates a control the way a browser does: the key event fires first, and
 * when the page did not cancel it, the control's activation (a click) follows.
 *
 * jsdom dispatches the key event but implements none of the browser's
 * follow-through (no Enter/Space to click synthesis, no Tab focus movement), so
 * a journey that only dispatched keydown would prove nothing about activation.
 * This helper is the browser's half, and nothing more: a handler that cancels
 * the key event stops the activation here exactly as it would in a browser.
 */
export function activateByKeyboard(
  window: Window,
  element: Element,
  key: 'Enter' | ' ' = 'Enter',
): KeyboardEvent {
  const event = pressKey(window, element, key);
  if (!event.defaultPrevented) clickElement(window, element);
  return event;
}

/**
 * The elements a browser's Tab key would visit, in document order: focusable
 * anchors, buttons, inputs and anything with a non-negative tabindex, minus
 * disabled and hidden subtrees. jsdom has no sequential-focus navigation of its
 * own, so the journeys model Tab with `document.activeElement` plus this list —
 * the same thing a browser's own tab order is computed from.
 */
export function tabbableElements(document: Document): Element[] {
  const selector = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    '[tabindex]',
  ].join(',');
  return Array.from(document.querySelectorAll(selector)).filter((element) => {
    if (element.closest('[hidden]') !== null) return false;
    if (element.getAttribute('aria-hidden') === 'true') return false;
    const hiddenAncestor = element.closest('[aria-hidden="true"]');
    if (hiddenAncestor !== null) return false;
    if ((element as HTMLButtonElement).disabled === true) return false;
    const tabindex = element.getAttribute('tabindex');
    if (tabindex !== null && Number.parseInt(tabindex, 10) < 0) return false;
    return true;
  });
}
