// repro_THE-3833 — a parsed-input screen and a raw-byte body are different inputs,
// and the screen now says which one it is reading.
//
// The residual: `validateFaceNavigationCspDocument` is documented for markup a
// document parser has already serialized, and had no runtime signal for anything
// else. Attribute values keep their character references until a parser resolves
// them, so `href="javascript&#58;alert(1)"` — inert to a raw scan, an executable URL
// the moment it is parsed and injected — passed this screen while the parsed path
// (`validateFaceNavigationCspSnapshot`) refused the same value. One screen, two
// answers, and the caller had no way to tell which one it was getting.
//
// The fix reads the shape instead of assuming it, in one place:
//
// - `faceNavigationCspMarkupShape(html)` reports `'fetched-bytes'` when an
//   attribute value carries a character reference an HTML serializer never writes.
//   A serializer escapes every `&` as `&amp;` (see the evidence in
//   `src/navigation-csp.ts`), so such a reference can only survive where no parser
//   has resolved it.
// - A value that carries one is resolved the way a parser resolves it before any
//   comparison sees it, so `javascript&#58;` is the `javascript:` URL the parsed path
//   already refused. A reference the decoder cannot resolve (`&colon;`) is refused
//   with a contract error naming the parse-then-screen path, because no comparison
//   has actually read a value a parser produced.
// - Input that is not markup at all is a contract error, not an admission: a
//   `Document` or a `Response` stringifies to text with no start tags, which used to
//   read as "nothing to refuse".
//
// Every control in this file fails on the base tree for the encoded cases (the raw
// screen admitted them) and passes for the retained ones.
//
// FT676-R0-ADV-1 (R1 rework) — a value is decoded **exactly once**, because once is
// what a browser does. The shape fix above resolved a fetched-bytes value at the
// boundary, and two comparisons still decoded the resolved value again: the nonce
// in `isInlineExecutableScript` and the `type` in `readScriptMediaType`. A second
// pass is not a browser reading —
//
//   nonce="ab&#38;#99;d"            one pass -> `ab&#99;d` (7 chars)  two -> `abcd`
//   type="text&#38;#47;javascript"  one pass -> `text&#47;javascript`  two -> `text/javascript`
//
// — so the head admitted inline script under a nonce the destination granted to a
// different value (`script-src 'self' 'nonce-abcd'`), and refused an inert data
// block in the other direction. The controls at the end of this file pin chained
// decimal, hexadecimal and unterminated references in **both** attributes through
// **both** consumers, with a parser oracle for each expected reading. This file's
// other tests hold the opposite direction — that one decode is *necessary*, since
// `href="javascript&#58;"` in fetched bytes is the executable URL — so the pair
// bounds the decode count, rather than only whether a decode happens at all.


import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  faceNavigationCspMarkupShape,
  validateFaceNavigationCspDocument,
  validateFaceNavigationCspSnapshot,
  type FaceCspInlinePolicy,
  type FaceCspSnapshotContent,
} from '../../src/navigation-csp.js';

function document(body: string, options: { head?: string; htmlAttrs?: string; bodyAttrs?: string } = {}): string {
  return `<!doctype html><html${options.htmlAttrs ?? ''}><head>${options.head ?? ''}</head><body${options.bodyAttrs ?? ''}>${body}</body></html>`;
}

/** A destination policy that blocks inline script, handlers and styles. */
function restrictedPolicy(): FaceCspInlinePolicy {
  const policy = cspInlinePolicyFromHeader(
    "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'none'",
  );
  assert.notEqual(policy, null);
  assert.equal(policy!.inlineScriptsAllowed, false);
  assert.equal(policy!.inlineEventHandlersAllowed, false);
  assert.equal(policy!.inlineStylesAllowed, false);
  return policy!;
}

function refusesDocument(html: string, policy = restrictedPolicy()): void {
  assert.throws(
    () => validateFaceNavigationCspDocument(html, policy),
    /refused to inject/,
    `expected the screen to refuse: ${html}`,
  );
}

function acceptsDocument(html: string, policy = restrictedPolicy()): void {
  assert.doesNotThrow(
    () => validateFaceNavigationCspDocument(html, policy),
    `expected the screen to accept: ${html}`,
  );
}

function snapshot(content: Partial<FaceCspSnapshotContent>): FaceCspSnapshotContent {
  return {
    htmlAttrs: {},
    bodyAttrs: {},
    headHtml: '',
    bodyHtml: '',
    viewHtml: null,
    ...content,
  };
}

/** The document a parser produces for this markup, serialized again. */
function reserialize(html: string): string {
  const dom = new JSDOM(html);
  try {
    return `<!doctype html>${dom.window.document.documentElement.outerHTML}`;
  } finally {
    dom.window.close();
  }
}

test('repro_THE-3833: the shape of the input is readable before it is screened', () => {
  // Serialized parsed markup carries only the references a serializer writes.
  for (const html of [
    document('<a href="/next?a=1&amp;b=2">next</a>'),
    document('<a href="/next">next</a>'),
    document('<p>a\u00A0b</p>', { htmlAttrs: ' data-x="a&amp;b"' }),
    reserialize(document('<a href="javascript:alert(1)">go</a>')),
  ]) {
    assert.equal(
      faceNavigationCspMarkupShape(html),
      'parsed-serialized',
      `expected serializer-shaped markup: ${html}`,
    );
  }

  // Fetched bytes carry the references a parser would have resolved.
  for (const reference of ['&#58;', '&#x3A;', '&#058;', '&colon;', '&sol;', '&Tab;']) {
    const html = document(`<a href="javascript${reference}alert(1)">go</a>`);
    assert.equal(
      faceNavigationCspMarkupShape(html),
      'fetched-bytes',
      `expected fetched-bytes for the reference ${reference}: ${html}`,
    );
  }
});

test('repro_THE-3833: a raw encoded scheme is refused on the document path', () => {
  // The exact value the parsed path already refused. The raw screen used to admit
  // it, because the raw attribute value does not start with `javascript:`.
  for (const url of [
    'javascript&#58;alert(1)',
    'javascript&#x3a;alert(1)',
    'javascript&#058;alert(1)',
    'JaVaScRiPt&#58;alert(1)',
    '&#106;avascript&#58;alert(1)',
    'java&Tab;script:alert(1)',
  ]) {
    refusesDocument(document(`<a href="${url}">go</a>`));
    refusesDocument(document(`<form action="${url}"><button>go</button></form>`));
    refusesDocument(document(`<iframe src="${url}"></iframe>`));
    refusesDocument(document(`<img src="${url}">`));
  }

  // `vbscript` and script-capable `data:` documents take the same reading.
  refusesDocument(document('<a href="vbscript&#58;msgbox(1)">go</a>'));
  refusesDocument(document('<iframe src="data&#58;text/html,<script>alert(1)</script>"></iframe>'));
});

test('repro_THE-3833: a reference the decoder cannot resolve is a contract error', () => {
  // `&colon;` is a real reference a parser resolves and is not one this screen's
  // bounded decoder covers, so no comparison here has read a value a parser
  // produced. Refusing names the parse-then-screen path instead of admitting.
  assert.throws(
    () => validateFaceNavigationCspDocument(document('<a href="javascript&colon;alert(1)">go</a>'), restrictedPolicy()),
    /cannot resolve.*parseFaceNavigationSnapshot|parseFaceNavigationSnapshot.*cannot resolve/s,
    'expected the contract error naming the parse-then-screen path',
  );

  // The same input through the parsed path is refused for what it is.
  assert.throws(
    () =>
      validateFaceNavigationCspSnapshot(
        snapshot({ bodyHtml: reserialize(document('<a href="javascript&colon;alert(1)">go</a>')).replace(/^<!doctype html>/, '') }),
        restrictedPolicy(),
      ),
    /refused to inject/,
  );
});

test('repro_THE-3833: the ordinary parsed journey is unchanged', () => {
  // Content a complying destination serves still passes, references and all.
  acceptsDocument(
    document(
      '<a href="/next?a=1&amp;b=2">next</a><a href="https://example.test/x">out</a><img src="/logo.png">',
    ),
  );
  acceptsDocument(document('<a href="data:image/png;base64,iVBORw0KGgo="><img src="data:image/png;base64,iVBORw0KGgo="></a>'));
  acceptsDocument(document('<p style="color:red">styled</p>'), cspInlinePolicyFromHeader("default-src 'self'; style-src 'unsafe-inline'")!);
  acceptsDocument(document('<script nonce="abc">window.__ok = 1;</script>'), cspInlinePolicyFromHeader("default-src 'self'; script-src 'nonce-abc'")!);

  // And the refusals that were already there stay exactly where they were.
  refusesDocument(document('<a href="javascript:alert(1)">go</a>'));
  refusesDocument(document('<img src=x onerror="alert(1)">'));
  refusesDocument(document('<iframe srcdoc="<script>alert(1)</script>"></iframe>'));
  refusesDocument(document('<style>body{}</style>'));
});

test('repro_THE-3833: a serialized parsed document with an encoded payload is refused', () => {
  // Parse-then-serialize is the framework's own path: the value the screen sees is
  // the executable URL, so the refusal is the parsed path's, not a decoding one.
  const parsedAndSerialized = reserialize(document('<a href="javascript&#58;alert(1)">go</a>'));
  assert.match(parsedAndSerialized, /href="javascript:alert\(1\)"/);
  assert.equal(faceNavigationCspMarkupShape(parsedAndSerialized), 'parsed-serialized');
  refusesDocument(parsedAndSerialized);

  // Through the snapshot entry point, which is what the framework screens.
  const snapshotContent: FaceCspSnapshotContent = snapshot({
    headHtml: '',
    bodyHtml: '<main><a href="javascript:alert(1)">go</a></main>',
    viewHtml: '<main><a href="javascript:alert(1)">go</a></main>',
  });
  assert.throws(
    () => validateFaceNavigationCspSnapshot(snapshotContent, restrictedPolicy()),
    /refused to inject/,
  );
});

test('repro_THE-3833: a caller holding a body is told what to do with it', () => {
  // A body whose values carry only resolvable references is screened on the values
  // a parser would produce — decoded, then compared — so the encoded scheme above is
  // refused rather than admitted, and benign content is admitted rather than refused.
  acceptsDocument(document('<a href="/next?a=1&#38;b=2">next</a>'));

  // Anything this screen cannot resolve is the contract error, not a silent pass.
  assert.throws(
    () => validateFaceNavigationCspDocument(document('<a href="/next?a=1&bogus;b=2">next</a>'), restrictedPolicy()),
    /cannot resolve/,
  );
});

/** The message the contract error carries, or a failure when it does not throw. */
function contractErrorFor(value: string): string {
  try {
    validateFaceNavigationCspDocument(value, restrictedPolicy());
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  assert.fail(`expected a contract error, got an admission for ${String(value)}`);
}

test('repro_THE-3833: input that is not markup is a contract error, not a pass', () => {
  const dom = new JSDOM(document('<a href="javascript&#58;alert(1)">go</a>'));
  try {
    const documentObject = dom.window.document;
    for (const [value, description] of [
      [documentObject, 'a Document'],
      [{ toString: () => '<a href="javascript:alert(1)">go</a>' }, 'an object'],
      [['<a href="javascript:alert(1)">go</a>'], 'an array'],
      [null, 'null'],
      [undefined, 'undefined'],
    ] as const) {
      // The cast is the misuse under test: a caller reaching around the types.
      const message = contractErrorFor(value as unknown as string);
      assert.match(
        message,
        /refused to screen markup that is not a string/,
        `expected a contract error for ${description}`,
      );
      assert.ok(
        message.includes(description),
        `the error should name what it received (${description}): ${message}`,
      );
    }
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: both consumers read the same values', () => {
  // The document entry and the snapshot entry agree on every shape below: the one
  // difference between them is the input, not the rule.
  const cases: ReadonlyArray<{ markup: string; refused: boolean }> = [
    { markup: '<a href="javascript:alert(1)">go</a>', refused: true },
    { markup: '<a href="javascript&#58;alert(1)">go</a>', refused: true },
    { markup: '<img src=x onerror="alert(1)">', refused: true },
    { markup: '<a href="/next?a=1&amp;b=2">next</a>', refused: false },
  ];

  for (const { markup, refused } of cases) {
    const serialized = reserialize(document(markup)).replace(/^<!doctype html>/, '');
    const viaSnapshot = () => validateFaceNavigationCspSnapshot(snapshot({ bodyHtml: serialized, viewHtml: serialized }), restrictedPolicy());
    const viaDocument = () => validateFaceNavigationCspDocument(`<body>${markup}</body>`, restrictedPolicy());

    if (refused) {
      assert.throws(viaSnapshot, /refused to inject/, `snapshot path should refuse: ${markup}`);
      assert.throws(viaDocument, /refused to inject/, `document path should refuse: ${markup}`);
    } else {
      assert.doesNotThrow(viaSnapshot, `snapshot path should accept: ${markup}`);
      assert.doesNotThrow(viaDocument, `document path should accept: ${markup}`);
    }
  }
});

/**
 * The value a browser's *single* parse produces for a script attribute, read back
 * through a real HTML parser.
 *
 * The expected reading in the controls below is taken from this oracle rather than
 * written by hand, so a disagreement between this screen and a browser shows up as
 * a failing control instead of as an agreed-upon assumption.
 */
function browserScriptAttribute(markup: string, attribute: 'nonce' | 'type'): string | null {
  const dom = new JSDOM(`<!doctype html><html><head>${markup}</head><body></body></html>`);
  try {
    const script = dom.window.document.querySelector('script');
    assert.notEqual(script, null, `expected a script element in: ${markup}`);
    return script!.getAttribute(attribute);
  } finally {
    dom.window.close();
  }
}

/**
 * Runs one screen and reports whether it refused, failing loudly when it threw
 * anything other than the refusal under test: a contract error is not a refusal,
 * and must not be able to satisfy a control that asks for one.
 */
function refused(run: () => void): boolean {
  try {
    run();
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert.match(message, /refused to inject/, `expected a refusal, got: ${message}`);
    return true;
  }
}

/** The refusal verdict of every consumer that screens this markup. */
function verdictsFor(
  markup: string,
  policy: FaceCspInlinePolicy,
): { document: boolean; snapshotHead: boolean; snapshotBody: boolean } {
  const html = `<!doctype html><html><head>${markup}</head><body></body></html>`;
  return {
    document: refused(() => validateFaceNavigationCspDocument(html, policy)),
    snapshotHead: refused(() =>
      validateFaceNavigationCspSnapshot(snapshot({ headHtml: markup }), policy),
    ),
    snapshotBody: refused(() =>
      validateFaceNavigationCspSnapshot(snapshot({ bodyHtml: markup, viewHtml: markup }), policy),
    ),
  };
}

test('repro_THE-3833: a chained reference in a nonce is decoded exactly once', () => {
  // `script-src 'self' 'nonce-abcd'`: inline script is blocked except under the
  // nonce `abcd`. Every row is an inline script, so the verdict is exactly "does
  // the browser's nonce value equal the granted one".
  const policy = cspInlinePolicyFromHeader("script-src 'self' 'nonce-abcd'")!;
  assert.equal(policy.inlineScriptsAllowed, false);

  const rows: ReadonlyArray<{ spelling: string; browserNonce: string; refused: boolean }> = [
    // A literal and a one-pass encoding of the granted nonce: a browser reads
    // `abcd` from both, and the destination ran both. Admitted.
    { spelling: 'abcd', browserNonce: 'abcd', refused: false },
    { spelling: 'ab&#99;d', browserNonce: 'abcd', refused: false },
    { spelling: 'ab&#x63;d', browserNonce: 'abcd', refused: false },
    // Failing-first (FT676-R0-ADV-1): one pass leaves `ab&#99;d` — an ampersand and
    // the literal text `#99;` — which is *not* the granted nonce, so the destination
    // blocked this script. A second decode turned it into `abcd` and the screen
    // admitted inline script under a nonce the policy granted to another value.
    { spelling: 'ab&#38;#99;d', browserNonce: 'ab&#99;d', refused: true },
    { spelling: 'ab&#x26;#99;d', browserNonce: 'ab&#99;d', refused: true },
    // An unterminated numeric reference: a parser decodes `&#38` in an attribute
    // value too, so this is the same value as the row above.
    { spelling: 'ab&#38#99;d', browserNonce: 'ab&#99;d', refused: true },
    // Chained twice over: any number of extra layers stays a single pass, so these
    // cannot walk a value up towards the granted nonce one decode at a time.
    { spelling: 'ab&#38;#x63;d', browserNonce: 'ab&#x63;d', refused: true },
    { spelling: 'ab&#38;#38;#99;d', browserNonce: 'ab&#38;#99;d', refused: true },
  ];

  for (const { spelling, browserNonce, refused: wantRefused } of rows) {
    const markup = `<script nonce="${spelling}">alert(1)</script>`;

    // The oracle: the screen is compared against a real parser's reading.
    assert.equal(
      browserScriptAttribute(markup, 'nonce'),
      browserNonce,
      `a parser reads this nonce as ${browserNonce}: ${markup}`,
    );
    // And the reading is the whole rule: admitted exactly when it is the granted one.
    assert.equal(
      browserNonce === 'abcd',
      !wantRefused,
      `the expected verdict should follow from the parsed nonce: ${markup}`,
    );

    const verdicts = verdictsFor(markup, policy);
    for (const [consumer, refusedHere] of Object.entries(verdicts)) {
      assert.equal(
        refusedHere,
        wantRefused,
        `${consumer} should ${wantRefused ? 'refuse' : 'admit'} nonce="${spelling}" (a browser reads ${browserNonce})`,
      );
    }

    // Nonce-carried or not: a spelling that differs from the parsed value carried a
    // reference no serializer writes, so it is fetched bytes; a spelling a serializer
    // could have written is the parsed-serialized shape.
    assert.equal(
      faceNavigationCspMarkupShape(markup),
      spelling === browserNonce ? 'parsed-serialized' : 'fetched-bytes',
      `expected the shape this spelling reports for nonce="${spelling}"`,
    );
  }
});

test('repro_THE-3833: a chained reference in a type is decoded exactly once', () => {
  // No nonce in these elements and inline script is blocked, so the verdict is
  // exactly "is the browser's media type one that executes".
  const policy = restrictedPolicy();
  assert.equal(policy.inlineScriptsAllowed, false);

  const rows: ReadonlyArray<{ spelling: string; browserType: string; refused: boolean }> = [
    // Executes, so inline script the destination policy blocked.
    { spelling: 'text/javascript', browserType: 'text/javascript', refused: true },
    // One pass is the executable media type: the destination ran it.
    { spelling: 'text&#47;javascript', browserType: 'text/javascript', refused: true },
    { spelling: 'text&sol;javascript', browserType: 'text/javascript', refused: true },
    // Failing-first (FT676-R0-ADV-1): one pass is `text&#47;javascript`, which is not
    // a media type any engine executes — an inert data block, the same content the
    // destination served as data. A second decode made it `text/javascript` and
    // refused markup a browser runs nothing in.
    { spelling: 'text&#38;#47;javascript', browserType: 'text&#47;javascript', refused: false },
    { spelling: 'text&#x26;#47;javascript', browserType: 'text&#47;javascript', refused: false },
    { spelling: 'text&#38#47;javascript', browserType: 'text&#47;javascript', refused: false },
    // Chained twice over: still one pass, still inert.
    {
      spelling: 'text&#38;#38;#47;javascript',
      browserType: 'text&#38;#47;javascript',
      refused: false,
    },
    // The data block the destination serves as data, unchanged.
    { spelling: 'application/ld+json', browserType: 'application/ld+json', refused: false },
  ];

  for (const { spelling, browserType, refused: wantRefused } of rows) {
    const markup = `<script type="${spelling}">alert(1)</script>`;

    assert.equal(
      browserScriptAttribute(markup, 'type'),
      browserType,
      `a parser reads this type as ${browserType}: ${markup}`,
    );
    // The verdict follows from the parsed value: refused exactly when the parsed
    // type is the executable one this row spells out.
    assert.equal(
      browserType === 'text/javascript',
      wantRefused,
      `the expected verdict should follow from the parsed type: ${markup}`,
    );

    const verdicts = verdictsFor(markup, policy);
    for (const [consumer, refusedHere] of Object.entries(verdicts)) {
      assert.equal(
        refusedHere,
        wantRefused,
        `${consumer} should ${wantRefused ? 'refuse' : 'admit'} type="${spelling}" (a parser reads ${browserType})`,
      );
    }
  }
});

test('repro_THE-3833: the parsed journey reads the same chained value, once', () => {
  // The framework's own path parses first, so the destination parse resolves the
  // chained reference and the value it produces is the browser's `ab&#99;d` — not
  // `abcd`. Serialized again, the `&` that survives is escaped as `&amp;`, and this
  // decoder leaves a serializer escape alone (it resolves the references a parser
  // would have resolved, and `&amp;` is what the parser already did): `&amp;` is never
  // decoded, `&#38;` is. So the parsed value compared here is the literal
  // `ab&amp;#99;d`, which is not the granted nonce either way.
  //
  // The escape question cannot flip a nonce verdict, which is why leaving it alone
  // is sound: a nonce the deciding directive grants is base64, so no granted value
  // contains `&`, and neither the literal form nor the parsed form can match one.
  const policy = cspInlinePolicyFromHeader("script-src 'self' 'nonce-abcd'")!;
  const markup = '<script nonce="ab&#38;#99;d">alert(1)</script>';

  assert.equal(browserScriptAttribute(markup, 'nonce'), 'ab&#99;d');

  const reserialized = reserialize(document(markup));
  assert.match(
    reserialized,
    /nonce="ab&amp;#99;d"/,
    `expected the serializer to escape the surviving ampersand: ${reserialized}`,
  );
  assert.equal(faceNavigationCspMarkupShape(reserialized), 'parsed-serialized');

  // Both journeys land on the same verdict: the raw form because the parsed nonce is
  // not the granted one, the parsed form because the value it serialized is not
  // either. Neither needed a second pass to get there.
  const parsedVerdicts = verdictsFor(reserialized.replace(/^<!doctype html>/, ''), policy);
  const rawVerdicts = verdictsFor(markup, policy);
  for (const consumer of Object.keys(parsedVerdicts) as Array<keyof typeof parsedVerdicts>) {
    assert.equal(
      parsedVerdicts[consumer],
      true,
      `${consumer} should refuse the parsed form of a non-granted nonce`,
    );
    assert.equal(
      rawVerdicts[consumer],
      true,
      `${consumer} should refuse the raw form of the same non-granted nonce`,
    );
  }

  // A document whose content genuinely carries the granted nonce still passes on both
  // journeys: the decode count changed, the rule did not.
  const granted = '<script nonce="abcd">window.__ok = 1;</script>';
  assert.equal(browserScriptAttribute(granted, 'nonce'), 'abcd');
  for (const [consumer, refusedHere] of Object.entries(
    verdictsFor(reserialize(document(granted)).replace(/^<!doctype html>/, ''), policy),
  )) {
    assert.equal(refusedHere, false, `${consumer} should admit the parsed form of the granted nonce`);
  }
  for (const [consumer, refusedHere] of Object.entries(verdictsFor(granted, policy))) {
    assert.equal(refusedHere, false, `${consumer} should admit the granted nonce in fetched bytes`);
  }
});
