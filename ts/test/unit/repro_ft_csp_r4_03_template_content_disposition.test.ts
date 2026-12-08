// repro_FT-R4-03 — `<template>` content: inert in the document, active the moment
// it is cloned, and the disposition that follows from that.
//
// The residual: `scanHtmlStartTags` walks the markup of a `<template>` body like
// any other body, so a handler attribute, a `script` element, a `style` element,
// or a `style` attribute inside one is refused. A browser does not run any of
// them in the initial document — template contents are parsed into a separate
// `DocumentFragment` that is never connected — so the refusal is over-rejection
// of markup that is inert as served.
//
// It is *kept*, deliberately, and the reason is the transition rather than the
// initial state. Template contents exist to be cloned, and cloning connects them:
// the same handler and the same script that did nothing in the parsed document run
// once a clone is appended. So "inert" is true only of the document as it was
// served, and false of the material a client component takes from it — which is
// the material a strict-CSP document is not supposed to carry.
//
// Browser evidence (Google Chrome 156.0.8078.4 headless, `document.body` set to
// each shape, then `document.importNode(template.content, true)` appended):
//
//   <template><img src=x onerror="…"></template>   parsed -> onerror did not run,
//                                                  document tree holds only `template`,
//                                                  template.content holds `img`
//   <template><script>window.__ran=…</script></template>  parsed -> did not run
//   <template><style>…</style></template>          parsed -> style did not apply
//   handler clone appended                        -> the handler RAN
//   script clone appended                         -> the script RAN
//
// Parser evidence (jsdom, asserted below): the body's elements are only in
// `template.content`, `template.content.parentNode` is `null`, `template` has no
// element children of its own, and a cloned script runs (jsdom's
// `runScripts: 'dangerously'` agrees with Chrome on the transition).
//
// A scan that answered "inert" here would be answering about the initial document
// and saying nothing about the clone, and it cannot see whether the content is
// cloned: the injection sink it protects (`innerHTML`, and the snapshot a
// component re-renders from) is exactly where a clone comes from. The fail-closed
// answer is the reading in which the content is markup that can become active.
//
// The disposition is narrow, and the bound is asserted so it cannot drift into a
// broader one: only a template body that carries an inline event handler, a
// `style` attribute, or a `style`/`script` element is refused. Ordinary template
// content — text, elements without handlers, links, images, form controls, nested
// templates, comments, escaped markup — is accepted, and active-content detection
// outside a template is not weakened anywhere.
//
// These controls pass on the base tree by design: this row changes no behavior.
// It decides an open question and pins the answer with the evidence it rests on.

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

interface TemplateShape {
  /** Elements the document tree holds, in the order a query returns them. */
  inDocument: string[];
  /** Elements `template.content` holds. */
  inContent: string[];
  /** Whether the served document ran anything. */
  ranScript: boolean;
  /** `template.content.parentNode.nodeName`, or `null` when it is detached. */
  contentParent: string | null;
  /** The element children the `template` element itself carries. */
  templateChildren: number;
}

/** Parses `body` with scripting enabled and reports where the parser put things. */
function parseTemplateShape(body: string): TemplateShape {
  const dom = new JSDOM(document(body), { runScripts: 'dangerously' });
  try {
    const parsed = dom.window.document;
    const template = parsed.querySelector('template');
    return {
      inDocument: [...parsed.body.querySelectorAll('*')].map((element) =>
        element.tagName.toLowerCase(),
      ),
      inContent:
        template === null
          ? []
          : [...template.content.querySelectorAll('*')].map((element) =>
              element.tagName.toLowerCase(),
            ),
      ranScript: (dom.window as unknown as { __r4?: boolean }).__r4 === true,
      contentParent:
        template === null || template.content.parentNode === null
          ? null
          : template.content.parentNode.nodeName,
      templateChildren: template?.childNodes.length ?? 0,
    };
  } finally {
    dom.window.close();
  }
}

/** Clones `body`'s template content into the document, as a component would. */
function cloneIntoDocument(body: string): {
  clonedElements: string[];
  ranScript: boolean;
  liveHandlerAttributes: string[];
} {
  const dom = new JSDOM(document(body), { runScripts: 'dangerously' });
  try {
    const parsed = dom.window.document;
    const template = parsed.querySelector('template');
    assert.notEqual(template, null, `expected a template in: ${body}`);
    parsed.body.appendChild(parsed.importNode(template!.content, true));
    return {
      clonedElements: [...parsed.body.querySelectorAll('*')].map((element) =>
        element.tagName.toLowerCase(),
      ),
      ranScript: (dom.window as unknown as { __r4?: boolean }).__r4 === true,
      liveHandlerAttributes: [...parsed.querySelectorAll('*')].flatMap((element) =>
        [...element.attributes]
          .filter((attribute) => /^on/i.test(attribute.name))
          .map((attribute) => `${element.tagName.toLowerCase()}[${attribute.name}]`),
      ),
    };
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
function strictRefusal(body: string): string {
  try {
    validateStrictCspDocument(document(body), { policy: strict });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`expected the strict-CSP validator to refuse: ${body}`);
}

function refusesStrict(body: string): void {
  assert.throws(
    () => validateStrictCspDocument(document(body), { policy: strict }),
    `expected the strict-CSP validator to refuse: ${body}`,
  );
}

function acceptsStrict(body: string): void {
  assert.doesNotThrow(
    () => validateStrictCspDocument(document(body), { policy: strict }),
    `expected the strict-CSP validator to accept: ${body}`,
  );
}

/** A destination policy that refuses inline scripts, handlers, and styles. */
function navigationPolicy() {
  const policy = cspInlinePolicyFromHeader(
    "default-src 'self'; script-src 'none'; script-src-attr 'none'; style-src 'none'",
  );
  assert.notEqual(policy, null);
  assert.equal(policy!.inlineScriptsAllowed, false);
  assert.equal(policy!.inlineEventHandlersAllowed, false);
  assert.equal(policy!.inlineStylesAllowed, false);
  return policy!;
}

function refusesNavigation(body: string): void {
  assert.throws(
    () => validateFaceNavigationCspDocument(document(body), navigationPolicy()),
    /refused to inject/,
    `expected the SPA navigation screen to refuse: ${body}`,
  );
}

function acceptsNavigation(body: string): void {
  assert.doesNotThrow(
    () => validateFaceNavigationCspDocument(document(body), navigationPolicy()),
    `expected the SPA navigation screen to accept: ${body}`,
  );
}

test('repro_FT-R4-03: template content is parsed, inert, and disconnected', () => {
  // The evidence the disposition rests on. A template's body is element markup —
  // the parser really builds those elements — but they are put in a detached
  // fragment, not in the document, so nothing in them runs.
  for (const [body, expected] of [
    [`<template>${PAYLOAD}</template>`, 'img'],
    ['<template><script>window.__r4 = true;</script></template>', 'script'],
    ['<template><style>body{color:red}</style></template>', 'style'],
    ['<template><p>row</p></template>', 'p'],
  ] as const) {
    const shape = parseTemplateShape(body);
    assert.deepEqual(shape.inDocument, ['template'], `document tree: ${body}`);
    assert.deepEqual(shape.inContent, [expected], `template.content: ${body}`);
    assert.equal(shape.contentParent, null, `template.content is detached: ${body}`);
    assert.equal(shape.templateChildren, 0, `template has no element children: ${body}`);
    assert.equal(shape.ranScript, false, `nothing ran in the document: ${body}`);
  }
});

test('repro_FT-R4-03: cloning the content is the transition, so it is refused', () => {
  // The half of the evidence that decides the disposition: the same elements run
  // once a clone is appended. Chrome runs both; jsdom agrees on the script and on
  // the handler attribute being live.
  const handlerClone = cloneIntoDocument(`<template>${PAYLOAD}</template>`);
  assert.deepEqual(handlerClone.clonedElements, ['template', 'img']);
  assert.deepEqual(handlerClone.liveHandlerAttributes, ['img[onerror]']);

  const scriptClone = cloneIntoDocument(
    '<template><script>window.__r4 = true;</script></template>',
  );
  assert.deepEqual(scriptClone.clonedElements, ['template', 'script']);
  assert.equal(scriptClone.ranScript, true);

  // So the markup that can become active is refused, by the rule the payload
  // breaks and not by the `template` wrapper.
  const handlerBody = `<template>${PAYLOAD}</template>`;
  assert.match(strictRefusal(handlerBody), /inline event handler attribute "onerror"/);
  assert.match(
    strictRefusal('<template><script>window.__r4 = true;</script></template>'),
    /rejects inline script tags/,
  );
  assert.match(
    strictRefusal('<template><style>body{color:red}</style></template>'),
    /rejects inline style tags/,
  );
  assert.match(
    strictRefusal('<template><div style="color:red">x</div></template>'),
    /rejects inline style attributes/,
  );

  refusesNavigation(handlerBody);
  refusesNavigation('<template><script>window.__r4 = true;</script></template>');
  refusesNavigation('<template><style>body{color:red}</style></template>');
  refusesNavigation('<template><div style="color:red">x</div></template>');
});

test('repro_FT-R4-03: nested active markup inside a template is refused', () => {
  // The refusal is not limited to a direct child: the scan reads the body as
  // markup at any depth, which is what makes the disposition consistent.
  for (const body of [
    '<template><ul><li><a href="/x" onclick="alert(1)">x</a></li></ul></template>',
    '<template><template><script>window.__r4 = true;</script></template></template>',
    '<template><div><div><div><span style="color:red">x</span></div></div></div></template>',
    '<template><p>row</p><img src=x onerror="alert(1)"></template>',
  ] as const) {
    refusesStrict(body);
    refusesNavigation(body);
  }
});

test('repro_FT-R4-03: ordinary template content stays accepted', () => {
  // The bound on the disposition. None of these carries inline script, a handler,
  // or an inline style, so none is refused — the template wrapper itself is not
  // what the rules react to.
  const ordinary = [
    '<template><p>No data yet.</p></template>',
    '<template><li>{{item.name}}</li></template>',
    '<template id="row-template" data-kind="row"><span class="cell">Text</span></template>',
    '<template><a href="/help">Read about JavaScript</a></template>',
    '<template><img src="/no-js.gif" alt="JavaScript disabled"></template>',
    '<template><form action="/search"><input name="q"></form></template>',
    '<template><template><p>nested</p></template></template>',
    '<template><!-- <img src=x onerror="alert(1)"> --></template>',
    '<template>&lt;div onclick=alert(1)&gt;</template>',
    '<template><table><tr><td>cell</td></tr></table></template>',
    '<template></template>',
  ] as const;

  for (const body of ordinary) {
    acceptsStrict(body);
    acceptsNavigation(body);
  }
});

test('repro_FT-R4-03: detection outside a template is not weakened', () => {
  // The same payloads without the wrapper keep every refusal they had, so the
  // template disposition cannot be read as a hole in active-content detection.
  for (const body of [
    PAYLOAD,
    `<div>${PAYLOAD}</div>`,
    '<script>window.__r4 = true;</script>',
    '<style>body{color:red}</style>',
    '<div style="color:red">x</div>',
  ] as const) {
    refusesStrict(body);
    refusesNavigation(body);
  }

  // And the forms a browser reads as text are inert outside a template too.
  for (const body of [`<iframe>${PAYLOAD}</iframe>`, `<textarea>${PAYLOAD}</textarea>`]) {
    acceptsStrict(body);
    acceptsNavigation(body);
  }
});

test('repro_FT-R4-03: template content inside head is not an active-content hole', () => {
  // The one place the two readings meet, stated rather than assumed. The nonce
  // allowance is keyed on the `<head>` byte range, so a nonce-carried JSON-LD data
  // block written inside a template in `<head>` is allowed — and that is safe in
  // *both* readings, because a `application/ld+json` element never executes, in
  // the document or in a clone of it. Nothing here weakens the script rule: the
  // same shape with an executable type is refused, and outside `<head>` it is
  // refused whatever its type.
  assert.doesNotThrow(() =>
    validateStrictCspDocument(
      document('', '<template><script type="application/ld+json" nonce="n">{"a":1}</script></template>'),
      { policy: strict, cspNonce: 'n' },
    ),
  );
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('', '<template><script nonce="n">window.__r4 = true;</script></template>'),
        { policy: strict, cspNonce: 'n' },
      ),
    /rejects inline script tags/,
  );
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('<template><script type="application/ld+json" nonce="n">{"a":1}</script></template>'),
        { policy: strict, cspNonce: 'n' },
      ),
    /rejects inline script tags/,
  );
});

test('repro_FT-R4-03: the template element itself is ordinary HTML', () => {
  // A `template` start tag is scanned like any other element, so its own
  // attributes are screened by the same rules: a handler on the `template` is
  // refused, and a handler-free one with an HTML namespace payload is not.
  const dom = new JSDOM(document('<template id="t"></template>'));
  try {
    assert.equal(
      dom.window.document.querySelector('template')?.namespaceURI,
      XHTML_NAMESPACE,
    );
  } finally {
    dom.window.close();
  }

  refusesStrict('<template onclick="alert(1)"><p>row</p></template>');
  refusesNavigation('<template onclick="alert(1)"><p>row</p></template>');
  acceptsStrict('<template id="t"><p>row</p></template>');
  acceptsNavigation('<template id="t"><p>row</p></template>');
});
