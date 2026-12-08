// repro_FT672-A3 — SVG `script` elements: the external `href` forms are inert,
// and an SVG script that carries only `src` is not external at all.
//
// One classifier, two directions, and the second direction was not previously
// reported as a finding:
//
// 1. The refusal keyed on the HTML `src` attribute alone, so an SVG script that
//    names its script with `href`/`xlink:href` — the SVG spelling of an external
//    script — was refused as an inline script. It is not one: an SVG `script`
//    whose `href` (or `xlink:href`) is present is an external script element and
//    no user agent runs its content. `<svg><script/></svg>` is the other inert
//    form: the self-closing flag is honored in foreign content, so the element
//    has no body to run. Both are ordinary markup a document may legitimately
//    contain.
//
// 2. The same `src`-only rule let `<svg><script src="…">code</script>` pass as an
//    external script. It is the opposite case: `src` is not an SVG script
//    attribute, so that element has no external resource and its content *is*
//    the script. A real browser runs `code` there, and the validator accepted
//    the document.
//
// Browser evidence (Google Chrome, headless=new, one document parse per shape,
// scripting enabled, each payload writing a window flag):
//
//   <svg><script>…</script></svg>                        ran
//   <svg><script href="/nope.js">…</script></svg>        did not run
//   <svg><script xlink:href="/nope.js">…</script></svg>  external (same attribute)
//   <svg><script src="/nope.js">…</script></svg>         ran
//   <svg><script src="/nope.js" href="/nope.js">…</svg>  did not run
//   <svg><script/>…                                      element, no body, nothing ran
//   <math><script>…</script></math>                      did not run
//
// The parser evidence below (a real HTML parser — jsdom/parse5 — which agrees
// with the browser on every namespace here) is what the assertions answer to.
// Two properties it pins are load-bearing for the fix:
//
// - the element really is an SVG-namespace `script` in every accepted shape, so
//   the reader keys on the namespace and not on the tag name; and
// - an SVG script's content is markup, not raw text, so `<svg><script href="…">`
//   does not hide a `</script>`-terminated body from the scan: breakout markup
//   inside it is a live HTML element and is still refused.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

/** Markup a browser turns into a live HTML element, used as the payload. */
const PAYLOAD = '<img src=x onerror="alert(1)">';

/** Parses `body` and returns `name@namespace` for every element the parser built. */
function parsedElements(body: string): string[] {
  const dom = new JSDOM(document(body));
  try {
    return [...dom.window.document.body.querySelectorAll('*')].map(
      (element) =>
        `${element.tagName.toLowerCase()}@${element.namespaceURI ?? ''}`,
    );
  } finally {
    dom.window.close();
  }
}

/** Parses `body` and returns the elements the parser gave a handler attribute. */
function handledElements(body: string): string[] {
  const dom = new JSDOM(document(body));
  try {
    return [...dom.window.document.body.querySelectorAll('*')]
      .filter((element) =>
        [...element.attributes].some((attribute) => /^on/i.test(attribute.name)),
      )
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}[${[...element.attributes]
            .filter((attribute) => /^on/i.test(attribute.name))
            .map((attribute) => attribute.name)
            .join(',')}]@${element.namespaceURI ?? ''}`,
      );
  } finally {
    dom.window.close();
  }
}

interface StrictPolicy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

const strict: StrictPolicy = { inlineScripts: false, inlineStyles: true };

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

/**
 * The SVG external-script forms: an `href` or `xlink:href` reference, with or
 * without a body, and the self-closed element that has no body at all. An SVG
 * script's body is the content a user agent ignores once the element references
 * an external resource.
 */
const EXTERNAL_SVG_SCRIPTS = [
  '<svg><script href="/assets/sprite.js"></script></svg>',
  '<svg><script href="/assets/sprite.js"/>',
  '<svg><script xlink:href="/assets/sprite.js"></script></svg>',
  '<svg><script xlink:href="/assets/sprite.js"/>',
  '<svg><script href="/assets/sprite.js">fallback text</script></svg>',
  '<svg><script/></svg>',
  '<svg><g><script href="/assets/sprite.js"></script></g></svg>',
] as const;

test('repro_FT672-A3: an external SVG script is an SVG script, and is accepted', () => {
  for (const body of EXTERNAL_SVG_SCRIPTS) {
    // The parser evidence: the element a browser creates is an SVG `script`, and
    // nothing inside it becomes a live handler.
    const elements = parsedElements(body);
    assert.ok(
      elements.includes(`script@${SVG_NAMESPACE}`),
      `expected an SVG script element for: ${body} (built: ${elements.join(', ')})`,
    );
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);

    // Failing-first: the `src`-only reader refused every one of these.
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A3: an SVG script with only `src` runs its body and is refused', () => {
  // `src` is not an SVG script attribute, so the element keeps its content as
  // the script. The parser confirms the shape; the browser evidence in the
  // header confirms the body runs.
  for (const body of [
    '<svg><script src="/assets/sprite.js">alert(1)</script></svg>',
    '<svg><script src="/assets/sprite.js">alert(1)</script></svg><p>after</p>',
    '<svg><g><script src="/assets/sprite.js">alert(1)</script></g></svg>',
  ]) {
    assert.ok(
      parsedElements(body).includes(`script@${SVG_NAMESPACE}`),
      `expected an SVG script element for: ${body}`,
    );

    // Failing-first: the `src`-only reader accepted this as an external script.
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A3: a src-less inline SVG script stays refused', () => {
  for (const body of [
    '<svg><script>alert(1)</script></svg>',
    '<svg><g><script>alert(1)</script></g></svg>',
    '<svg><script type="module">alert(1)</script></svg>',
  ]) {
    assert.ok(
      parsedElements(body).includes(`script@${SVG_NAMESPACE}`),
      `expected an SVG script element for: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A3: accepting an external SVG script still scans its body', () => {
  // An SVG script's body is not raw text, so breakout markup inside it is a live
  // HTML element. Accepting the external form must not turn that into an
  // unscanned region: the handler is refused even though the script is external.
  for (const body of [
    `<svg><script href="/assets/sprite.js">${PAYLOAD}</script></svg>`,
    `<svg><script xlink:href="/assets/sprite.js">${PAYLOAD}</script></svg>`,
    `<svg><script/>${PAYLOAD}</svg>`,
  ]) {
    assert.deepEqual(
      handledElements(body),
      [`img[onerror]@${XHTML_NAMESPACE}`],
      `the payload carries a live handler: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A3: the HTML forms keep the reading THE-3798 gave them', () => {
  // The HTML `src` fallback stays accepted — a browser ignores an HTML script's
  // body when the element has `src` — and an inline HTML script stays refused.
  for (const body of [
    '<script src="/assets/app.js"></script>',
    '<script src="/assets/app.js">fallback text</script>',
    '<script type="module" src="/assets/app.js">fallback text</script>',
    '<svg><foreignObject><script src="/assets/app.js">fallback text</script></foreignObject></svg>',
  ]) {
    assert.ok(
      parsedElements(body).includes(`script@${XHTML_NAMESPACE}`),
      `expected an HTML script element for: ${body}`,
    );
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }

  for (const body of [
    '<script>alert(1)</script>',
    `<script>${PAYLOAD}</script>`,
    '<svg><foreignObject><script>alert(1)</script></foreignObject></svg>',
  ]) {
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A3: ordinary SVG markup around the script stays accepted', () => {
  for (const body of [
    '<svg viewBox="0 0 10 10"><path d="M0 0 L10 10"/></svg>',
    '<svg><title>Revenue</title><desc>A chart</desc></svg>',
    '<svg><style>.a{fill:red}</style><circle r="1"/></svg>',
    '<svg><script href="/assets/sprite.js"></script><circle r="1"/></svg>',
  ]) {
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});
