// repro_FT-R2R2-05 — stale-if-error generation coherence.
//
// The residual: under `stale-if-error` an edge may serve generation-N HTML while
// the origin has committed generation N+1. The page's embedded sidecar pointer
// then 404s, and the client threw instead of degrading — no data leak, but a
// coherence edge that produced a broken page rather than a stale one.
//
// Two properties are proved here, in that order.
//
//   1. The origin never mixes generations: a superseded pointer is answered 404
//      with bytes from no generation at all, and the current generation serves only
//      its own pair. Content cannot cross a generation boundary at the cache.
//   2. The client degrades instead of throwing. A 404/410 for the sidecar means
//      "the generation that wrote this pointer is gone", so the browser loader
//      returns no data and SPA navigation drops hydration while keeping the one
//      generation's HTML it already fetched. Every other failure still throws.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  FaceHydrationDataUnavailableError,
  FACE_HYDRATION_DATA_LINK_ID,
  FACE_HYDRATION_DATA_LINK_REL,
  loadFaceHydrationData,
} from '../../src/client/index.js';
import { createFaceApp } from '../../src/app.js';
import { InMemoryHtmlStore, InMemoryIsrMetaStore } from '../../src/isr.js';
import { applyFaceNavigationSnapshot, loadFaceNavigationHydrationData, parseFaceNavigationSnapshot } from '../../src/spa.js';
import type { FaceResponse } from '../../src/types.js';

function decodeBody(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

function sidecarHref(html: string): string {
  const tag = /<link\b[^>]*__FACETHEORY_DATA_URL__[^>]*>/i.exec(html)?.[0];
  assert.ok(tag, 'expected an external hydration link tag');
  const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
  assert.ok(href, 'expected an external hydration href');
  return href.replace(/&amp;/g, '&');
}

function isrState(response: FaceResponse): string | undefined {
  return response.headers['x-facetheory-isr']?.[0];
}

function generationApp() {
  const htmlStore = new InMemoryHtmlStore();
  const metaStore = new InMemoryIsrMetaStore();
  let nowMs = 1_000;
  let renderCount = 0;
  const app = createFaceApp({
    faces: [
      {
        route: '/accounts/{id}',
        mode: 'isr',
        revalidateSeconds: 1,
        render: () => {
          const seq = (renderCount += 1);
          return {
            csp: { inlineScripts: false, inlineStyles: false, rawHead: false },
            html: `<main>account-${seq}</main>`,
            hydration: { data: { seq }, bootstrapModule: '/assets/account-entry.js' },
          };
        },
      },
    ],
    isr: { htmlStore, metaStore, now: () => nowMs },
  });
  return {
    app,
    advance(ms: number) {
      nowMs += ms;
    },
  };
}

test('repro_FT-R2R2-05: a superseded generation answers 404 with no generation bytes', async () => {
  const { app, advance } = generationApp();

  const first = await app.handle({ method: 'GET', path: '/accounts/42' });
  const firstHref = sidecarHref(decodeBody(first.body as Uint8Array));
  assert.equal((await app.handle({ method: 'GET', path: firstHref })).status, 200);

  advance(2_000);
  const second = await app.handle({ method: 'GET', path: '/accounts/42' });
  assert.equal(isrState(second), 'miss');
  const secondHref = sidecarHref(decodeBody(second.body as Uint8Array));
  assert.notEqual(secondHref, firstHref);

  // The stale page's pointer: refused, and the body carries no generation's data —
  // not the superseded generation's and not the current one's.
  const stale = await app.handle({ method: 'GET', path: firstHref });
  assert.equal(stale.status, 404);
  assert.deepEqual(stale.headers['cache-control'], ['no-store']);
  assert.equal(stale.headers['x-facetheory-isr'], undefined);
  const staleBody = decodeBody(stale.body as Uint8Array);
  assert.ok(!staleBody.includes('"seq":1'));
  assert.ok(!staleBody.includes('"seq":2'));

  // And the current generation serves exactly its own pair: the page names the
  // pointer, and the pointer returns that generation's data.
  const current = await app.handle({ method: 'GET', path: secondHref });
  assert.equal(current.status, 200);
  assert.equal(decodeBody(current.body as Uint8Array).trim(), '{"seq":2}');
});

test('repro_FT-R2R2-05: the browser hydration loader degrades on a superseded sidecar', async () => {
  const dom = new JSDOM(
    `<!doctype html><html><head><link id="${FACE_HYDRATION_DATA_LINK_ID}" rel="${FACE_HYDRATION_DATA_LINK_REL}" href="/accounts/42?__facetheory_isr_hydration=gone"></head><body></body></html>`,
    { url: 'http://localhost/' },
  );

  try {
    for (const status of [404, 410]) {
      const calls: string[] = [];
      const data = await loadFaceHydrationData({
        document: dom.window.document,
        fetcher: async (input) => {
          calls.push(String(input));
          return new Response('Not Found', {
            status,
            headers: { 'content-type': 'text/plain' },
          });
        },
      });

      // Degraded, not thrown: the page keeps rendering from its own generation's
      // HTML and simply does not hydrate.
      assert.equal(data, null, `HTTP ${String(status)} must degrade to no data`);
      assert.equal(calls.length, 1);
    }

    // Every other failure still fails loudly.
    for (const status of [500, 403, 400]) {
      await assert.rejects(
        () =>
          loadFaceHydrationData({
            document: dom.window.document,
            fetcher: async () => new Response('nope', { status }),
          }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.ok(
            !(error instanceof FaceHydrationDataUnavailableError),
            `HTTP ${String(status)} is not a superseded generation`,
          );
          return true;
        },
      );
    }

    // The strict primitive keeps its refusal, so a caller that wants the error can
    // still have it.
    const { fetchExternalFaceHydrationData } = await import('../../src/client/index.js');
    await assert.rejects(
      () =>
        fetchExternalFaceHydrationData('/accounts/42?__facetheory_isr_hydration=gone', {
          document: dom.window.document,
          fetcher: async () => new Response('Not Found', { status: 404 }),
        }),
      FaceHydrationDataUnavailableError,
    );
  } finally {
    dom.window.close();
  }
});

test('repro_FT-R2R2-05: SPA navigation keeps one generation and drops hydration', async () => {
  const dom = new JSDOM('<!doctype html><html><body><main data-facetheory-view>old</main></body></html>', {
    url: 'http://localhost/',
  });

  try {
    const snapshot = parseFaceNavigationSnapshot(
      `<!doctype html><html><head><title>Next</title>
        <link id="${FACE_HYDRATION_DATA_LINK_ID}" rel="${FACE_HYDRATION_DATA_LINK_REL}" href="/accounts/42?__facetheory_isr_hydration=gone">
      </head><body><main data-facetheory-view><p>stale generation body</p></main></body></html>`,
      {
        // The destination in this fixture declares no Content-Security-Policy, so
        // the snapshot carries that verdict and stays injectable.
        contentSecurityPolicy: null,
        parser: new dom.window.DOMParser(),
        viewSelector: '[data-facetheory-view]',
      },
    );
    assert.equal(snapshot.hydration?.type, 'external');

    const degraded = await loadFaceNavigationHydrationData(snapshot, {
      allowedOrigin: 'http://localhost',
      fetcher: async () => new Response('Not Found', { status: 404 }),
    });

    // Degraded, not thrown: no data from another generation, and the injected HTML
    // is still the one generation the snapshot came from.
    assert.equal(degraded.hydration, null);
    assert.equal(degraded.viewHtml?.trim(), '<p>stale generation body</p>');

    applyFaceNavigationSnapshot(degraded, {
      document: dom.window.document,
      viewSelector: '[data-facetheory-view]',
    });
    assert.match(dom.window.document.body.innerHTML, /stale generation body/);

    // A 5xx is still an error: it is a broken origin, not a retired generation.
    await assert.rejects(
      () =>
        loadFaceNavigationHydrationData(snapshot, {
          allowedOrigin: 'http://localhost',
          fetcher: async () => new Response('boom', { status: 503 }),
        }),
      /hydration data fetch failed/,
    );
  } finally {
    dom.window.close();
  }
});
