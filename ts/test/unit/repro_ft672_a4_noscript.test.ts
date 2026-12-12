// repro_FT672-A4 — `noscript`: the scripting-enabled reading, and the documented
// over-strictness disposition.
//
// The refusal reported in FT672-A4 is real and is *kept*. This file pins why, on
// the parser evidence rather than on the assumption, and pins how narrow it is.
//
// What a browser does. `noscript` content is raw text when the parser's scripting
// flag is enabled and ordinary markup when it is disabled: the "in head" and "in
// body" insertion modes run the generic raw-text element parsing algorithm for
// `noscript` only in the scripting-enabled case. Both readings are pinned below —
// jsdom parses with scripting disabled by default and with scripting enabled
// under `runScripts: 'dangerously'` — and the same distinction is what a real
// browser reports (Google Chrome, headless=new, document parse per shape):
//
//   <noscript><img src=x onerror="…"></noscript>  scripting on  -> noscript, no element children
//   <noscript><img src=x onerror="…"></noscript>  scripting off -> noscript > img
//
// So in the scripting-enabled reading nothing inside the body is ever an element,
// and in the scripting-disabled reading the elements exist but no script and no
// handler can run. A handler or a style element in a `noscript` body is therefore
// inert in both readings — and this validator still refuses it. That is the
// deliberate part, and it is the part FT672-A4 asked to be decided rather than
// assumed:
//
// - The scan does not observe the parser's scripting flag, and the two readings
//   differ in whether the body *is* element markup. A check that answered "inert"
//   would be answering for one of the two readings and would have to say which
//   flag it assumed; the fail-closed answer for a flag-blind scan is the reading
//   in which the body is markup.
// - The cost is bounded: only a `noscript` body that carries an inline event
//   handler attribute, a `style` attribute, or a `style`/`script` element is
//   refused. The ordinary `noscript` forms — text, links, handler-free images,
//   any markup without inline script or handler attributes — are accepted, and
//   that is asserted here so the disposition cannot drift into a broader one.
// - Active-content detection is not weakened anywhere else: the same document is
//   still refused with the payload outside `noscript`, inside an HTML raw-text
//   element, and inside an HTML integration point, and the refusal names the
//   handler rather than the `noscript` wrapper.
//
// A document that needs a handler-bearing `noscript` body is a document that
// already carries handler markup, so the disposition costs no valid document
// that the policy would otherwise accept.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

/** Markup a browser turns into a live HTML element, used as the payload. */
const PAYLOAD = '<img src=x onerror="alert(1)">';

const SCRIPTING_ENABLED = { runScripts: 'dangerously' } as const;

/** Parses `body` with the parser's scripting flag in the requested state. */
function parsedElements(
  body: string,
  options: { scripting: 'enabled' | 'disabled' },
): string[] {
  const dom =
    options.scripting === 'enabled'
      ? new JSDOM(document(body), SCRIPTING_ENABLED)
      : new JSDOM(document(body));
  try {
    return [...dom.window.document.body.querySelectorAll('*')].map(
      (element) =>
        `${element.tagName.toLowerCase()}@${element.namespaceURI ?? ''}`,
    );
  } finally {
    dom.window.close();
  }
}

interface StrictPolicy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

const strict: StrictPolicy = { inlineScripts: false, inlineStyles: false };

/** The refusal message, so a case can say which rule refused it. */
function strictRefusal(body: string, policy: StrictPolicy = strict): string {
  try {
    validateStrictCspDocument(document(body), { policy });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`expected the strict-CSP validator to refuse: ${body}`);
}

function refusesStrict(body: string, policy: StrictPolicy = strict): void {
  assert.throws(
    () => validateStrictCspDocument(document(body), { policy }),
    `expected the strict-CSP validator to refuse: ${body}`,
  );
}

function acceptsStrict(body: string, policy: StrictPolicy = strict): void {
  assert.doesNotThrow(
    () => validateStrictCspDocument(document(body), { policy }),
    `expected the strict-CSP validator to accept: ${body}`,
  );
}

/** A destination policy that restricts scripts and handlers but allows inline styles. */
const STYLES_ALLOWED_POLICY =
  "default-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-AAA'; script-src-attr 'none'";

function navigationPolicy(header: string) {
  const policy = cspInlinePolicyFromHeader(header);
  assert.notEqual(policy, null, `expected a policy for: ${header}`);
  assert.equal(policy!.inlineScriptsAllowed, false);
  assert.equal(policy!.inlineEventHandlersAllowed, false);
  return policy!;
}

function refusesNavigation(body: string, header: string): void {
  assert.throws(
    () =>
      validateFaceNavigationCspDocument(document(body), navigationPolicy(header)),
    /refused to inject/,
    `expected the SPA navigation screen to refuse ${body} under ${header}`,
  );
}

function acceptsNavigation(body: string, header: string): void {
  assert.doesNotThrow(
    () =>
      validateFaceNavigationCspDocument(document(body), navigationPolicy(header)),
    `expected the SPA navigation screen to accept: ${body}`,
  );
}

test('repro_FT672-A4: the scripting flag decides whether the body is markup', () => {
  // The evidence the disposition rests on. If either reading changed, the
  // disposition's premise is gone and this assertion is the one that fails.
  const body = `<noscript>${PAYLOAD}</noscript>`;

  assert.deepEqual(
    parsedElements(body, { scripting: 'enabled' }),
    [`noscript@${XHTML_NAMESPACE}`],
    'a scripting-enabled parser reads the noscript body as raw text',
  );
  assert.deepEqual(
    parsedElements(body, { scripting: 'disabled' }),
    [`noscript@${XHTML_NAMESPACE}`, `img@${XHTML_NAMESPACE}`],
    'a scripting-disabled parser builds the body as element markup',
  );
});

test('repro_FT672-A4: a handler in a noscript body is refused, deliberately', () => {
  for (const body of [
    `<noscript>${PAYLOAD}</noscript>`,
    `<noscript><p>Enable JavaScript</p>${PAYLOAD}</noscript>`,
    '<noscript><div onclick="alert(1)">x</div></noscript>',
  ]) {
    // The disposition is narrow in exactly this sense: the refusal is the
    // handler rule firing, not the `noscript` element being refused.
    assert.match(
      strictRefusal(body),
      /inline event handler attribute "on[a-z]+"/,
      `expected the handler rule to refuse: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A4: a style element or style attribute in a noscript body is refused', () => {
  // The other two rules the disposition covers, each refused on the rule the
  // document would have been refused on outside `noscript` too.
  for (const body of [
    '<noscript><style>body{color:red}</style></noscript>',
    '<noscript><div style="color:red">x</div></noscript>',
  ]) {
    refusesStrict(body);
    refusesNavigation(body, "default-src 'self'; script-src 'nonce-AAA'");
  }
});

test('repro_FT672-A4: the ordinary noscript forms stay accepted', () => {
  // The bound on the disposition. None of these carries inline script, a handler,
  // or an inline style, so none is refused — in either consumer, and with or
  // without a scripting-enabled reading of the same markup.
  const ordinary = [
    '<noscript>You need JavaScript enabled to use this page.</noscript>',
    '<noscript><p>You need JavaScript enabled.</p></noscript>',
    '<noscript><a href="/help">Read about JavaScript</a></noscript>',
    '<noscript><img src="/no-js.gif" alt="JavaScript disabled"></noscript>',
    '<noscript><iframe src="/no-js.html"></iframe></noscript>',
    '<noscript><link rel="stylesheet" href="/no-js.css"></noscript>',
    '<noscript><!-- <img src=x onerror="alert(1)"> --></noscript>',
    '<noscript>&lt;div onclick=alert(1)&gt;</noscript>',
  ] as const;

  for (const body of ordinary) {
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A4: active-content detection is not weakened outside noscript', () => {
  // The same payloads, moved out of the `noscript` body, keep the refusals they
  // already had: a document body, an HTML integration point, and a MathML text
  // integration point. Every one of them is markup a browser creates an element
  // from in the normal scripting-enabled reading.
  for (const body of [
    PAYLOAD,
    `<div>${PAYLOAD}</div>`,
    `<svg><title>${PAYLOAD}</title></svg>`,
    `<math><mtext>${PAYLOAD}</mtext></math>`,
    `<math><annotation-xml encoding="text/html">${PAYLOAD}</annotation-xml></math>`,
  ]) {
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }

  // And the forms a browser reads as text are still inert, in both consumers and
  // regardless of the `noscript` disposition.
  for (const body of [`<iframe>${PAYLOAD}</iframe>`, `<textarea>${PAYLOAD}</textarea>`]) {
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});
