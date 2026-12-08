// repro_THE-3800 (foreign content) — a start-tag scan without foreign-content
// ancestry.
//
// The residual: `scanHtmlStartTags` applied the HTML raw-text/RCDATA rule to a
// tag name wherever it appeared, so `<svg><title>` was read as an HTML title and
// everything up to `</title>` was skipped as inert text. A browser parses that
// title as an SVG element whose children are HTML content, so
// `<svg><title><a onclick="alert(1)">` creates an HTML anchor with a live handler
// that the scan never saw.
//
// The parser evidence comes first: a real HTML parser is asked what it builds for
// each shape, and the assertions below say the scan agrees with it. That is the
// difference between correcting the reading and guessing at it — the same document
// is inert on one side of the boundary (`<svg><![CDATA[…]]>`) and live on the
// other (`<svg><foreignObject><div onclick>`).
//
// The HTML-side inert regions keep the reading repro_FT-R2R2-02 pinned: comments,
// bogus comments, and HTML raw-text bodies are still not markup, and a comment or
// a CDATA section that ends where a browser ends it still exposes the markup after
// it.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import { validateStrictCspDocument } from '../../src/security.js';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

interface Policy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

const strict: Policy = { inlineScripts: false, inlineStyles: true };

function refuses(body: string, policy: Policy = strict, head = ''): void {
  assert.throws(
    () => validateStrictCspDocument(document(body, head), { policy }),
    `expected the strict-CSP validator to refuse: ${body}${head}`,
  );
}

function accepts(body: string, policy: Policy = strict, head = ''): void {
  assert.doesNotThrow(
    () => validateStrictCspDocument(document(body, head), { policy }),
    `expected the strict-CSP validator to accept: ${body}${head}`,
  );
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
            .join(',')}]`,
      );
  } finally {
    dom.window.close();
  }
}

/** Parses `body` and returns the element names the parser created. */
function elementNames(body: string): string[] {
  const dom = new JSDOM(document(body));
  try {
    return [...dom.window.document.body.querySelectorAll('*')].map((element) =>
      element.tagName.toLowerCase(),
    );
  } finally {
    dom.window.close();
  }
}

test('repro_THE-3800: the parser creates the element an SVG title hides', () => {
  // The adversary's shape. The handler is on an HTML anchor a browser creates
  // inside the SVG title, so it is live content the scan must refuse.
  assert.deepEqual(
    handledElements('<svg><title><a onclick="alert(1)">x</a></title></svg>'),
    ['a[onclick]'],
  );
  // And the element really is a child of the title, not of the document body.
  assert.deepEqual(elementNames('<svg><title><a href="/x">x</a></title></svg>'), [
    'svg',
    'title',
    'a',
  ]);

  // The same reading for a script: the parser creates an HTML script element
  // inside the SVG title and runs it, so the element the scan used to skip is
  // executable content, not inert text.
  const executed = new JSDOM(
    document('<svg><title><script>window.__titleScript = 1;</script></title></svg>'),
    { runScripts: 'dangerously' },
  );
  try {
    assert.equal(
      (executed.window as unknown as { __titleScript?: number }).__titleScript,
      1,
      'a script inside an SVG title is HTML content and runs',
    );
    assert.equal(
      executed.window.document.querySelector('svg title script')?.namespaceURI,
      'http://www.w3.org/1999/xhtml',
    );
  } finally {
    executed.window.close();
  }
});

test('repro_THE-3800: active content inside foreign content is refused', () => {
  // Failing-first: every document below was accepted before the scan knew the
  // content mode an open `svg` or `math` element puts it in.
  refuses('<svg><title><a onclick="alert(1)">x</a></title></svg>');
  refuses('<svg><title><script>alert(1)</script></title></svg>');
  refuses('<svg><desc><span onclick="alert(1)">x</span></desc></svg>');
  refuses('<svg><style><a onclick="alert(1)">x</a></style></svg>');
  // `annotation-xml` is an HTML integration point only for an HTML encoding.
  refuses(
    '<math><annotation-xml encoding="text/html"><div onclick="alert(1)">x</div></annotation-xml></math>',
  );
  // A MathML text integration point parses its children as HTML too.
  refuses('<math><mtext><div onclick="alert(1)">x</div></mtext></math>');
  // `foreignObject` is an HTML integration point.
  refuses('<svg><foreignObject><div onclick="alert(1)">x</div></foreignObject></svg>');
  // An HTML breakout tag leaves foreign content, so this div is an HTML element.
  refuses('<svg><g><div onclick="alert(1)">x</div></g></svg>');
  refuses('<math><mrow><p onclick="alert(1)">x</p></mrow></math>');
  // Inline styles are refused inside foreign content on the same terms.
  refuses('<svg><title><a style="color:red">x</a></title></svg>', {
    inlineScripts: false,
    inlineStyles: false,
  });
  // The foreign stack closes at its own end tag: markup after `</svg>` is scanned
  // in HTML content again.
  refuses('<svg><title>t</title></svg><div onclick="alert(1)">x</div>');
  refuses('<svg></svg><script>alert(1)</script>');
});

test('repro_THE-3800: ordinary SVG and MathML markup is not refused', () => {
  // Legitimate foreign content: no handler, no inline style, nothing executable.
  accepts('<svg><title>Revenue</title><path d="M0 0 L10 10"/></svg>');
  accepts('<svg viewBox="0 0 24 24"><desc>An icon</desc><g><rect x="1"/></g></svg>');
  accepts('<svg><title>a &lt; b &amp; c</title></svg>');
  accepts('<svg><text x="0" y="0">label</text></svg>');
  accepts('<svg><foreignObject><p>caption</p></foreignObject></svg>');
  accepts('<math><mi>x</mi><mo>+</mo><mn>1</mn></math>');
  accepts('<math><mtext><span>text</span></mtext></math>');
  accepts('<math><annotation-xml encoding="application/xhtml+xml"><p>x</p></annotation-xml></math>');
  accepts('<svg><style>.a > .b { color: red }</style></svg>');
  // HTML content is unchanged around it.
  accepts('<main><button disabled>x</button></main>');
  accepts('<textarea><div onclick="x"></div></textarea>');
  accepts('<title>a &lt; b > c</title>');
});

test('repro_THE-3800: a foreign CDATA section is text, not markup', () => {
  // In foreign content `<![CDATA[…]]>` is a real CDATA section, so the markup a
  // document spells inside it never becomes an element. Reading it as a bogus
  // comment there — the HTML rule — would refuse this legitimate document.
  assert.deepEqual(elementNames('<svg><![CDATA[<a onclick="x">y</a>]]></svg>'), ['svg']);
  accepts('<svg><![CDATA[<a onclick="alert(1)">y</a>]]></svg>');
  accepts('<math><![CDATA[<div onclick="alert(1)">y</div>]]></math>');
  // A comment is inert in foreign content too.
  accepts('<svg><!-- <a onclick="alert(1)"> --></svg>');

  // The boundary: an HTML `<![CDATA[` is a bogus comment that ends at its first
  // `>`, so markup after that `>` is still refused, and it is HTML content again
  // once the foreign element closes.
  refuses('<![CDATA[ x > <div onclick="alert(1)">y</div> ]]>');
  refuses('<svg></svg><![CDATA[ x > <div onclick="alert(1)">y</div> ]]>');
  // A CDATA section that never closes runs to the end of the document, as a
  // browser reads it.
  accepts('<svg><![CDATA[ <a onclick="alert(1)">y</a>');
});

test('repro_THE-3800: HTML raw text still ends where a browser ends it', () => {
  // The regression direction: an HTML raw-text element body is still text, and the
  // markup after its end tag is still refused.
  accepts('<style>.a > .b { color: red }</style>', { inlineScripts: false, inlineStyles: true });
  refuses('<textarea name="n"></textarea><div onclick="alert(1)">x</div>');
  refuses('<title>t</title><script>alert(1)</script>');
  refuses('<script src="/a.js"></script><div onclick="alert(1)">x</div>');
  // And the same raw-text rule does not reach into an SVG title.
  refuses('<svg><title></title><a onclick="alert(1)">x</a></svg>');
});
