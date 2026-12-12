// repro_occ_eb7c0120da11 — the queued SPA navigation CSP row, re-proved against
// this tree.
//
// The row: "SPA navigation discards destination CSP before injecting fetched
// HTML". It does not: the fetched destination policy is parsed, turned into an
// inline-capability record, and used to screen the *parsed snapshot* before the
// controller mutates the DOM or moves history — a violating destination throws
// and nothing is injected. The work landed 2026-10-18 in `b678548` (the screen
// itself), `bec8e30` (script-capable data URLs), `c1343b8` (screen the snapshot,
// not the fetched bytes) and `8892fce` (source-token parsing), all ancestors of
// the packet's recorded base `8f85e77`.
//
// The matrix lives in `test/unit/spa-csp.test.ts`; this file is the row-named
// record for the shape the scanner described, plus the "refusal leaves no DOM
// mutation" half that the row's wording implies.
//
// One narrower shape is deliberately NOT asserted here, because the code does not
// refuse it and this row does not claim it: an inline `<script>` element in the
// fetched body passes the snapshot screen when the destination policy blocks
// inline scripts. It is inert at the managed sink (`applyFaceNavigationSnapshot`
// assigns `innerHTML`, which never executes a script, and `importHeadNode` drops
// a non-JSON head script), so it is not an execution path today — but the screen
// does not enforce the policy on it. That gap is reported as a new finding for
// P-THE-127 rather than absorbed into this refutation.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  applyFaceNavigationSnapshot,
  fetchFaceNavigationSnapshot,
  type FaceNavigationSnapshot,
} from '../../src/spa.js';

const STRICT_DESTINATION_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'";

interface DestinationPage {
  body?: string;
  bodyAttrs?: string;
  head?: string;
  htmlAttrs?: string;
}

function navigationDocument(page: DestinationPage): string {
  return `<!doctype html>
    <html${page.htmlAttrs ?? ''}>
      <head><title>Next</title>${page.head ?? ''}</head>
      <body${page.bodyAttrs ?? ''}><main data-facetheory-view>${page.body ?? ''}</main></body>
    </html>`;
}

async function fetchDestination(
  page: DestinationPage | string,
  csp: string | null = STRICT_DESTINATION_CSP,
): Promise<FaceNavigationSnapshot> {
  const html =
    typeof page === 'string' ? navigationDocument({ body: page }) : navigationDocument(page);
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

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

test('repro_occ_eb7c0120da11: a destination that breaks its own CSP is refused, not injected', async () => {
  // Each page is well-formed and would execute if injected under the strict
  // destination policy it declares.
  const violations: ReadonlyArray<readonly [string, DestinationPage | string]> = [
    ['inline event handler', '<button onclick="alert(1)">Go</button>'],
    ['executable URL', '<a href="javascript:alert(1)">Go</a>'],
    ['decoded executable URL', '<a href="javascript&#58;alert(1)">Go</a>'],
    ['inline style attribute', { body: '<p>Go</p>', bodyAttrs: ' style="color:red"' }],
    ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ];

  for (const [label, page] of violations) {
    await assert.rejects(
      () => fetchDestination(page),
      (error: unknown) => {
        assert.ok(error instanceof Error, `${label} must be refused with an error`);
        return true;
      },
      `the destination ${label} must be refused before injection`,
    );
  }
});

test('repro_occ_eb7c0120da11: a compliant destination carries its policy on the snapshot', async () => {
  const snapshot = await fetchDestination({
    body: '<a href="/docs">Docs</a>',
  });
  assert.equal(snapshot.csp?.inlineScriptsAllowed, false);
  assert.equal(snapshot.csp?.inlineStylesAllowed, false);
});

test('repro_occ_eb7c0120da11: a refused navigation leaves the live DOM untouched', async () => {
  // The sink is what the row is really about: a snapshot that reaches
  // `applyFaceNavigationSnapshot` is injected verbatim, so the refusal has to
  // happen upstream. This asserts the refusal ordering the controller relies on:
  // the fetch throws, so no snapshot exists to apply.
  const dom = new JSDOM('<!doctype html><html><body><main data-facetheory-view>current</main></body></html>', {
    url: 'http://localhost/',
  });

  try {
    const before = dom.window.document.body.innerHTML;
    let snapshot: FaceNavigationSnapshot | undefined;
    await assert.rejects(async () => {
      snapshot = await fetchDestination('<button onclick="alert(1)">Go</button>');
    });
    assert.equal(snapshot, undefined, 'a refused destination yields no snapshot to inject');

    if (snapshot !== undefined) {
      applyFaceNavigationSnapshot(snapshot, { document: dom.window.document });
    }
    assert.equal(dom.window.document.body.innerHTML, before);
    assert.equal(dom.window.document.querySelectorAll('[onclick]').length, 0);
  } finally {
    dom.window.close();
  }
});
