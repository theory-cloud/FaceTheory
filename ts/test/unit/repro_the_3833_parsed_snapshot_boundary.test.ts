// repro_THE-3833 / FT-R5-F1 — the parsed-snapshot trust boundary.
//
// The residual: `parseFaceNavigationSnapshot` is public and applied the
// destination Content-Security-Policy screen only when it was called *through*
// `fetchFaceNavigationSnapshot`. One screen, two compositions, and only one of
// them screened. A consumer that fetched a destination itself, parsed the body,
// and called `applyFaceNavigationSnapshot` got no screening and no warning, so
// content the destination policy blocked — an inline event handler, a
// `javascript:` URL — was revived live under the shell's weaker policy at the
// `innerHTML` sink.
//
// A snapshot alone cannot be screened after the fact: the question the screen
// answers ("would the destination's own policy have blocked this?") needs the
// destination's policy, and only the caller that read the response has it. So the
// boundary is not "parse screens"; it is **an injection requires a screening
// verdict**, and a verdict is only recorded by a producer that had the policy:
//
// - `screened` — the destination declared a policy, it was read, and the content
//   cleared it.
// - `no-destination-policy` — the destination declared none, so nothing constrains
//   what it serves. This is a verdict, not a skip: the caller looked and found
//   nothing to enforce.
// - absent — nobody looked. `applyFaceNavigationSnapshot` refuses it and names
//   both remedies, so the framework's own fetch composition is not the only
//   screened path.
//
// The sink also re-screens against the policy the snapshot carries before it
// injects. A snapshot is a plain mutable object: screening at fetch time and
// injecting later is a time-of-check/time-of-use gap, and the sink is where the
// bytes actually reach the document.
//
// Every control below fails on the base tree: the base `applyFaceNavigationSnapshot`
// injected an unscreened snapshot verbatim, `parseFaceNavigationSnapshot` accepted
// a policy it ignored (the option did not exist), and a snapshot mutated after the
// screen was injected without a second look. The trusted-journey controls pass in
// both trees and pin that the screen does not become a blanket refusal.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import { cspInlinePolicyFromHeader, type FaceCspInlinePolicy } from '../../src/navigation-csp.js';
import {
  applyFaceNavigationSnapshot,
  fetchFaceNavigationSnapshot,
  parseFaceNavigationSnapshot,
  type FaceNavigationSnapshot,
} from '../../src/spa.js';

const STRICT_DESTINATION_CSP =
  "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'none'";

/** The policy the strict destination header above declares, as the screen reads it. */
function strictPolicy(): FaceCspInlinePolicy {
  const policy = cspInlinePolicyFromHeader(STRICT_DESTINATION_CSP);
  assert.notEqual(policy, null);
  assert.equal(policy!.inlineScriptsAllowed, false);
  assert.equal(policy!.inlineEventHandlersAllowed, false);
  assert.equal(policy!.inlineStylesAllowed, false);
  return policy!;
}

interface DestinationPage {
  body?: string;
  bodyAttrs?: string;
  head?: string;
  htmlAttrs?: string;
}

function navigationDocument(page: DestinationPage | string): string {
  const resolved: DestinationPage = typeof page === 'string' ? { body: page } : page;
  return `<!doctype html>
    <html${resolved.htmlAttrs ?? ''}>
      <head><title>Next</title>${resolved.head ?? ''}</head>
      <body${resolved.bodyAttrs ?? ''}><main data-facetheory-view>${resolved.body ?? ''}</main></body>
    </html>`;
}

/** A shell that is already on screen, with the stable view container SPA replaces. */
function shellDom(): JSDOM {
  return new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="home-shell">
          <nav id="nav">Persistent Nav</nav>
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );
}

/**
 * The destinations a policy has to refuse, each one well-formed and each one
 * carrying content that would be live once injected: `innerHTML` never executes a
 * `<script>`, but it does install `onclick` handlers, `javascript:` URLs and
 * `<iframe srcdoc>` documents, and head synchronization imports inert data blocks
 * only.
 */
const HOSTILE_DESTINATIONS: ReadonlyArray<readonly [string, DestinationPage | string]> = [
  ['inline event handler', '<button onclick="alert(1)">Go</button>'],
  ['javascript: URL', '<a href="javascript:alert(1)">Go</a>'],
  ['encoded javascript: URL', '<a href="javascript&#58;alert(1)">Go</a>'],
  ['inline style attribute', { body: '<p>Go</p>', bodyAttrs: ' style="color:red"' }],
  ['inline style element', { body: '<p>Go</p>', head: '<style>p{color:red}</style>' }],
  ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ['inline script element', '<script>window.__facetheoryProbe = 1</script>'],
  ['inline head script', { body: '<p>Go</p>', head: '<script>window.__facetheoryProbe = 1</script>' }],
];

async function fetchDestination(
  page: DestinationPage | string,
  csp: string | null = STRICT_DESTINATION_CSP,
): Promise<FaceNavigationSnapshot> {
  const dom = shellDom();
  try {
    return await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: async () =>
        new Response(navigationDocument(page), {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            ...(csp === null ? {} : { 'content-security-policy': csp }),
          },
        }),
      loadExternalHydration: false,
    });
  } finally {
    dom.window.close();
  }
}

function parseDestination(
  page: DestinationPage | string,
  contentSecurityPolicy: string | null,
  parser: Pick<DOMParser, 'parseFromString'>,
): FaceNavigationSnapshot {
  return parseFaceNavigationSnapshot(navigationDocument(page), {
    contentSecurityPolicy,
    parser,
    url: 'http://localhost/next',
  });
}

test('repro_THE-3833: parse refuses a hostile destination when it is given the policy', () => {
  const dom = shellDom();
  try {
    for (const [label, page] of HOSTILE_DESTINATIONS) {
      assert.throws(
        () => parseDestination(page, STRICT_DESTINATION_CSP, new dom.window.DOMParser()),
        /refused to inject/,
        `the parsed destination ${label} must be refused before it is injectable`,
      );
    }
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: fetch refuses the same hostile destinations', async () => {
  // The parity half: the fetch composition and the parse composition answer the
  // same question the same way, because they now share one screening site.
  for (const [label, page] of HOSTILE_DESTINATIONS) {
    await assert.rejects(
      () => fetchDestination(page),
      /refused to inject/,
      `the fetched destination ${label} must be refused before it is injectable`,
    );
  }
});

test('repro_THE-3833: parsed input with no verdict cannot be injected', () => {
  const dom = shellDom();
  const doc = dom.window.document;
  const before = doc.body.innerHTML;
  try {
    const snapshot = parseFaceNavigationSnapshot(navigationDocument({ body: '<p>Next</p>' }), {
      parser: new dom.window.DOMParser(),
      url: 'http://localhost/next',
    });

    // The parse does not invent a verdict for markup it never had a policy for.
    assert.equal(snapshot.csp, undefined);
    assert.equal(snapshot.cspScreening, undefined);

    assert.throws(
      () => applyFaceNavigationSnapshot(snapshot, { document: doc }),
      /no destination-policy verdict/,
      'an unscreened snapshot must not reach the innerHTML sink',
    );
    assert.equal(doc.body.innerHTML, before, 'a refused injection must leave the DOM alone');

    // The refusal names the composition that screens, so the caller can fix it
    // without reading this file.
    assert.throws(
      () => applyFaceNavigationSnapshot(snapshot, { document: doc }),
      /contentSecurityPolicy/,
    );
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: a destination that declared no policy is a verdict, not a skip', () => {
  const dom = shellDom();
  const doc = dom.window.document;
  try {
    const snapshot = parseDestination(
      { body: '<button onclick="alert(1)">Go</button>' },
      null,
      new dom.window.DOMParser(),
    );
    assert.equal(snapshot.cspScreening, 'no-destination-policy');
    assert.equal(
      snapshot.csp,
      undefined,
      'a destination that declared no policy has no policy to record',
    );

    // Nothing constrains what that destination serves, so nothing about the
    // content is a violation of it: the same bytes are what the destination
    // itself would have rendered.
    applyFaceNavigationSnapshot(snapshot, { document: doc });
    assert.equal(doc.querySelector('[data-facetheory-view]')?.innerHTML.trim(), '<button onclick="alert(1)">Go</button>');
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: the trusted parsed journey is screened, injected, and unchanged', async () => {
  const dom = shellDom();
  const doc = dom.window.document;
  const page: DestinationPage = {
    body: '<a href="/docs">Docs</a><p>Second page</p>',
    head: '<meta content="next" name="description">',
  };
  try {
    const parsed = parseDestination(page, STRICT_DESTINATION_CSP, new dom.window.DOMParser());
    assert.equal(parsed.cspScreening, 'screened');
    assert.deepEqual(parsed.csp, strictPolicy());

    applyFaceNavigationSnapshot(parsed, { document: doc });
    assert.equal(doc.title, 'Next');
    assert.equal(doc.querySelector('[data-facetheory-view]')?.textContent?.trim(), 'DocsSecond page');
    assert.equal(
      doc.head.querySelector('meta[name="description"]')?.getAttribute('content'),
      'next',
    );
    assert.equal(doc.getElementById('nav')?.textContent, 'Persistent Nav');

    // The same destination through the framework's own fetch composition.
    const fetched = await fetchDestination(page);
    assert.equal(fetched.cspScreening, 'screened');
    assert.deepEqual(fetched.csp, strictPolicy());
    applyFaceNavigationSnapshot(fetched, { document: doc });
    assert.equal(doc.title, 'Next');
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: the injection sink re-screens what it is handed', () => {
  const dom = shellDom();
  const doc = dom.window.document;
  const before = doc.body.innerHTML;
  try {
    const snapshot = parseDestination(
      { body: '<p>Next</p>' },
      STRICT_DESTINATION_CSP,
      new dom.window.DOMParser(),
    );
    assert.equal(snapshot.cspScreening, 'screened');

    // A snapshot is a plain object: screening at fetch time and injecting later is
    // a time-of-check/time-of-use gap unless the sink looks again.
    const mutatedView: FaceNavigationSnapshot = {
      ...snapshot,
      viewHtml: '<button onclick="alert(1)">Go</button>',
    };
    assert.throws(
      () => applyFaceNavigationSnapshot(mutatedView, { document: doc }),
      /refused to inject/,
      'a snapshot mutated after the screen must be refused at the sink',
    );
    assert.equal(doc.body.innerHTML, before);

    const mutatedHead: FaceNavigationSnapshot = {
      ...snapshot,
      headHtml: '<script>window.__facetheoryProbe = 1</script>',
    };
    assert.throws(
      () => applyFaceNavigationSnapshot(mutatedHead, { document: doc }),
      /refused to inject/,
    );
    assert.equal(doc.body.innerHTML, before);
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: the sink accepts the destination policy directly', () => {
  const dom = shellDom();
  const doc = dom.window.document;
  try {
    // A caller that read the response itself can declare the policy at the sink,
    // which is the second remedy the refusal names.
    const compliant = parseFaceNavigationSnapshot(navigationDocument({ body: '<p>Next</p>' }), {
      parser: new dom.window.DOMParser(),
      url: 'http://localhost/next',
    });
    applyFaceNavigationSnapshot(compliant, {
      contentSecurityPolicy: STRICT_DESTINATION_CSP,
      document: doc,
    });
    assert.equal(doc.querySelector('[data-facetheory-view]')?.textContent?.trim(), 'Next');

    const hostile = parseFaceNavigationSnapshot(
      navigationDocument({ body: '<button onclick="alert(1)">Go</button>' }),
      { parser: new dom.window.DOMParser(), url: 'http://localhost/next' },
    );
    assert.throws(
      () =>
        applyFaceNavigationSnapshot(hostile, {
          contentSecurityPolicy: STRICT_DESTINATION_CSP,
          document: doc,
        }),
      /refused to inject/,
    );
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3833: the sink decodes a fetched-bytes value exactly once, both directions', () => {
  const dom = shellDom();
  const doc = dom.window.document;
  try {
    const noncePolicy = cspInlinePolicyFromHeader(
      "default-src 'self'; script-src 'self' 'nonce-abcd'",
    );
    assert.notEqual(noncePolicy, null);

    const base: FaceNavigationSnapshot = {
      bodyAttrs: {},
      bodyHtml: '<p>Next</p>',
      csp: noncePolicy!,
      cspScreening: 'screened',
      headHtml: '',
      htmlAttrs: {},
      hydration: null,
      title: 'Next',
      url: 'http://localhost/next',
      viewHtml: '<p>Next</p>',
    };

    // Fail-open direction: chained decimal reference. One decode is what the
    // browser performs, and one decode leaves `ab&#99;d`, not the granted `abcd`.
    // A second decode at the sink would admit inline script under a nonce the
    // destination granted to a different value.
    assert.throws(
      () =>
        applyFaceNavigationSnapshot(
          { ...base, headHtml: '<script nonce="ab&#38;#99;d">alert(1)</script>' },
          { document: doc },
        ),
      /refused to inject/,
      'a chained reference must not be walked up to the granted nonce at the sink',
    );

    // Over-refusal direction: chained `type` reference. One decode leaves the
    // inert `text&#47;javascript`, which no engine runs, so the data block is not
    // refused. A second decode would produce `text/javascript` and refuse it.
    const dataBlock: FaceNavigationSnapshot = {
      ...base,
      headHtml:
        '<script type="text&#38;#47;javascript">window.__facetheoryProbe = 1</script>',
    };
    assert.doesNotThrow(
      () => applyFaceNavigationSnapshot(dataBlock, { document: doc }),
      'an inert data block must not be refused by a second decode at the sink',
    );
    assert.equal(doc.querySelectorAll('#nav').length, 1);
  } finally {
    dom.window.close();
  }
});
