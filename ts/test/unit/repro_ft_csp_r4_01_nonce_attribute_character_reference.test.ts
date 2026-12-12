// repro_FT-R4-01 — the nonce an element carries is the *parsed* attribute value.
//
// The residual: both strict-CSP consumers compared the `nonce` attribute as raw
// markup. A browser resolves character references in an attribute value before it
// compares anything, so `nonce="a&#47;b"` is the nonce `a/b`. A destination policy
// granting `'nonce-a/b'` therefore ran that element, while FaceTheory read the raw
// markup `a&#47;b`, decided the value was not the granted one, and refused:
//
// - the whole-document strict validator refused a `<head>` JSON-LD data block that
//   carried the request nonce, because the raw value was not the request nonce;
// - the SPA navigation screen refused an inline script the destination had served
//   under its own policy.
//
// Both refusals are over-rejection of a document a browser renders and runs
// exactly as its destination policy allows, and both are the same defect: a
// comparison against markup instead of against the parsed value.
//
// Parser evidence (jsdom, and the same markup through Google Chrome headless: an
// element's `nonce` property reads the decoded value):
//
//   nonce="a&#47;b"      -> element.nonce === "a/b"  -> granted by 'nonce-a/b'
//   nonce="a&#x2F;b"     -> element.nonce === "a/b"
//   nonce="a&sol;b"      -> element.nonce === "a/b"
//   nonce="a&#47;b&#32;" -> element.nonce === "a/b " -> grants nothing
//   nonce="a&amp;#47;b"  -> element.nonce === "a&#47;b" -> one decode only
//
// At the base tree the two controls marked failing-first below fail and every
// refusal control passes: the whole-document strict validator and the
// document-string navigation screen both compared raw markup. The *snapshot*
// navigation path already saw the decoded value, because it screens the output of
// a real parse — which is why the end-to-end control passes on both trees and is
// recorded as a consistency control rather than as failing-first evidence.
//
// The fix decodes before the comparison in both consumers, and bounds the decode
// to the references that can matter for a base64 nonce value (`&plus;`, `&sol;`,
// `&equals;`, `&lowbar;`/`&UnderBar;`) plus every numeric reference. Nothing else
// about the nonce reading changes: the comparison is still exact, untrimmed, and
// case-sensitive, an empty attribute still grants nothing, and a decoded nonce
// still does not admit executable content — only the nonce-carried head JSON-LD
// data block, which is the one element the allowance exists for.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';
import { fetchFaceNavigationSnapshot } from '../../src/spa.js';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

/** The `nonce` property the parser gives the first element that carries one. */
function parsedNonce(html: string): string | null {
  const dom = new JSDOM(html);
  try {
    const element = dom.window.document.querySelector('[nonce]');
    return element === null ? null : (element as HTMLElement).nonce ?? null;
  } finally {
    dom.window.close();
  }
}

interface StrictPolicy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

const strict: StrictPolicy = { inlineScripts: false, inlineStyles: true };

/** The strict validator, with the request nonce a JSON-LD head script must carry. */
function strictWithNonce(head: string, nonce: string, body = ''): void {
  validateStrictCspDocument(document(body, head), {
    policy: strict,
    cspNonce: nonce,
  });
}

function acceptsStrictNonce(head: string, nonce: string): void {
  assert.doesNotThrow(
    () => strictWithNonce(head, nonce),
    `expected the strict-CSP validator to accept the head script: ${head}`,
  );
}

function refusesStrictNonce(head: string, nonce: string): void {
  assert.throws(
    () => strictWithNonce(head, nonce),
    `expected the strict-CSP validator to refuse the head script: ${head}`,
  );
}

/** A destination policy that restricts inline content to one granted nonce. */
function navigationPolicy(grantedNonce: string) {
  const policy = cspInlinePolicyFromHeader(
    `default-src 'self'; script-src 'nonce-${grantedNonce}'; script-src-attr 'none'; style-src 'none'`,
  );
  assert.notEqual(policy, null);
  assert.equal(policy!.inlineScriptsAllowed, false);
  return policy!;
}

function acceptsNavigation(body: string, grantedNonce: string): void {
  assert.doesNotThrow(
    () => validateFaceNavigationCspDocument(document(body), navigationPolicy(grantedNonce)),
    `expected the SPA navigation screen to accept: ${body}`,
  );
}

function refusesNavigation(body: string, grantedNonce: string): void {
  assert.throws(
    () => validateFaceNavigationCspDocument(document(body), navigationPolicy(grantedNonce)),
    /refused to inject/,
    `expected the SPA navigation screen to refuse ${body} for nonce ${grantedNonce}`,
  );
}

/**
 * A granted nonce value in the CSP `base64-value` grammar — `/`, `+`, `_` and
 * padding are the value's own characters, and padding may only end it.
 */
const GRANTED = 'a/b+c_d';
/** A granted value that ends in base64 padding, so `&equals;` is exercised. */
const GRANTED_PADDED = 'Zz9+/=';

test('repro_FT-R4-01: a reference-encoded nonce is the nonce the parser reads', () => {
  // The parsed value behind every accepted spelling below. If an encoder or a
  // parser changed this, the controls that follow would be testing nothing.
  assert.equal(parsedNonce('<script nonce="a&#47;b"></script>'), 'a/b');
  assert.equal(parsedNonce('<script nonce="a&#x2F;b"></script>'), 'a/b');
  assert.equal(parsedNonce('<script nonce="a&sol;b"></script>'), 'a/b');
  assert.equal(parsedNonce('<script nonce="a&#47b"></script>'), 'a/b');
  assert.equal(parsedNonce('<script nonce="a&amp;#47;b"></script>'), 'a&#47;b');
  assert.equal(parsedNonce('<script nonce="a&#47;b&#32;"></script>'), 'a/b ');
});

test('repro_FT-R4-01: the strict validator matches the decoded head nonce', () => {
  // Failing-first: each of these carries the request nonce and was refused on raw
  // markup, so each refused the whole document a browser renders.
  for (const spelling of [
    'a&#47;b+c_d',
    'a&#x2F;b+c_d',
    'a&#x2f;b+c_d',
    'a&sol;b+c_d',
    'a&#047;b+c_d',
    'a&#47b+c_d',
    'a/b&#43;c_d',
    'a/b&plus;c_d',
    'a/b+c&#95;d',
    'a/b+c&lowbar;d',
    'a/b+c&UnderBar;d',
    'a&#47;b&#43;c&#95;d',
  ] as const) {
    acceptsStrictNonce(
      `<script type="application/ld+json" nonce="${spelling}">{"@type":"WebPage"}</script>`,
      GRANTED,
    );
  }

  // The padding character and the named `&equals;` form, on a value that ends
  // in padding: the request nonce itself is `Zz9+/=`.
  for (const spelling of ['Zz9&#43;&#47;&#61;', 'Zz9&plus;&sol;&equals;', 'Zz9+/&#61;'] as const) {
    acceptsStrictNonce(
      `<script type="application/ld+json" nonce="${spelling}">{"@type":"WebPage"}</script>`,
      GRANTED_PADDED,
    );
  }
});

test('repro_FT-R4-01: the navigation screen matches the decoded element nonce', () => {
  // The same fix through the destination-policy consumer: the destination granted
  // this value, so the destination ran the script and the screen cannot attribute
  // a violation to the page it fetched.
  for (const spelling of [
    'a&#47;b+c_d',
    'a&#x2F;b+c_d',
    'a&sol;b+c_d',
    'a/b&#43;c_d',
    'a/b+c&lowbar;d',
  ] as const) {
    acceptsNavigation(`<script nonce="${spelling}">window.__r4 = 1;</script>`, GRANTED);
  }
  acceptsNavigation('<script nonce="Zz9&plus;&sol;&equals;">x()</script>', GRANTED_PADDED);
});

test('repro_FT-R4-01: a wrong, padded, or re-cased decoded value is still refused', () => {
  // Decoding is not trimming and not case folding: each value below is a value
  // the policy does not name, so the element is inline script the destination
  // blocked and the head script is not the request nonce.
  for (const spelling of [
    'a&#47;c', // decodes to a different value
    'a&#47;b+c_d&#32;', // decodes with a trailing space; the comparison is untrimmed
    '&#32;a&#47;b+c_d', // decodes with a leading space
    'a&#47;b+c_d&Tab;', // a reference to a tab is still padding the comparison sees
    'A&#47;B+c_d', // a nonce is base64 and matched case-sensitively
    'a&#47;b+C_d',
    'a&#47;b+c_dd', // a suffix
    'a&#47;b+c_', // a prefix of the granted value
    'a&#47;&#47;b+c_d', // two references, one extra character
  ] as const) {
    refusesStrictNonce(
      `<script type="application/ld+json" nonce="${spelling}">{"@type":"WebPage"}</script>`,
      GRANTED,
    );
    refusesNavigation(`<script nonce="${spelling}">window.__r4 = 1;</script>`, GRANTED);
  }
});

test('repro_FT-R4-01: malformed or non-decoding references stay literal', () => {
  // A reference the parser does not resolve leaves text behind, and text is not
  // the granted value. `&solb` has no semicolon, `&#xZ;` has no digits, a
  // double-encoded reference decodes once, and a null value becomes the
  // replacement character.
  for (const spelling of [
    'a&solb+c_d',
    'a&#xZ;b+c_d',
    'a&amp;#47;b+c_d',
    'a&#0;b+c_d',
    'a&#x2F;&#x2F;b+c_d',
    'a&#47',
    'a&#47;b&plusc_d',
  ] as const) {
    refusesStrictNonce(
      `<script type="application/ld+json" nonce="${spelling}">{"@type":"WebPage"}</script>`,
      GRANTED,
    );
    refusesNavigation(`<script nonce="${spelling}">window.__r4 = 1;</script>`, GRANTED);
  }
});

test('repro_FT-R4-01: decoding a nonce admits no executable content', () => {
  // The allowance is the head JSON-LD data block and nothing else. A decoded
  // matching nonce on an ordinary inline script is still refused, and so is a
  // JSON-LD script outside `<head>`.
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('', '<script nonce="a&#47;b+c_d">window.__r4 = 1;</script>'),
        { policy: strict, cspNonce: GRANTED },
      ),
    /rejects inline script tags/,
  );
  assert.throws(
    () =>
      validateStrictCspDocument(
        document('<script type="application/ld+json" nonce="a&#47;b+c_d">{"a":1}</script>'),
        { policy: strict, cspNonce: GRANTED },
      ),
    /rejects inline script tags/,
  );
  // An external script is not inline, so a matching decoded nonce adds nothing
  // there either: the element was and stays accepted.
  acceptsNavigation('<script nonce="a&#47;b+c_d" src="/app.js"></script>', GRANTED);
});

test('repro_FT-R4-01: the nonce readings that already worked are unchanged', () => {
  // A literal matching nonce, an absent nonce, an empty nonce, and a policy that
  // names no nonce.
  acceptsStrictNonce(
    `<script type="application/ld+json" nonce="${GRANTED}">{"a":1}</script>`,
    GRANTED,
  );
  refusesStrictNonce('<script type="application/ld+json">{"a":1}</script>', GRANTED);
  refusesStrictNonce('<script type="application/ld+json" nonce="">{"a":1}</script>', GRANTED);

  acceptsNavigation(`<script nonce="${GRANTED}">x()</script>`, GRANTED);
  refusesNavigation('<script>x()</script>', GRANTED);
  refusesNavigation('<script nonce="">x()</script>', GRANTED);
  refusesNavigation('<script nonce="a&#47;b+c_d">x()</script>', 'other');

  // A nonce source spelled with a reference is not a base64 value, so the policy
  // grants nothing at all and no spelling of the element satisfies it.
  const referencedPolicy = cspInlinePolicyFromHeader("script-src 'nonce-a&#47;b'");
  assert.deepEqual(referencedPolicy?.scriptNonceSources, []);
  assert.throws(
    () =>
      validateFaceNavigationCspDocument(
        document('<script nonce="a&#47;b">x()</script>'),
        referencedPolicy!,
      ),
    /refused to inject/,
  );
});

test('repro_FT-R4-01: decoding does not reach any other attribute reading', () => {
  // The decoder is used for the nonce comparison and nowhere else, so URL
  // screening reads its attribute values exactly as before. These are the forms
  // the screen already accepted and still accepts.
  for (const body of [
    '<a href="/docs/a&#46;html">doc</a>',
    '<script src="/assets/app&#46;js"></script>',
    '<script type="text/template"><p>row</p></script>',
    '<svg><script href="/assets/sprite.js"></script></svg>',
  ] as const) {
    acceptsNavigation(body, GRANTED);
  }
});

test('repro_FT-R4-01: the end-to-end navigation path accepts a decoded nonce', async () => {
  // Not failing-first: `fetchFaceNavigationSnapshot` screens serialized parsed
  // output, where the parser has already resolved the reference this fix resolves
  // in the string path. The control pins that the two paths agree on the value a
  // browser reads, so the fix cannot make the string path stricter or looser than
  // the path that always had the parsed value.
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });
  const fetcherFor = (body: string, csp: string) => async () =>
    new Response(document(body), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': csp,
      },
    });

  try {
    const header = "default-src 'self'; script-src 'nonce-a/b+c_d'";

    // Failing-first end to end: the destination grants `a/b+c_d`, the element
    // carries it as a reference, and the fetched page is one the destination ran.
    const snapshot = await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: fetcherFor('<script nonce="a&#47;b+c_d">window.__r4 = 1;</script>', header),
      loadExternalHydration: false,
    });
    assert.deepEqual(snapshot.csp?.scriptNonceSources, ['a/b+c_d']);

    await assert.rejects(
      () =>
        fetchFaceNavigationSnapshot('http://localhost/next', {
          allowedOrigin: 'http://localhost',
          parser: new dom.window.DOMParser(),
          fetcher: fetcherFor('<script nonce="a&#47;c">window.__r4 = 1;</script>', header),
          loadExternalHydration: false,
        }),
      /refused to inject an inline script element/,
    );
  } finally {
    dom.window.close();
  }
});
