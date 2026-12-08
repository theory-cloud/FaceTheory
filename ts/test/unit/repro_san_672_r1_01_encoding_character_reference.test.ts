// repro_SAN-672-R1-01 (FT672-R1-ADV-1) — an `annotation-xml` encoding written with
// character references is the encoding a browser reads.
//
// The residual: the `encoding` attribute was compared as raw markup, so
// `encoding="text&#47;html"` — which a browser decodes to `text/html` before it
// compares — was read as a foreign encoding. The element then kept its children
// as foreign content, the `style` or `title` below it stayed a foreign element,
// its body was scanned as markup, and an inert document was refused.
//
// Decoding is not trimming and not a prefix match, and #672's exact-match rule is
// preserved in both directions: the compared value is the *decoded* value, still
// untrimmed and still compared for equality, so
// `encoding=" text&#47;html "` decodes to ` text/html ` — padding included — and
// stays foreign, while `encoding="text&#47;html;charset=utf-8"` decodes to a value
// that starts with an HTML encoding and is still not one.
//
// Parser evidence (a real HTML parser; the same shapes in Google Chrome headless
// agree), inside an `annotation-xml` whose child is a `style` element:
//
//   encoding="text&#47;html"     -> style@XHTML (integration point: body is text)
//   encoding="text&#x2F;html"    -> style@XHTML
//   encoding="text&sol;html"     -> style@XHTML
//   encoding=" text&#47;html "   -> style@MathML, and a payload in its body is an element
//   encoding="text/html"         -> style@XHTML
//
// The decoder covers exactly the references that can produce a character of a
// compared encoding name: numeric references (`&#47;`, `&#x2F;`, with or without
// the trailing semicolon, as attribute values decode them) and the two named
// references whose value is a character of `text/html` or `application/xhtml+xml`
// — `&sol;` and `&plus;`. That is a complete set, not a sample: of the 2125
// semicolon-terminated named references in the WHATWG table, exactly those two
// decode to a character that appears in either encoding name, so any other
// reference decodes to a character outside the compared value and cannot make a
// comparison succeed whether it is decoded or not.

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

function annotationXml(encoding: string, inner: string): string {
  return `<math><annotation-xml encoding="${encoding}">${inner}</annotation-xml></math>`;
}

/** The namespace the parser gives the element named `tagName` in `body`. */
function elementNamespace(
  body: string,
  tagName: string,
): string | null | undefined {
  const dom = new JSDOM(document(body));
  try {
    return [...dom.window.document.body.querySelectorAll('*')]
      .find((element) => element.tagName.toLowerCase() === tagName)
      ?.namespaceURI;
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

/** Encodings a browser decodes to an HTML encoding, written with references. */
const DECODED_HTML_ENCODINGS = [
  'text&#47;html',
  'text&#x2F;html',
  'text&#x2f;html',
  'text&sol;html',
  'text&#047;html',
  'TEXT&#47;HTML',
  'Text&sol;Html',
  'application&#47;xhtml&#43;xml',
  'application&sol;xhtml&plus;xml',
  'application&#x2F;xhtml&#x2B;xml',
  'application/xhtml&#43;xml',
  'application/xhtml&plus;xml',
] as const;

/** Encodings that decode to something that is still not an HTML encoding. */
const DECODED_NOT_HTML_ENCODINGS = [
  ' text&#47;html ',
  '&Tab;text&#47;html',
  'text&#47;html&Tab;',
  'text&#47;html&#32;',
  'text&#47;html;&#32;',
  'text&#47;html;charset=utf-8',
  'text&#47;html5',
  'application&#47;xhtml&#43;xml;charset=utf-8',
  '&#116;ext&#47;htm',
  'text&#47;xml',
  'text&#x26;#47;html',
  'text&solhtml',
  'text&#47;html&#xZ;',
] as const;

test('repro_SAN-672-R1-01: a decoded HTML encoding is an HTML integration point', () => {
  for (const encoding of DECODED_HTML_ENCODINGS) {
    for (const wrapper of ['style', 'title'] as const) {
      const body = annotationXml(encoding, `<${wrapper}>${PAYLOAD}</${wrapper}>`);

      // The parser evidence: the wrapper is an HTML element, so the payload is
      // its raw text and no element is created from it.
      assert.equal(
        elementNamespace(body, wrapper),
        XHTML_NAMESPACE,
        `encoding="${encoding}" is an HTML encoding: ${body}`,
      );
      assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);

      // Failing-first: the raw comparison kept this foreign and refused the
      // inert document.
      acceptsStrict(body);
      acceptsNavigation(body, STYLES_ALLOWED_POLICY);
    }
  }
});

test('repro_SAN-672-R1-01: a reference-encoded encoding still admits nothing extra', () => {
  // Decoding is exact, not generous. Each of these decodes to a value that is not
  // an HTML encoding, so the element stays foreign, the `style` body stays markup,
  // and the handler in it stays live — and refused.
  for (const encoding of DECODED_NOT_HTML_ENCODINGS) {
    const body = annotationXml(encoding, `<style>${PAYLOAD}</style>`);
    assert.equal(
      elementNamespace(body, 'style'),
      MATHML_NAMESPACE,
      `encoding="${encoding}" is not an HTML encoding: ${body}`,
    );
    assert.deepEqual(
      handledElements(body),
      [`img[onerror]@${XHTML_NAMESPACE}`],
      `the payload carries a live handler: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_SAN-672-R1-01: the literal encodings keep the reading #672 gave them', () => {
  // The plain forms are unchanged, and the padding rule from #672 is intact.
  for (const encoding of [
    'text/html',
    'TEXT/HTML',
    'application/xhtml+xml',
  ] as const) {
    const body = annotationXml(encoding, `<style>${PAYLOAD}</style>`);
    assert.equal(elementNamespace(body, 'style'), XHTML_NAMESPACE);
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }

  for (const encoding of [
    ' text/html ',
    'text/html ',
    '\ttext/html',
    'text/html;charset=utf-8',
    'text/html5',
    '',
  ] as const) {
    const body = annotationXml(encoding, `<style>${PAYLOAD}</style>`);
    assert.equal(
      elementNamespace(body, 'style'),
      MATHML_NAMESPACE,
      `encoding="${encoding}" is not an HTML encoding: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_SAN-672-R1-01: decoding does not reach any other attribute reading', () => {
  // The decoder is used for the encoding comparison and nowhere else, so the
  // readings that already worked stay as they were. This is the bound on the fix,
  // not a claim about other attributes: an attribute whose parsed value matters
  // elsewhere keeps its raw reading.
  for (const body of [
    '<script src="/a&#46;js"></script>',
    '<script src="/assets/app.js">fallback text</script>',
    '<svg><script href="/assets/sprite.js"></script></svg>',
    '<svg><path d="M0 0 L10 10"/></svg>',
  ]) {
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});
