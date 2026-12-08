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
