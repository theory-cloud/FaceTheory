// repro_FT-R4-02 — a script `type` is the *parsed* attribute value, read as the
// MIME type a browser reads.
//
// The residual: both strict-CSP consumers compared the `type` attribute as raw
// markup. A browser resolves character references in an attribute value before
// any script step reads `type`, so `type="application/ld&#43;json"` is
// `application/ld+json`. Two answers were wrong, in opposite directions:
//
// - Over-rejection. The strict validator refused a nonce-carried `<head>` JSON-LD
//   data block whose `type` was written with a reference, because the raw value
//   was not `application/ld+json`. The data block is inert in every browser, and
//   the allowance exists for exactly this element.
// - Acceptance gap. The SPA navigation screen decides "executable" by looking the
//   media type up in a list, so `type="text&#47;javascript"` and
//   `type="text/javascript&#59;charset=utf-8"` read as data blocks and were
//   admitted — while a browser executes both, and the destination's own policy
//   blocked them. The literal spellings of the same two types were refused, so
//   the screen disagreed with itself about one type.
//
// Parser evidence (jsdom, and the same shapes through Google Chrome headless: the
// `type` property and the MIME type both read the decoded value):
//
//   type="application/ld&#43;json"        -> application/ld+json   (data block)
//   type="text&#47;javascript"            -> text/javascript       (classic, runs)
//   type="text/javascript&#59;charset=x"  -> text/javascript       (classic, runs)
//   type="&#116;ext/javascript"           -> text/javascript       (classic, runs)
//   type="application/ld+json; charset=x" -> application/ld+json   (data block)
//
// The fix decodes before the comparison in both consumers. The strict validator's
// allowance is narrowed to the one spelling the head primitive emits — exact,
// case-insensitive, untrimmed, with no MIME parameter reading — and that bound is
// a documented over-strictness, pinned below: a `type` that carries a `; charset=`
// parameter is inert and is still refused. The navigation screen reads the media
// type the browser reads (decoded value, essence before the first `;`, ASCII
// whitespace around it). No other script type becomes accepted, and executable
// content is never admitted.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

/** The `type` property the parser gives the first script that carries one. */
function parsedType(head: string): string | null {
  const dom = new JSDOM(document('', head));
  try {
    const script = dom.window.document.querySelector('script');
    return script === null ? null : script.getAttribute('type');
  } finally {
    dom.window.close();
  }
}

const REQUEST_NONCE = 'r4n0nce+/value';

interface StrictPolicy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

const strict: StrictPolicy = { inlineScripts: false, inlineStyles: true };

function headScript(type: string | null, body = '{"@type":"WebPage"}'): string {
  const typeAttribute = type === null ? '' : ` type="${type}"`;
  return `<script${typeAttribute} nonce="${REQUEST_NONCE}">${body}</script>`;
}

/** The strict validator with the request nonce the head data block must carry. */
function validateHead(head: string): void {
  validateStrictCspDocument(document('', head), {
    policy: strict,
    cspNonce: REQUEST_NONCE,
  });
}

function acceptsStrictHead(head: string): void {
  assert.doesNotThrow(
    () => validateHead(head),
    `expected the strict-CSP validator to accept the head script: ${head}`,
  );
}

function refusesStrictHead(head: string): void {
  assert.throws(
    () => validateHead(head),
    `expected the strict-CSP validator to refuse the head script: ${head}`,
  );
}

/** A destination policy that restricts inline content and grants this nonce. */
function navigationPolicy() {
  const policy = cspInlinePolicyFromHeader(
    `default-src 'self'; script-src 'nonce-${REQUEST_NONCE}'; script-src-attr 'none'; style-src 'none'`,
  );
  assert.notEqual(policy, null);
  assert.equal(policy!.inlineScriptsAllowed, false);
  return policy!;
}

function acceptsNavigation(body: string): void {
  assert.doesNotThrow(
    () => validateFaceNavigationCspDocument(document(body), navigationPolicy()),
    `expected the SPA navigation screen to accept: ${body}`,
  );
}

function refusesNavigation(body: string): void {
  assert.throws(
    () => validateFaceNavigationCspDocument(document(body), navigationPolicy()),
    /refused to inject/,
    `expected the SPA navigation screen to refuse: ${body}`,
  );
}

test('repro_FT-R4-02: the type attribute is the value the parser reads', () => {
  // The parser evidence the two readings below rest on.
  assert.equal(parsedType(headScript('application/ld&#43;json')), 'application/ld+json');
  assert.equal(parsedType(headScript('application&sol;ld&plus;json')), 'application/ld+json');
  assert.equal(parsedType(headScript('text&#47;javascript')), 'text/javascript');
  assert.equal(parsedType(headScript('&#116;ext/javascript')), 'text/javascript');
  assert.equal(
    parsedType(headScript('text/javascript&#59;charset=utf-8')),
    'text/javascript;charset=utf-8',
  );
  assert.equal(
    parsedType(headScript('application/ld+json; charset=utf-8')),
    'application/ld+json; charset=utf-8',
  );
});

test('repro_FT-R4-02: the strict validator matches the decoded JSON-LD type', () => {
  // Failing-first: each of these is the nonce-carried inert data block the
  // allowance exists for, and each was refused on raw markup.
  for (const type of [
    'application/ld&#43;json',
    'application/ld&#x2B;json',
    'application/ld&plus;json',
    'application&#47;ld+json',
    'application&sol;ld&plus;json',
    'application&#x2F;ld&#x2B;json',
    'application/ld&#43;json&#32;'.replace('&#32;', ''),
    'APPLICATION/LD&#43;JSON',
    'Application&sol;Ld&plus;Json',
    '&#97;pplication/ld+json',
  ] as const) {
    acceptsStrictHead(headScript(type));
  }
});

test('repro_FT-R4-02: every other decoded type stays refused', () => {
  // The allowance is the JSON-LD data block and nothing else. Executable types,
  // data blocks of other types, and near-misses are all refused, whether the
  // spelling is literal or reference-encoded.
  for (const type of [
    'text/javascript',
    'text&#47;javascript',
    '&#116;ext/javascript',
    'module',
    '&#109;odule',
    'application/json',
    'application&#47;json',
    'text/template',
    'text&#47;template',
    'application/ld+json5',
    'application/ld+jsonx',
    'xapplication/ld+json',
    'application/ld',
    'application/ld+json;',
    'application&#47;ld+json&#59;',
    ' application/ld+json',
    '&#32;application/ld+json',
    'application/ld+json ',
    '&#9;application/ld+json',
    'application/ld&plusjson',
    'application/ld&#xZ;json',
    'application&amp;#43;json',
    'application/ld+json&#0;',
    '',
  ] as const) {
    refusesStrictHead(headScript(type));
  }

  // An absent type is the classic script: refused, exactly as before.
  refusesStrictHead(headScript(null, 'window.__r4 = 1;'));
});

test('repro_FT-R4-02: the narrowed allowance refuses a parameterized type', () => {
  // The documented over-strictness this row keeps, pinned so it cannot widen or
  // drift silently. A browser reads both of these as `application/ld+json`, so
  // neither executes; the allowance is narrowed to the spelling the head primitive
  // emits, and a caller that writes the parameter is refused.
  //
  // The bound is the point: this is over-rejection of inert markup, not of
  // anything a browser runs, and it is the only over-rejection the row adds.
  for (const type of [
    'application/ld+json; charset=utf-8',
    'application/ld+json&#59;charset=utf-8',
    'application/ld+json;charset=utf-8',
  ] as const) {
    refusesStrictHead(headScript(type));
  }

  // The same value with the parameter removed is accepted, so the refusal is the
  // parameter and nothing else about the document.
  acceptsStrictHead(headScript('application/ld+json'));
});

test('repro_FT-R4-02: an encoded executable type is refused by the screen', () => {
  // Failing-first acceptance gap: each of these executes at the destination and
  // each was admitted, because the raw markup was not a known executable type.
  for (const type of [
    'text&#47;javascript',
    'text&sol;javascript',
    'text&#x2F;javascript',
    '&#116;ext/javascript',
    'text&#47;javascript&#59;charset=utf-8',
    'text/javascript&#59;charset=utf-8',
    'application&sol;javascript',
    'application&#47;x-javascript',
    'text&sol;jscript',
    'module&#59;',
    '&Tab;text/javascript',
    '&#32;module',
    'TEXT&#47;JAVASCRIPT',
  ] as const) {
    refusesNavigation(`<script type="${type}" nonce="other">window.__r4 = 1;</script>`);
    // With no nonce at all, too: the element is inline script either way.
    refusesNavigation(`<script type="${type}">window.__r4 = 1;</script>`);
  }
});

test('repro_FT-R4-02: the screen keeps refusing what it already refused', () => {
  // The literal spellings of the same types, which the screen refused before the
  // fix and refuses now.
  for (const type of [
    'text/javascript',
    'text/javascript; charset=utf-8',
    'module',
    'application/javascript',
    'text/ecmascript',
    'text/livescript',
    '',
  ] as const) {
    refusesNavigation(`<script type="${type}">window.__r4 = 1;</script>`);
  }
  // An absent type is the classic script.
  refusesNavigation('<script>window.__r4 = 1;</script>');
  // And a granted nonce still has to match, whatever the type reads as.
  acceptsNavigation(`<script type="text&#47;javascript" nonce="${REQUEST_NONCE}">x()</script>`);
});

test('repro_FT-R4-02: a data block stays a data block, encoded or not', () => {
  // The other direction of the media-type reading: decoding must not turn an
  // inert type into an executable one. Every type here is inert in a browser, so
  // none is refused, and no nonce is needed for any of them.
  for (const type of [
    'application/ld+json',
    'application/ld&#43;json',
    'application/json',
    'application&#47;json',
    'text/template',
    'text&#47;template',
    'importmap',
    'text/x-handlebars-template',
  ] as const) {
    acceptsNavigation(`<script type="${type}">{"a":1}</script>`);
  }
});

test('repro_FT-R4-02: the type reading does not reach the other rules', () => {
  // Decoding is used for the `type` comparison only. The head rules the rows
  // before this one fixed are unchanged: a matching decoded nonce is still
  // required, the data block must still be inside `<head>`, and a body script is
  // refused whatever its type.
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('', '<script type="application/ld&#43;json">{"a":1}</script>'),
        { policy: strict, cspNonce: REQUEST_NONCE },
      ),
    /rejects inline script tags/,
  );
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('', '<script type="application/ld&#43;json" nonce="other">{"a":1}</script>'),
        { policy: strict, cspNonce: REQUEST_NONCE },
      ),
    /rejects inline script tags/,
  );
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('<script type="application/ld&#43;json" nonce="' + REQUEST_NONCE + '">{"a":1}</script>'),
        { policy: strict, cspNonce: REQUEST_NONCE },
      ),
    /rejects inline script tags/,
  );
  // A script with `src` is external in HTML whatever its type says.
  acceptsNavigation(`<script type="text&#47;javascript" src="/app.js"></script>`);
});
