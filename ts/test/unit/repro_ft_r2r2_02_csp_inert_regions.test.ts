// repro_FT-R2R2-02 — the strict-CSP start-tag scan's inert regions.
//
// The residual: the scan walked every `<` in the document, so markup-shaped text
// inside a comment, a bogus comment (which is what a `<![CDATA[` section is in
// HTML content), a raw-text element body, or a nonce-carried head JSON-LD body
// was read as an element. A browser renders all of those inert, so a legitimate
// document was refused although nothing in it would execute.
//
// The controls below pin both directions. The valid-markup half is the
// failing-first record: each of those documents was refused before the scan
// learned the regions. The hostile half is the reason the fix cannot be "skip to
// the next `-->`": every case there closes the inert region *before* real markup,
// exactly where a browser closes it, and the active content after that point must
// still be refused.

import assert from 'node:assert/strict';
import test from 'node:test';

import { validateStrictCspDocument } from '../../src/security.js';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

interface Policy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

function refuses(body: string, policy: Policy, head = ''): void {
  assert.throws(
    () => validateStrictCspDocument(document(body, head), { policy }),
    `expected the strict-CSP validator to refuse: ${body}${head}`,
  );
}

function accepts(body: string, policy: Policy, head = ''): void {
  assert.doesNotThrow(
    () => validateStrictCspDocument(document(body, head), { policy }),
    `expected the strict-CSP validator to accept: ${body}${head}`,
  );
}

test('repro_FT-R2R2-02: markup-shaped text in inert regions is accepted', () => {
  const strict: Policy = { inlineScripts: false, inlineStyles: false };

  // A comment body is text. A browser creates no element from it, so an
  // attribute that looks active there is inert.
  accepts('<!-- <div onclick="alert(1)"> -->', strict);
  accepts('<!-- it\'s a > comment <span style="color:red"> -->', strict);
  accepts('<!---->', strict);
  accepts('<?xml version="1.0" ?>', strict);

  // A bogus comment (`<![CDATA[` in HTML content) ends at its first `>`, so the
  // markup-shaped text before that `>` never becomes an element.
  accepts('<![CDATA[ <div onclick="alert(1)"> ]]>', strict);

  // Raw-text and RCDATA bodies are text, not markup.
  accepts('<textarea name="note"><div onclick="x"></div></textarea>', strict);
  accepts('<title>a &lt; b > c</title>', strict);
  accepts('<style>.a > .b { color: red }</style>', { inlineScripts: false, inlineStyles: true });
  accepts('<script src="/assets/app.js"> </script>', strict);
  accepts('<script src="/assets/app.js"><div onclick="x"></div></script>', {
    inlineScripts: true,
  });

  // A nonce-carried head JSON-LD body is data. Its JSON strings may spell
  // markup, and the document is still inert.
  const jsonLd =
    '<script type="application/ld+json" nonce="n0nce">{"name":"<div onclick=\\"x\\">","script":"<span style=\\"y\\">"}</script>';
  accepts('', strict, jsonLd);
});

test('repro_FT-R2R2-02: an inert region closes where a browser closes it', () => {
  const strict: Policy = { inlineScripts: false, inlineStyles: false };

  // The abrupt-closing comment forms end the comment at once. A scan that waited
  // for a later `-->` would read the markup below as comment text and miss it.
  refuses('<!--><div onclick="alert(1)"></div>', strict);
  refuses('<!---><div onclick="alert(1)"></div>', strict);
  refuses('<!--><span style="color:red"></span>', strict);

  // A normal comment ends at `-->` (and at `--!>`), so markup after it is real.
  refuses('<!-- padded --> <div onclick="alert(1)"></div>', strict);
  refuses('<!-- padded --!> <div onclick="alert(1)"></div>', strict);
  // A second comment that never closes runs to the end of the document, so the
  // markup inside it stays inert — the same reading a browser makes.
  accepts('<!--> <!-- <div onclick="alert(1)"></div>', strict);
  refuses('<!--> <!-- --><div onclick="alert(1)"></div>', strict);

  // The bogus-comment boundary: `<![CDATA[` ends at its first `>`, so markup
  // after that `>` is real even though a `]]>` terminator is still ahead.
  refuses('<![CDATA[ x > <div onclick="alert(1)"></div> ]]>', strict);

  // A raw-text body ends at the first end tag a parser accepts, so markup after
  // `</script`, `</style`, `</textarea` and `</title` is real.
  refuses('<script src="/a.js"></script><div onclick="alert(1)"></div>', strict);
  refuses('<script src="/a.js"></script><script>alert(1)</script>', strict);
  refuses('<textarea name="n"></textarea><div onclick="alert(1)"></div>', strict);
  refuses('<title>t</title><script>alert(1)</script>', strict);
  refuses('<style></style><script>alert(1)</script>', {
    inlineScripts: false,
    inlineStyles: true,
  });

  // `</scriptx>` is not a script end tag, so a body is still open at that point.
  // The JSON-LD body below is allowed as data, so it is accepted only while the
  // scan keeps reading it as body text right through to the real end tag; if
  // `</scriptx>` ended the element, the `div` inside would be scanned and refused.
  accepts(
    '',
    strict,
    '<script type="application/ld+json" nonce="n">{"a":"</scriptx><div onclick=x>"}</script>',
  );

  // An unclosed raw-text element runs to the end of the document, exactly as a
  // browser treats it, so the "markup" inside it is never an element.
  accepts('', strict, '<script type="application/ld+json" nonce="n">{"a":"<div onclick=x>"}');
  accepts('<textarea><div onclick="x">', strict);
});

test('repro_FT-R2R2-02: a head JSON-LD body ends at its own script end tag', () => {
  const strict: Policy = { inlineScripts: false, inlineStyles: false };
  // The body is data until `</script`. Markup after that point is real, and a
  // crafted `</script>` inside the JSON string ends the element exactly as a
  // browser ends it — which is why the JSON-LD allowance cannot hide it.
  refuses('', strict, '<script type="application/ld+json" nonce="n">{"a":1}</script><div onclick="x"></div>');
  refuses(
    '<div onclick="alert(1)"></div>',
    strict,
    '<script type="application/ld+json" nonce="n">{"a":"</script>"}</script>',
  );
});
