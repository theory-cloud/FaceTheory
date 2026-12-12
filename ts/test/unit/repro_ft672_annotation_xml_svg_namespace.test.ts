// repro_FT672-annotation-xml-svg — a `svg` start tag under a MathML
// `annotation-xml` element is an SVG element, whatever the encoding is.
//
// The residual: `readStartTagNamespace` resolved a foreign start tag by the
// namespace of the element it sat inside, so `<svg>` under an `annotation-xml`
// that is *not* an HTML integration point was labelled MathML. The tree
// construction dispatcher has a rule that comes before that: when the adjusted
// current node is a MathML `annotation-xml` element and the token is a start tag
// whose name is `svg`, the token is processed with the HTML rules — so the
// element is inserted in the SVG namespace and the SVG content model applies.
//
// The consequence was a refused, inert document. An SVG `title`, `desc`, or
// `foreignObject` is an HTML integration point, so an HTML `style`, `script`,
// `textarea`, or `title` below it is raw text and nothing inside its body becomes
// an element. Labelling the `svg` element MathML skipped that: the `title` stayed
// a MathML element, the `style` below it stayed foreign, its body was scanned as
// markup, and handler-shaped text inside an inert body was refused.
//
// Parser evidence (a real HTML parser, and the same shapes in Google Chrome
// headless — both agree):
//
//   <math><annotation-xml encoding="text/plain"><svg><title><style><img src=x onerror=…></style></title></svg></annotation-xml></math>
//       -> math, annotation-xml, svg@SVG, title@SVG, style@XHTML, body is text
//   <math><annotation-xml><svg><circle r="1"/></svg></annotation-xml></math>
//       -> math, annotation-xml, svg@SVG, circle@SVG
//
// Two neighbours are deliberately *not* changed, and both are pinned below:
//
// - `<math><svg>` — an `svg` start tag whose current node is the MathML element
//   itself is inserted in the MathML namespace (the parser agrees), so its
//   children stay foreign and a `style` or `title` below it carries markup.
// - `<annotation-xml encoding="…">` with an HTML encoding already processed its
//   children with the HTML rules, so the `svg` below it was already SVG. The #672
//   integration-point fix is preserved, not re-derived here.
//
// And the direction that must stay refused: an `img` inside an SVG `title` is an
// HTML element with a live handler, because the title is an HTML integration
// point; the fix makes that refusal reachable through the same reading that makes
// the `style` body inert.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { validateStrictCspDocument } from '../../src/security.js';

const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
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

/** The text content the parser gives the element named by `tagName`. */
function elementText(body: string, tagName: string): string | undefined {
  const dom = new JSDOM(document(body));
  try {
    return [...dom.window.document.body.querySelectorAll('*')]
      .find((element) => element.tagName.toLowerCase() === tagName)
      ?.textContent?.trim();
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

/** The `annotation-xml` attribute forms that are *not* an HTML encoding. */
const FOREIGN_ENCODINGS = ['', 'encoding=""', 'encoding="text/plain"'] as const;

/** `annotation-xml` carrying `attributes` (empty for the absent form). */
function annotationXml(attributes: string, inner: string): string {
  const attr = attributes ? ` ${attributes}` : '';
  return `<math><annotation-xml${attr}>${inner}</annotation-xml></math>`;
}

test('repro_FT672-annotation-xml-svg: a bare `svg` under annotation-xml is an SVG element', () => {
  for (const encodingAttr of FOREIGN_ENCODINGS) {
    for (const inner of [
      '<svg><circle r="1"/></svg>',
      '<svg><title>Revenue</title></svg>',
      '<svg><path d="M0 0 L10 10"/></svg>',
    ]) {
      const body = annotationXml(encodingAttr, inner);
      const elements = parsedElements(body);
      assert.ok(
        elements.includes(`svg@${SVG_NAMESPACE}`),
        `expected the svg element in the SVG namespace for: ${body} (built: ${elements.join(', ')})`,
      );
    }
  }
});

test('repro_FT672-annotation-xml-svg: an inert style body under an SVG title is accepted', () => {
  // The refused-document case: an SVG `title` is an HTML integration point, so an
  // HTML `style` below it is raw text and the payload in its body is never an
  // element. Failing-first: the MathML reading scanned that body as markup.
  for (const encodingAttr of FOREIGN_ENCODINGS) {
    for (const wrapper of ['style', 'title', 'textarea']) {
      const body = annotationXml(
        encodingAttr,
        `<svg><title><${wrapper}>${PAYLOAD}</${wrapper}></title></svg>`,
      );

      // The parser evidence: the wrapper is an HTML element and the payload is
      // its text, not an element with a handler.
      assert.equal(
        parsedElements(body).at(-1),
        `${wrapper}@${XHTML_NAMESPACE}`,
        `expected an HTML ${wrapper} for: ${body}`,
      );
      assert.equal(
        elementText(body, wrapper),
        PAYLOAD,
        `expected the payload to be text in: ${body}`,
      );
      assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);

      acceptsStrict(body);
      acceptsNavigation(body, STYLES_ALLOWED_POLICY);
    }
  }
});

test('repro_FT672-annotation-xml-svg: an SVG title still hands live markup to HTML', () => {
  // The other direction of the same rule. An `img` directly inside an SVG `title`
  // is an HTML element in every encoding, so the handler is live and the document
  // is refused — before and after the fix.
  for (const encodingAttr of FOREIGN_ENCODINGS) {
    const body = annotationXml(encodingAttr, `<svg><title>${PAYLOAD}</title></svg>`);
    assert.deepEqual(
      handledElements(body),
      [`img[onerror]@${XHTML_NAMESPACE}`],
      `the payload carries a live handler: ${body}`,
    );
    refusesStrict(body);
    refusesNavigation(body, STYLES_ALLOWED_POLICY);
  }
});

test('repro_FT672-annotation-xml-svg: `<math><svg>` keeps its MathML reading', () => {
  // The neighbouring rule is not touched: an `svg` start tag whose current node is
  // the `math` element itself is inserted in the MathML namespace, its `title`
  // stays a MathML element, and a markup-bearing body below it is still scanned.
  for (const body of [
    '<math><svg><title>plain</title></svg></math>',
    '<math><svg><circle r="1"/></svg></math>',
  ]) {
    const elements = parsedElements(body);
    assert.ok(
      elements.includes(`svg@${MATHML_NAMESPACE}`),
      `expected the svg element in the MathML namespace for: ${body} (built: ${elements.join(', ')})`,
    );
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }

  // A `style` below a MathML `title` is a foreign element, so its body is markup
  // and the handler in it is live.
  const body = '<math><svg><title><style><img src=x onerror="alert(1)"></style></title></svg></math>';
  refusesStrict(body);
  refusesNavigation(body, STYLES_ALLOWED_POLICY);
});

test('repro_FT672-annotation-xml-svg: the #672 integration-point reading is preserved', () => {
  // An HTML encoding makes `annotation-xml` an HTML integration point, which is
  // the reading #672 pinned. These shapes were accepted before this change and
  // stay accepted; the padded encoding stays foreign and keeps its markup.
  for (const encoding of ['text/html', 'TEXT/HTML', 'application/xhtml+xml']) {
    const body = annotationXml(
      `encoding="${encoding}"`,
      `<style>a > b { color: red }</style>`,
    );
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }

  const padded = annotationXml(
    'encoding=" text/html "',
    '<style><img src=x onerror="alert(1)"></style>',
  );
  assert.deepEqual(
    handledElements(padded),
    [`img[onerror]@${XHTML_NAMESPACE}`],
    `a padded encoding keeps its body as markup: ${padded}`,
  );
  refusesStrict(padded);
  refusesNavigation(padded, STYLES_ALLOWED_POLICY);
});

test('repro_FT672-annotation-xml-svg: ordinary MathML and SVG stay accepted', () => {
  for (const body of [
    '<math><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></math>',
    '<math><annotation-xml encoding="text/plain"><svg><circle r="1"/></svg></annotation-xml></math>',
    '<math><annotation-xml><svg><g><path d="M0 0 L10 10"/></g></svg></annotation-xml></math>',
    '<svg><title>Revenue</title><path d="M0 0 L10 10"/></svg>',
  ]) {
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});
