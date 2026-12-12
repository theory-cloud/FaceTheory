// repro_FT672-A1 — `mglyph`/`malignmark` inside a MathML text integration point.
//
// The residual: `readStartTagNamespace` treated every start tag inside a MathML
// text integration point (`mi`, `mo`, `mn`, `ms`, `mtext`) as an HTML element.
// The tree-construction dispatcher has one exception — a `mglyph` or
// `malignmark` start tag stays a MathML element — so `<math><mtext><mglyph>` is
// foreign content again, and a `style` or `title` inside it is a *foreign*
// element whose body a browser tokenizes as markup. Reading that body as HTML
// raw text skipped the markup it contains: a handler-bearing element inside it
// was never scanned and both enforcement consumers accepted the document.
//
// The parser evidence comes first and is what the assertions answer to: a real
// HTML parser is asked what it builds for each shape, and the scans are held to
// that reading. The shape is attacker-shaped but the claim is static
// defense-in-depth — the managed sink and the destination CSP remain the runtime
// barriers; what is corrected is a validator that did not see live markup.
//
// The controls pin both directions the fix could break. The exception is a *text*
// integration point's alone: inside an HTML integration point (`annotation-xml`
// with an HTML encoding) and inside an HTML descendant of a text integration
// point, `mglyph` is an ordinary HTML element whose `style` child is real RCDATA,
// so that markup is inert and must stay accepted. And `mglyph` outside a text
// integration point keeps the reading it already had.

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

/** The MathML text integration points a start tag can sit directly inside. */
const TEXT_INTEGRATION_POINTS = ['mi', 'mn', 'mo', 'ms', 'mtext'] as const;

/** The two element names a text integration point does not hand to HTML rules. */
const FOREIGN_CHILD_ELEMENT_NAMES = ['malignmark', 'mglyph'] as const;

/** The raw-text/RCDATA carriers whose body a browser reads as markup here. */
const WRAPPERS = ['style', 'title'] as const;

/** Markup a browser turns into a live HTML element, used as the payload. */
const PAYLOAD = '<img src=x onerror="alert(1)">';

interface Shape {
  body: string;
  point: string;
  child: string;
  wrapper: string;
}

function attackShapes(): Shape[] {
  const shapes: Shape[] = [];
  for (const point of TEXT_INTEGRATION_POINTS) {
    for (const child of FOREIGN_CHILD_ELEMENT_NAMES) {
      for (const wrapper of WRAPPERS) {
        shapes.push({
          point,
          child,
          wrapper,
          body: `<math><${point}><${child}><${wrapper}>${PAYLOAD}</${wrapper}></${child}></${point}></math>`,
        });
      }
    }
  }
  return shapes;
}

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
  // The refusal below has to be attributable to the skipped markup, not to a
  // policy that blocks every `style` element it sees.
  assert.equal(policy!.inlineScriptsAllowed, false);
  assert.equal(policy!.inlineEventHandlersAllowed, false);
  return policy!;
}

function refusesNavigation(body: string, header: string): void {
  assert.throws(
    () =>
      validateFaceNavigationCspDocument(
        document(body),
        navigationPolicy(header),
      ),
    /refused to inject/,
    `expected the SPA navigation screen to refuse ${body} under ${header}`,
  );
}

function acceptsNavigation(body: string, header: string): void {
  assert.doesNotThrow(
    () =>
      validateFaceNavigationCspDocument(
        document(body),
        navigationPolicy(header),
      ),
    `expected the SPA navigation screen to accept: ${body}`,
  );
}

test('repro_FT672-A1: the parser keeps mglyph/malignmark foreign inside a text integration point', () => {
  for (const shape of attackShapes()) {
    const parsed = parsedElements(shape.body);
    const child = `${shape.child}@${MATHML_NAMESPACE}`;
    const wrapper = `${shape.wrapper}@${MATHML_NAMESPACE}`;

    // The child element stays in the MathML namespace...
    assert.ok(
      parsed.includes(child),
      `${shape.child} inside ${shape.point} stays MathML: ${shape.body}`,
    );
    // ...so the `style`/`title` inside it is a foreign element too, and its body
    // is a sequence of tokens rather than raw text.
    assert.ok(
      parsed.includes(wrapper),
      `${shape.wrapper} under ${shape.child} stays MathML: ${shape.body}`,
    );
    assert.ok(
      parsed.includes(`img@${XHTML_NAMESPACE}`),
      `the payload becomes an HTML element: ${shape.body}`,
    );
    // The live element the scans used to skip.
    assert.deepEqual(
      handledElements(shape.body),
      [`img[onerror]@${XHTML_NAMESPACE}`],
      `the payload carries a live handler: ${shape.body}`,
    );
  }
});

test('repro_FT672-A1: strict-CSP validation refuses handler markup under a foreign child', () => {
  // Failing-first: every one of these was accepted before the exception existed.
  // `style` variants were read as HTML raw text and `title` variants as RCDATA,
  // so the payload inside them was never scanned as a start tag.
  const shapes = attackShapes();
  assert.equal(shapes.length, 20);
  for (const shape of shapes) refusesStrict(shape.body, strict);
});

test('repro_FT672-A1: the SPA navigation screen refuses the same bodies', () => {
  for (const shape of attackShapes()) {
    // Two destination policies, so the refusal cannot be an artifact of one
    // policy's style source list: one allows inline styles, one names a nonce.
    refusesNavigation(shape.body, STYLES_ALLOWED_POLICY);
    refusesNavigation(shape.body, NONCE_ONLY_POLICY);
  }
});

test('repro_FT672-A1: the exception belongs to text integration points alone', () => {
  // Inside an HTML integration point, `mglyph` is an ordinary HTML element, so
  // its `style` child is real raw text and this payload never becomes an element.
  const inHtmlIntegrationPoint =
    `<math><annotation-xml encoding="text/html"><mglyph><style>${PAYLOAD}</style></mglyph></annotation-xml></math>`;
  assert.deepEqual(handledElements(inHtmlIntegrationPoint), []);
  assert.deepEqual(parsedElements(inHtmlIntegrationPoint), [
    'math@http://www.w3.org/1998/Math/MathML',
    'annotation-xml@http://www.w3.org/1998/Math/MathML',
    'mglyph@http://www.w3.org/1999/xhtml',
    'style@http://www.w3.org/1999/xhtml',
  ]);
  acceptsStrict(inHtmlIntegrationPoint);
  acceptsNavigation(inHtmlIntegrationPoint, STYLES_ALLOWED_POLICY);

  // The same inside an HTML descendant of a text integration point: the current
  // node decides, and it is the HTML `div`, not the `mtext` above it.
  const inHtmlDescendant =
    `<math><mtext><div><mglyph><style>${PAYLOAD}</style></mglyph></div></mtext></math>`;
  assert.deepEqual(handledElements(inHtmlDescendant), []);
  acceptsStrict(inHtmlDescendant);
  acceptsNavigation(inHtmlDescendant, STYLES_ALLOWED_POLICY);

  // A breakout element inside the foreign child still leaves foreign content, so
  // a handler on it stays refusable on the reading it already had.
  refusesStrict('<math><mtext><mglyph><div onclick="alert(1)">x</div></mglyph></mtext></math>');
  refusesNavigation(
    '<math><mtext><mglyph><div onclick="alert(1)">x</div></mglyph></mtext></math>',
    STYLES_ALLOWED_POLICY,
  );
});

test('repro_FT672-A1: mglyph outside a text integration point keeps its reading', () => {
  // Directly in `math`, `mglyph` was already foreign content, and the payload
  // inside its `title` was already scanned. That behaviour must not move.
  const outsideTextIntegrationPoint =
    `<math><mglyph><title><a onclick="alert(1)">x</a></title></mglyph></math>`;
  assert.deepEqual(
    parsedElements(outsideTextIntegrationPoint),
    [
      'math@http://www.w3.org/1998/Math/MathML',
      'mglyph@http://www.w3.org/1998/Math/MathML',
      'title@http://www.w3.org/1998/Math/MathML',
      'a@http://www.w3.org/1998/Math/MathML',
    ],
  );
  refusesStrict(outsideTextIntegrationPoint);
  refusesNavigation(outsideTextIntegrationPoint, STYLES_ALLOWED_POLICY);
});

test('repro_FT672-A1: ordinary MathML through a foreign child stays accepted', () => {
  // Nothing executable, so nothing to refuse — including a comment, which is
  // inert in foreign content exactly as it is in HTML content.
  const inertBodies = [
    '<math><mtext><mglyph></mglyph></mtext></math>',
    '<math><mtext><malignmark></malignmark></mtext></math>',
    '<math><mi><malignmark/></mi></math>',
    '<math><mtext><mglyph><style>a > b { color: red }</style></mglyph></mtext></math>',
    `<math><mtext><mglyph><style><!-- ${PAYLOAD} --></style></mglyph></mtext></math>`,
    `<math><ms><malignmark><title><!-- ${PAYLOAD} --></title></malignmark></ms></math>`,
    '<math><mi>x</mi><mo>+</mo><mn>1</mn></math>',
    '<svg><title>Revenue</title><path d="M0 0 L10 10"/></svg>',
  ];
  for (const body of inertBodies) {
    assert.deepEqual(handledElements(body), [], `nothing live in: ${body}`);
    acceptsStrict(body);
    acceptsNavigation(body, STYLES_ALLOWED_POLICY);
  }
});
