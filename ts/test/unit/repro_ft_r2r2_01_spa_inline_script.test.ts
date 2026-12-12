// repro_FT-R2R2-01 — the SPA navigation screen and an inline `<script>`.
//
// The residual: an inline `<script>` element in a fetched destination body passed
// the snapshot screen even when the destination's own policy blocks inline
// scripts. The first half below proves the boundary before claiming anything
// about it: the snapshot screen is not the sink — `applyFaceNavigationSnapshot`
// assigns `innerHTML`, which never executes a `script` element, and head
// synchronization imports only the inert JSON data blocks, so an inline script
// that reached the snapshot was inert. That is why the gap was a missing policy
// check and not an execution path.
//
// The second half closes it: the screen now enforces the destination policy on
// inline active content, so a snapshot is never handed on with a script the
// destination forbade. A destination that permits inline scripts by nonce is
// unaffected, and a data block is not executable content at all.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  applyFaceNavigationSnapshot,
  fetchFaceNavigationSnapshot,
  type FaceNavigationSnapshot,
} from '../../src/spa.js';

const STRICT_DESTINATION_CSP = "default-src 'self'; script-src 'self'; style-src 'self'";

interface DestinationPage {
  body?: string;
  head?: string;
}

function navigationDocument(page: DestinationPage): string {
  return `<!doctype html>
    <html>
      <head><title>Next</title>${page.head ?? ''}</head>
      <body><main data-facetheory-view>${page.body ?? ''}</main></body>
    </html>`;
}

async function fetchDestination(
  page: DestinationPage | string,
  csp: string | null = STRICT_DESTINATION_CSP,
): Promise<FaceNavigationSnapshot> {
  const html =
    typeof page === 'string' ? navigationDocument({ body: page }) : navigationDocument(page);
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });

  try {
    return await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: async () =>
        new Response(html, {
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

test('repro_FT-R2R2-01: the managed sink does not execute an injected script', async () => {
  // A permissive destination, so the screen refuses nothing and the snapshot is
  // injected exactly as fetched. This is the boundary the finding is about.
  const dom = new JSDOM('<!doctype html><html><body><main data-facetheory-view>old</main></body></html>', {
    url: 'http://localhost/',
    runScripts: 'dangerously',
  });

  try {
    const window = dom.window as unknown as { __facetheoryProbe?: number };
    const snapshot = await fetchDestination(
      {
        body: '<p>next</p><script>window.__facetheoryProbe = 1;</script>',
        head: '<script>window.__facetheoryProbe = 2;</script><script type="application/ld+json">{"a":1}</script>',
      },
      null,
    );

    applyFaceNavigationSnapshot(snapshot, { document: dom.window.document });

    assert.equal(
      window.__facetheoryProbe,
      undefined,
      'an injected script element must not execute at the managed sink',
    );
    // The body HTML is assigned through `innerHTML`, which never runs a script…
    assert.match(dom.window.document.body.innerHTML, /next/);
    // …and head synchronization drops every script that is not an inert data
    // block, so even the head script does not survive as a live element.
    assert.equal(
      dom.window.document.head.querySelectorAll('script:not([type="application/ld+json"])').length,
      0,
    );
    assert.equal(dom.window.document.head.querySelectorAll('script[type="application/ld+json"]').length, 1);
  } finally {
    dom.window.close();
  }
});

test('repro_FT-R2R2-01: a destination that blocks inline scripts is refused', async () => {
  const violations: ReadonlyArray<readonly [string, DestinationPage]> = [
    ['body inline script', { body: '<script>alert(1)</script>' }],
    ['body inline script with type', { body: '<script type="text/javascript">alert(1)</script>' }],
    ['head inline script', { head: '<script>alert(1)</script>' }],
    ['head inline module script', { head: '<script type="module">alert(1)</script>' }],
  ];

  for (const [label, page] of violations) {
    await assert.rejects(
      () => fetchDestination(page),
      /refused to inject an inline script element/,
      `${label} must be refused before the snapshot is handed on`,
    );
  }
});

test('repro_FT-R2R2-01: a destination that permits the content is not refused', async () => {
  // External scripts, data blocks, and a nonce-carrying inline script under a
  // nonce-based destination policy are all content the destination permits.
  const permitted: ReadonlyArray<readonly [string, DestinationPage, string | null]> = [
    ['external script', { head: '<script src="/assets/app.js"></script>' }, STRICT_DESTINATION_CSP],
    ['JSON-LD data block', { head: '<script type="application/ld+json">{"a":1}</script>' }, STRICT_DESTINATION_CSP],
    ['vendor data block', { body: '<script type="text/template"><p>row</p></script>' }, STRICT_DESTINATION_CSP],
    ['import map', { head: '<script type="importmap">{"imports":{}}</script>' }, STRICT_DESTINATION_CSP],
    [
      'nonce-based inline script',
      { body: '<script nonce="abc123">window.__hy = 1;</script>' },
      "default-src 'self'; script-src 'nonce-abc123'; style-src 'self'",
    ],
  ];

  for (const [label, page, csp] of permitted) {
    const snapshot = await fetchDestination(page, csp);
    assert.equal(typeof snapshot.url, 'string', `${label} must still navigate`);
  }
});

test('repro_FT-R2R2-01: an inline script is refused only where the policy blocks it', async () => {
  // No header at all: an absent policy restricts nothing, so the screen does not
  // run and the element passes. That is the documented boundary, not a gap.
  const unguarded = await fetchDestination({ body: '<script>alert(1)</script>' }, null);
  assert.equal(unguarded.csp, undefined);

  // A policy that allows inline scripts by `'unsafe-inline'` also passes.
  const unsafeInline = await fetchDestination(
    { body: '<script>alert(1)</script>' },
    "default-src 'self'; script-src 'self' 'unsafe-inline'",
  );
  assert.equal(unsafeInline.csp?.inlineScriptsAllowed, true);

  // A nonce-restricted policy refuses an inline script that carries no nonce.
  await assert.rejects(
    () =>
      fetchDestination(
        { body: '<script>alert(1)</script>' },
        "default-src 'self'; script-src 'nonce-abc123'",
      ),
    /refused to inject an inline script element/,
  );

  // And a nonce-free policy refuses a script that merely carries a nonce
  // attribute: the attribute is not a capability the policy granted.
  await assert.rejects(
    () =>
      fetchDestination(
        { body: '<script nonce="abc123">alert(1)</script>' },
        "default-src 'self'; script-src 'self'",
      ),
    /refused to inject an inline script element/,
  );
});
