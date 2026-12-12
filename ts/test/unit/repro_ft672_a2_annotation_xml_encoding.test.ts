// repro_FT672-A2 — `annotation-xml` is an HTML integration point only for an
// exact HTML encoding, and the encoding is not trimmed.
//
// The residual: the foreign-content classifier read the `encoding` attribute
// with `String(value).trim().toLowerCase()`, so `encoding=" text/html "` — a
// value a browser compares as-is and rejects — was read as an HTML encoding. The
// element then became an HTML integration point, a `style` or `title` inside it
// was read as HTML raw text, and the markup in that body was never scanned. A
// browser keeps the element foreign, so that body is markup: a handler-bearing
// element inside it is live content that both enforcement consumers accepted.
//
// A browser's test is an ASCII case-insensitive *exact* match against
// `text/html` or `application/xhtml+xml`. Two things follow, and both are pinned
// here: surrounding whitespace makes the value different (so the padding must not
// be trimmed away), and a longer value that merely starts with an HTML encoding
// is different too (so the comparison must not become a prefix match). The case
// folding that the rules *do* allow stays, on both encodings.
//
// The parser evidence comes first: a real HTML parser is asked which namespace it
// gives the child of each shape, and the scans are held to that reading.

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

/**
 * `encoding` values that are not an HTML encoding: the padding a trim() folded
 * away, a longer value that starts with one, and the empty and absent forms.
 */
const NOT_HTML_ENCODINGS = [
  ' text/html ',
  'text/html ',
  ' text/html',
  '\ttext/html',
  'text/html\t',
  '\ntext/html',
  'text/html\r\n',
  '\u000Ctext/html',
  ' application/xhtml+xml ',
  '\tapplication/xhtml+xml\t',
  ' text/HTML ',
  'text/html5',
  'text/html;charset=utf-8',
  'application/xhtml+xml;charset=utf-8',
  '',
] as const;

/** `encoding` values that are an HTML encoding, including the legal case variants. */
const HTML_ENCODINGS = [
  'text/html',
  'TEXT/HTML',
  'Text/Html',
  'application/xhtml+xml',
  'APPLICATION/XHTML+XML',
  'Application/Xhtml+Xml',
] as const;

function annotationXml(encoding: string, inner: string): string {
  return `<math><annotation-xml encoding="${encoding}">${inner}</annotation-xml></math>`;
}

/** The `style`/`title` carriers whose body is raw text only under an HTML encoding. */
const WRAPPERS = ['style', 'title'] as const;

/** Parses `body` the way a browser does and returns the elements with a handler. */
function handledElements(body: string): string[] {
  const dom = new JSDOM(document(body));
  try {
    return [...dom.window.document.querySelectorAll('*')]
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

/** The namespace the parser gives the wrapper element named by `wrapper`. */
function wrapperNamespace(body: string, wrapper: string): string | undefined {
  return parsedElements(body)
    .find((element) => element.startsWith(`${wrapper}@`))
    ?.slice(wrapper.length + 1);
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

/** A destination policy that names a nonce and no inline style source. */
const NONCE_ONLY_POLICY = "default-src 'self'; script-src 'nonce-AAA'";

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

test('repro_FT672-A2: a padded or prefixed encoding is not an HTML integration point', () => {
  for (const encoding of NOT_HTML_ENCODINGS) {
    for (const wrapper of WRAPPERS) {
      const body = annotationXml(encoding, `<${wrapper}>${PAYLOAD}</${wrapper}>`);

      // The parser keeps the child foreign, so the wrapper's body is markup.
      assert.equal(
        wrapperNamespace(body, wrapper),
        MATHML_NAMESPACE,
        `encoding="${encoding}" is not an HTML encoding: ${body}`,
      );
      assert.deepEqual(
        handledElements(body),
        [`img[onerror]@${XHTML_NAMESPACE}`],
        `the payload carries a live handler: ${body}`,
      );

      // Failing-first: the trimmed reading made this body raw text, so both
      // enforcement consumers accepted a document with live markup in it.
      refusesStrict(body);
      refusesNavigation(body, STYLES_ALLOWED_POLICY);
      refusesNavigation(body, NONCE_ONLY_POLICY);
    }
  }
});

test('repro_FT672-A2: a padded encoding with no wrapper still exposes the markup', () => {
  // The same reading without a raw-text carrier in the way: the handler is on the
  // element itself, and a padded encoding does not change that either.
  const body = annotationXml(' text/html ', '<div onclick="alert(1)">x</div>');
  assert.deepEqual(handledElements(body), [`div[onclick]@${XHTML_NAMESPACE}`]);
  refusesStrict(body);
  refusesNavigation(body, STYLES_ALLOWED_POLICY);
});

test('repro_FT672-A2: the HTML encodings stay integration points, including case variants', () => {
  for (const encoding of HTML_ENCODINGS) {
    // `<p>` is created in the HTML namespace: the element really is an HTML
    // integration point on this value.
    const body = annotationXml(encoding, '<p>caption</p>');
    assert.deepEqual(parsedElements(body), [
      `math@${MATHML_NAMESPACE}`,
      `annotation-xml@${MATHML_NAMESPACE}`,
      `p@${XHTML_NAMESPACE}`,
    ]);

    // And there is nothing executable to refuse, on either consumer.
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
    acceptsNavigation(body, NONCE_ONLY_POLICY);
  }
});

test('repro_FT672-A2: an HTML encoding keeps its raw-text body inert', () => {
  for (const encoding of HTML_ENCODINGS) {
    for (const wrapper of WRAPPERS) {
      const body = annotationXml(encoding, `<${wrapper}>${PAYLOAD}</${wrapper}>`);
      // The wrapper is an HTML element, so the payload is its raw text and a
      // browser never creates an element from it. Refusing this would refuse a
      // document no user agent executes.
      assert.equal(
        wrapperNamespace(body, wrapper),
        XHTML_NAMESPACE,
        `encoding="${encoding}" is an HTML encoding: ${body}`,
      );
      assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
      acceptsStrict(body);
      acceptsNavigation(body, STYLES_ALLOWED_POLICY);
    }
  }

  // Genuine foreign content around the integration point is still accepted.
  const ordinaryMath = [
    '<math><mi>x</mi><mo>+</mo><mn>1</mn></math>',
    annotationXml('text/html', '<style>a > b { color: red }</style>'),
    `<math><annotation-xml encoding="text/html"><style><!-- ${PAYLOAD} --></style></annotation-xml></math>`,
    `<math><annotation-xml encoding="application/xhtml+xml"><style><!-- ${PAYLOAD} --></style></annotation-xml></math>`,
    '<svg><title>Revenue</title><path d="M0 0 L10 10"/></svg>',
  ];
  for (const body of ordinaryMath) {
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-A2: an HTML encoding does not make its own children raw text', () => {
  // The other direction of the same rule: the integration point's non-raw-text
  // children are still HTML elements with live handlers, readable on the terms
  // that already held. A padded encoding must not be needed to refuse them.
  for (const encoding of ['text/html', ' text/html ', 'TEXT/HTML']) {
    const body = annotationXml(encoding, '<div onclick="alert(1)">x</div>');
    assert.deepEqual(handledElements(body), [`div[onclick]@${XHTML_NAMESPACE}`]);
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});
