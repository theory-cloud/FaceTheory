// repro_FT672-MathML-script — a `script` element the parser creates in the MathML
// namespace does not execute, and the refusal is a documented over-strictness.
//
// The residual: `validateNoInlineScriptElements` matched every start tag named
// `script` and asked only whether it carried `src`, so `<math><script>…</script>`
// was refused as an inline HTML script. The parser creates a MathML-namespace
// `script` there, not an HTML one, and no engine runs it: MathML Core has no
// `script` element, and script execution is defined for HTML script elements plus
// SVG's. Browser evidence (Google Chrome, headless=new, document parse per shape,
// scripting enabled, payload writing a window flag):
//
//   <math><script>window.r=1</script></math>              did not run
//   <math><script href="/nope.js">window.r=1</script></math>  did not run
//   <math><mtext><script>window.r=1</script></mtext></math>    ran
//
// The third line is the one that must not be relaxed: a `script` inside a MathML
// *text* integration point is an HTML script element and does execute, so that
// form stays refused on both consumers.
//
// The disposition, and why the refusal stays: the over-strictness is unreachable
// for markup anyone writes. MathML has no `script` element to emit, so the only
// documents it affects are ones that name a `script` element in a namespace whose
// `script` semantics no engine implements — accepting them would trade a
// fail-closed answer for a form no valid document produces, and would have to
// assume that no future engine gives a MathML `script` execution semantics. The
// refusal is therefore kept, named here, and pinned with the parser evidence that
// says exactly which elements it covers: `script` in the MathML namespace only.
// `src`-bearing forms keep the reading they already had, and an HTML `script`
// anywhere — including inside an integration point — is refused as before.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';

const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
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

test('repro_FT672-MathML-script: the parser builds a MathML script, not an HTML one', () => {
  // The evidence the disposition rests on, in both directions.
  assert.deepEqual(parsedElements('<math><script>alert(1)</script></math>'), [
    `math@${MATHML_NAMESPACE}`,
    `script@${MATHML_NAMESPACE}`,
  ]);
  assert.deepEqual(parsedElements('<math><script href="/a.js"></script></math>'), [
    `math@${MATHML_NAMESPACE}`,
    `script@${MATHML_NAMESPACE}`,
  ]);
  // A MathML text integration point hands its children to the HTML rules, so the
  // script below it is an HTML script — the executable form.
  assert.deepEqual(
    parsedElements('<math><mtext><script>alert(1)</script></mtext></math>'),
    [
      `math@${MATHML_NAMESPACE}`,
      `mtext@${MATHML_NAMESPACE}`,
      `script@${XHTML_NAMESPACE}`,
    ],
  );
});

test('repro_FT672-MathML-script: the MathML-namespace refusal is kept and pinned', () => {
  for (const body of [
    '<math><script>alert(1)</script></math>',
    '<math><script type="module">alert(1)</script></math>',
    '<math><mrow><script>alert(1)</script></mrow></math>',
    '<math><script href="/assets/math.js"></script></math>',
  ]) {
    assert.ok(
      parsedElements(body).includes(`script@${MATHML_NAMESPACE}`),
      `expected a MathML-namespace script for: ${body}`,
    );
    // The documented over-strictness: a MathML script does not execute, and the
    // validator refuses it anyway on both consumers.
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-MathML-script: an HTML script inside a MathML integration point stays refused', () => {
  // The form that does execute. Accepting the MathML-namespace case must not
  // reach this one: the element below a text integration point is HTML.
  for (const body of [
    '<math><mtext><script>alert(1)</script></mtext></math>',
    '<math><mi><script>alert(1)</script></mi></math>',
    '<math><mo><script>alert(1)</script></mo></math>',
    '<math><mn><script>alert(1)</script></mn></math>',
    '<math><ms><script>alert(1)</script></ms></math>',
  ]) {
    assert.ok(
      parsedElements(body).includes(`script@${XHTML_NAMESPACE}`),
      `expected an HTML script element for: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-MathML-script: ordinary MathML stays accepted', () => {
  for (const body of [
    '<math><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></math>',
    '<math><msup><mi>x</mi><mn>2</mn></msup></math>',
    '<math><annotation-xml encoding="text/html"><p>caption</p></annotation-xml></math>',
    '<math><mtext>plain text</mtext></math>',
    '<math><msqrt><mn>2</mn></msqrt></math>',
  ]) {
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }

  // The `src` reading is untouched in this namespace: the fix removes no
  // acceptance a reader already had, and adds no refusal beyond the one this
  // disposition already made.
  for (const body of ['<math><script src="/assets/math.js"></script></math>']) {
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }

  // And a handler-bearing element under a text integration point is still seen.
  const body = `<math><mtext>${PAYLOAD}</mtext></math>`;
  refusesStrict(body);
  refusesNavigation(body, STYLES_ALLOWED_POLICY);
});
