// repro_THE-3834 — the head/JSON-LD boundaries, decided rather than left open, with
// the evidence each decision rests on.
//
// Three boundaries meet in one place, and each is pinned here:
//
// 1. *The head exemption is a byte range, not a tree position.* A nonce-carried
//    `application/ld+json` script between `<head>` and `</head>` is admitted
//    wherever it sits in those bytes, so one inside a `<template>` in head is
//    admitted too. **Retained, and documented as exactly that.** Tree-position
//    precision would buy nothing: the exempted type is a data block in every engine,
//    and a *clone* of template content is still a data block, so the admitted
//    element executes nowhere. Google Chrome 159.0.8154.59 headless, on
//    `<head><template><script type="application/ld+json" nonce="abc">…</script></template>…`:
//    the document holds no script from the template, `template.content` holds one,
//    `template.content.parentNode` is `null`, and importing the content into the
//    document and appending it runs nothing. The bound is asserted below: an
//    *executable* script inside a template in head is still refused, whatever its
//    nonce.
// 2. *`application/ld+json; charset=utf-8` is inert and refused.* Retained as the
//    narrow, documented over-strictness it already was: the allowance is the one
//    spelling the head primitive emits, and reading `type` as a MIME essence here
//    would widen the exemption to parameter parsing. A caller writing the parameter
//    is refused and can drop it. Nothing executable is admitted by the narrow rule.
// 3. *`readScriptMediaType` trimmed with `String.prototype.trim`.* That trims
//    U+00A0 NO-BREAK SPACE, which a MIME parser does not treat as whitespace, so
//    `type="text/javascript\u00A0"` read as `text/javascript` and was refused as an
//    executable classic script. Browser evidence (Chrome 159.0.8154.59 headless,
//    one inline script appended per spelling): `text/javascript` and
//    `text/javascript ` (ASCII space) run; `text/javascript\u00A0`,
//    `\u00A0text/javascript`, and every parameterised spelling do not. The trim is
//    now ASCII whitespace only — the refusal stays on what a browser executes.
//
// The eighth control is the mirror: the testing harness and the production validator
// must keep answering the same `type` question, which is what the harness comment
// claims and what a divergence would break.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';
import { assertStrictCspDocument } from '../../src/testing/index.js';

const REQUEST_NONCE = 'r5n0nce+/value';

const strictPolicy = { inlineScripts: false, inlineStyles: true } as const;

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

function jsonLd(type = 'application/ld+json', nonce = REQUEST_NONCE, body = '{"@type":"WebPage"}'): string {
  return `<script type="${type}" nonce="${nonce}">${body}</script>`;
}

function strictVerdict(head: string): 'accepted' | 'refused' {
  try {
    validateStrictCspDocument(document('', head), {
      policy: strictPolicy,
      cspNonce: REQUEST_NONCE,
    });
    return 'accepted';
  } catch {
    return 'refused';
  }
}

/** The testing harness's answer for the same head. */
async function harnessVerdict(head: string): Promise<'accepted' | 'refused'> {
  try {
    await assertStrictCspDocument(document('', head), { cspNonce: REQUEST_NONCE });
    return 'accepted';
  } catch {
    return 'refused';
  }
}

/** The navigation screen under a policy that blocks inline script but allows styles. */
function navigationPolicy() {
  const policy = cspInlinePolicyFromHeader(
    `default-src 'self'; script-src 'nonce-${REQUEST_NONCE}'; script-src-attr 'none'; style-src 'unsafe-inline'`,
  );
  assert.notEqual(policy, null);
  assert.equal(policy!.inlineScriptsAllowed, false);
  return policy!;
}

function acceptsNavigation(html: string): void {
  assert.doesNotThrow(
    () => validateFaceNavigationCspDocument(html, navigationPolicy()),
    `expected the SPA navigation screen to accept: ${html}`,
  );
}

function refusesNavigation(html: string): void {
  assert.throws(
    () => validateFaceNavigationCspDocument(html, navigationPolicy()),
    /refused to inject/,
    `expected the SPA navigation screen to refuse: ${html}`,
  );
}

/** The shape a parsed document reports for this markup, plus what it holds. */
function parsed(head: string, body = ''): {
  documentScripts: number;
  templateScripts: number;
  templateContentDetached: boolean;
  typeProperties: string[];
} {
  const dom = new JSDOM(document(body, head));
  try {
    const doc = dom.window.document;
    const template = doc.querySelector('template');
    return {
      documentScripts: doc.querySelectorAll('script').length,
      templateScripts: template === null ? 0 : template.content.querySelectorAll('script').length,
      templateContentDetached: template === null ? false : template.content.parentNode === null,
      typeProperties: Array.from(doc.querySelectorAll('script')).map((script) => script.type),
    };
  } finally {
    dom.window.close();
  }
}

test('repro_THE-3834: the JSON-LD head allowance is the type, wherever it sits in the bytes', () => {
  // Admitted: the allowance itself, and the same element one level down in a
  // template in head — the boundary that is retained on purpose.
  assert.equal(strictVerdict(jsonLd()), 'accepted');
  assert.equal(strictVerdict(`<template>${jsonLd()}</template>`), 'accepted');

  // The shape a parser gives that markup, and why admitting it is harmless: the
  // script is in the template's detached content, and nothing runs.
  const shape = parsed(`<template>${jsonLd()}</template>`);
  assert.equal(shape.documentScripts, 0, 'the template script is not a document script');
  assert.equal(shape.templateScripts, 1, 'it is in template.content');
  assert.equal(shape.templateContentDetached, true, 'template.content is detached');

  // The bound: the allowance is the *type*, so an executable script inside a
  // template in head is still refused, nonce or no nonce.
  assert.equal(strictVerdict(`<template><script nonce="${REQUEST_NONCE}">window.__r5 = 1;</script></template>`), 'refused');
  assert.equal(strictVerdict('<template><script>window.__r5 = 1;</script></template>'), 'refused');
  assert.equal(
    strictVerdict(`<template><script type="text/javascript" nonce="${REQUEST_NONCE}">window.__r5 = 1;</script></template>`),
    'refused',
  );

  // And it is still head-bounded: the same data block in the body is refused.
  assert.equal(strictVerdict(''), 'accepted');
  assert.throws(
    () =>
      validateStrictCspDocument(document(jsonLd()), {
        policy: strictPolicy,
        cspNonce: REQUEST_NONCE,
      }),
    /rejects inline script tags/,
  );
  assert.equal(strictVerdict(jsonLd('application/ld+json', 'a-different-nonce')), 'refused');
  assert.equal(strictVerdict('<script type="application/ld+json">{"@type":"WebPage"}</script>'), 'refused');
});

test('repro_THE-3834: a parameterised inert type stays refused, and admits nothing else', () => {
  // Retained over-strictness, pinned: a browser treats this as the same inert data
  // block, and the allowance is the single spelling the head primitive emits.
  for (const type of [
    'application/ld+json; charset=utf-8',
    'application/ld+json;charset=utf-8',
    ' application/ld+json',
    'application/ld+json ',
    'application/ld+json\u00A0',
  ]) {
    assert.equal(strictVerdict(jsonLd(type)), 'refused', `expected the strict validator to refuse type="${type}"`);
    // A parsed document reports the parameterised type as the data block it is.
    const shape = parsed(jsonLd(type));
    assert.equal(shape.typeProperties.length, 1, `expected one script for type="${type}"`);
    const [parsedType] = shape.typeProperties;
    assert.ok(parsedType, `expected the parser to report a type for type="${type}"`);
    assert.match(
      parsedType.toLowerCase(),
      /ld\+json/,
      `expected the parser to report an ld+json type for type="${type}"`,
    );
  }

  // Never an executable type: a parameterised JavaScript type is not admitted by the
  // allowance, and the navigation screen refuses it outright.
  assert.equal(strictVerdict(jsonLd('text/javascript;charset=utf-8')), 'refused');
  refusesNavigation(`<script type="text/javascript;charset=utf-8">window.__r5 = 1;</script>`);
});

test('repro_THE-3834: the media-type trim is ASCII whitespace, not String.trim', () => {
  // Refused: a classic script, however its type is spelled with ASCII whitespace.
  refusesNavigation('<script>window.__r5 = 1;</script>');
  refusesNavigation('<script type="text/javascript">window.__r5 = 1;</script>');
  refusesNavigation('<script type="text/javascript ">window.__r5 = 1;</script>');
  refusesNavigation('<script type="TEXT/JAVASCRIPT">window.__r5 = 1;</script>');
  refusesNavigation(`<script type="text/javascript" nonce="not-${REQUEST_NONCE}">window.__r5 = 1;</script>`);

  // Admitted: U+00A0 is not whitespace to a MIME parser, so these are data blocks
  // and no engine runs them. `trim()` used to strip it and refuse an inert element.
  acceptsNavigation('<script type="text/javascript\u00A0">window.__r5 = 1;</script>');
  acceptsNavigation('<script type="\u00A0text/javascript">window.__r5 = 1;</script>');
  acceptsNavigation('<script type="application/ld+json\u00A0">{"@type":"WebPage"}</script>');

  // The parser agrees on the value, which is what makes the reading above possible.
  const shape = parsed('<script type="text/javascript\u00A0">window.__r5 = 1;</script>');
  assert.deepEqual(shape.typeProperties, ['text/javascript\u00A0']);

  // An executable type that carries the granted nonce is still not refused — the
  // destination ran it under its own policy — and one that does not is.
  acceptsNavigation(`<script type="text/javascript" nonce="${REQUEST_NONCE}">window.__r5 = 1;</script>`);
});

test('repro_THE-3834: production and the testing harness read `type` the same way', async () => {
  // The harness comment claims the two readings agree; this is the control that
  // keeps the claim true. Head JSON-LD scripts, one spelling each.
  for (const type of [
    'application/ld+json',
    'application/ld+json; charset=utf-8',
    'application/ld+json;charset=utf-8',
    ' application/ld+json',
    'application/ld+json ',
    'application/ld+json\u00A0',
    'application/ld&#43;json',
    'APPLICATION/LD+JSON',
    'text/javascript',
    'module',
    '',
  ]) {
    const head = `<script type="${type}" nonce="${REQUEST_NONCE}">{"@type":"WebPage"}</script>`;
    assert.equal(
      await harnessVerdict(head),
      strictVerdict(head),
      `the harness and the validator must agree on type="${type}"`,
    );
  }

  // A nonce mismatch is one answer in both readings.
  const mismatched = '<script type="application/ld+json" nonce="another">{"@type":"WebPage"}</script>';
  assert.equal(await harnessVerdict(mismatched), 'refused');
  assert.equal(strictVerdict(mismatched), 'refused');
});
