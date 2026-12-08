// repro_occ_30dcc3c91a1b, repro_occ_5f5740211bff and repro_occ_b584bd16bba0 —
// the three queued ISR scan rows, re-proved against this tree.
//
// The 2026-12-06 scan packet was triaged on 2026-12-07 with these rows
// `SCAN_OPEN_QUEUED`, but each shape was already refused at the packet's own
// recorded base: the fixes landed 2026-10-18, in
//   cd761d9 fix(isr): cap query-variant cache keys per route
//   cb7b93b fix(isr): bypass the shared cache for non-GET/HEAD and body-bearing requests
//   b8200dd fix(isr): bind hydration sidecars to the current generation
// and all three are ancestors of `8f85e77`, the packet's `base_sha`.
//
// Each test below is a repro of the scanner's stated shape, not a restatement of
// the fix: it drives the public `createFaceApp` surface and asserts the refusal a
// caller observes. `occ_5f5740211bff` is re-proved here from the code rather than
// adopted from the engagement findings that cite the same scan id as refuted —
// those findings are not accepted scan evidence.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createFaceApp } from '../../src/app.js';
import {
  type CommitIsrGenerationInput,
  InMemoryHtmlStore,
  InMemoryIsrMetaStore,
  type IsrMetaRecord,
  type IsrMetaStore,
  type ReleaseIsrLeaseInput,
  type TryAcquireIsrLeaseInput,
  type TryAcquireIsrLeaseResult,
} from '../../src/isr.js';
import type { FaceResponse } from '../../src/types.js';

function decodeBody(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

function encodeBody(body: string): Uint8Array {
  return new TextEncoder().encode(body);
}

function externalHydrationHref(html: string): string {
  const tag = /<link\b[^>]*__FACETHEORY_DATA_URL__[^>]*>/i.exec(html)?.[0];
  assert.ok(tag, 'expected external hydration link tag');
  const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
  assert.ok(href, 'expected external hydration href');
  return href.replace(/&amp;/g, '&');
}

class CountingStore implements IsrMetaStore {
  readonly inner = new InMemoryIsrMetaStore();
  getCalls = 0;
  leaseCalls = 0;
  commitCalls = 0;
  releaseLeaseCalls = 0;

  async get(cacheKey: string): Promise<IsrMetaRecord | null> {
    this.getCalls += 1;
    return await this.inner.get(cacheKey);
  }

  async invalidate(cacheKey: string): Promise<void> {
    await this.inner.invalidate(cacheKey);
  }

  async tryAcquireLease(
    input: TryAcquireIsrLeaseInput,
  ): Promise<TryAcquireIsrLeaseResult> {
    this.leaseCalls += 1;
    return await this.inner.tryAcquireLease(input);
  }

  async commitGeneration(input: CommitIsrGenerationInput): Promise<void> {
    this.commitCalls += 1;
    await this.inner.commitGeneration(input);
  }

  async releaseLease(input: ReleaseIsrLeaseInput): Promise<void> {
    this.releaseLeaseCalls += 1;
    await this.inner.releaseLease(input);
  }

  debugSnapshot(): IsrMetaRecord[] {
    return this.inner.debugSnapshot();
  }
}

class CountingHtmlStore extends InMemoryHtmlStore {
  writeCalls = 0;

  override async write(
    input: Parameters<InMemoryHtmlStore['write']>[0],
  ): Promise<Awaited<ReturnType<InMemoryHtmlStore['write']>>> {
    this.writeCalls += 1;
    return await super.write(input);
  }
}

function isrState(response: FaceResponse): string | undefined {
  return response.headers['x-facetheory-isr']?.[0];
}

test('repro_occ_30dcc3c91a1b: the default query-variant budget bounds ISR fan-out', async () => {
  // The row: "Unbounded query variants create persistent ISR regeneration and
  // storage fan-out". The default cache key still partitions by query, so the
  // bound is on persistence: past the per-route budget a new variant renders
  // fresh and private instead of minting metadata, a lease and an HTML object.
  const htmlStore = new CountingHtmlStore();
  const metaStore = new CountingStore();
  let renderCount = 0;

  const app = createFaceApp({
    faces: [
      {
        route: '/feed',
        mode: 'isr',
        revalidateSeconds: 60,
        render: (ctx) => {
          const page = ctx.request.query.page?.[0] ?? 'none';
          renderCount += 1;
          return { html: `<main>feed-${page}</main>` };
        },
      },
    ],
    isr: { htmlStore, metaStore, maxQueryVariantsPerRoute: 2 },
  });

  for (const page of ['1', '2']) {
    const admitted = await app.handle({ method: 'GET', path: `/feed?page=${page}` });
    assert.equal(admitted.status, 200);
    assert.notEqual(isrState(admitted), 'bypass');
  }

  const admittedCommits = metaStore.commitCalls;
  const admittedWrites = htmlStore.writeCalls;
  assert.equal(admittedCommits, 2);
  assert.equal(admittedWrites, 2);

  const overBudget = await app.handle({ method: 'GET', path: '/feed?page=3' });
  // Still renders — the caller is not punished for a variant the cache refuses.
  assert.equal(overBudget.status, 200);
  assert.ok(decodeBody(overBudget.body as Uint8Array).includes('feed-3'));
  assert.equal(isrState(overBudget), 'bypass');
  assert.deepEqual(overBudget.headers['cache-control'], ['private, no-store']);
  // And it leaves no trace in the shared metadata store or object store.
  assert.equal(metaStore.commitCalls, admittedCommits);
  assert.equal(htmlStore.writeCalls, admittedWrites);
  assert.equal(metaStore.debugSnapshot().length, 2);

  const overBudgetAgain = await app.handle({ method: 'GET', path: '/feed?page=3' });
  assert.equal(isrState(overBudgetAgain), 'bypass');
  assert.equal(renderCount, 4);
});

test('repro_occ_5f5740211bff: method- and body-bearing ISR requests never share a cache entry', async () => {
  // The row: "ISR shares cache entries across HTTP methods and request bodies".
  // The refusal is at the ISR runtime, before cache-key derivation, so no method
  // or body shape can reach the shared entry — and a later GET still starts from
  // a clean cache.
  const htmlStore = new CountingHtmlStore();
  const metaStore = new CountingStore();
  let renderCount = 0;

  const app = createFaceApp({
    faces: [
      {
        route: '/submit',
        mode: 'isr',
        revalidateSeconds: 60,
        render: (ctx) => {
          renderCount += 1;
          const method = ctx.request.method;
          const body = ctx.request.body
            ? decodeBody(ctx.request.body as Uint8Array)
            : '';
          return { html: `<main>submit-${method}-${body || 'empty'}</main>` };
        },
      },
    ],
    isr: { htmlStore, metaStore },
  });

  const shapes: Array<{ method: string; body?: Uint8Array }> = [
    { method: 'POST', body: encodeBody('{"payload":"one"}') },
    { method: 'POST', body: encodeBody('{"payload":"two"}') },
    { method: 'PUT' },
    { method: 'DELETE' },
    { method: 'GET', body: encodeBody('{"payload":"three"}') },
  ];

  for (const shape of shapes) {
    const response = await app.handle({ ...shape, path: '/submit' });
    assert.equal(response.status, 200, `${shape.method} must render`);
    assert.equal(isrState(response), 'bypass', `${shape.method} must bypass the cache`);
    assert.deepEqual(response.headers['cache-control'], ['private, no-store']);
  }

  // Distinct bodies are distinct renders: the shared entry never absorbed one.
  assert.equal(renderCount, shapes.length);
  assert.equal(metaStore.getCalls, 0);
  assert.equal(metaStore.leaseCalls, 0);
  assert.equal(metaStore.commitCalls, 0);
  assert.equal(htmlStore.writeCalls, 0);
  assert.deepEqual(metaStore.debugSnapshot(), []);

  // A body-less GET is the first shareable request, and it caches normally.
  const cached = await app.handle({ method: 'GET', path: '/submit' });
  assert.equal(isrState(cached), 'miss');
  const cachedAgain = await app.handle({ method: 'GET', path: '/submit' });
  assert.equal(isrState(cachedAgain), 'hit');
  assert.equal(metaStore.debugSnapshot().length, 1);
});

test('repro_occ_b584bd16bba0: a superseded hydration sidecar pointer is refused', async () => {
  // The row: "Superseded ISR hydration sidecar URLs remain readable after
  // regeneration". A syntactically valid pointer from the previous generation is
  // answered 404 with no ISR marker, so it is indistinguishable from a malformed
  // token and gives the caller no oracle.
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
          const seq = ++renderCount;
          return {
            csp: { inlineScripts: false, inlineStyles: false, rawHead: false },
            html: `<main>account-${seq}</main>`,
            hydration: {
              data: { seq },
              bootstrapModule: '/assets/account-entry.js',
            },
          };
        },
      },
    ],
    isr: { htmlStore, metaStore, now: () => nowMs },
  });

  const first = await app.handle({ method: 'GET', path: '/accounts/42' });
  const firstHref = externalHydrationHref(decodeBody(first.body as Uint8Array));
  const firstSidecar = await app.handle({ method: 'GET', path: firstHref });
  assert.equal(firstSidecar.status, 200);

  // Regenerate past the TTL: generation 2 commits a new pointer.
  nowMs += 2_000;
  const second = await app.handle({ method: 'GET', path: '/accounts/42' });
  assert.equal(isrState(second), 'miss');
  const secondHref = externalHydrationHref(decodeBody(second.body as Uint8Array));
  assert.notEqual(secondHref, firstHref);
  assert.equal(renderCount, 2);

  // The superseded pointer is stale but syntactically valid.
  const stale = await app.handle({ method: 'GET', path: firstHref });
  assert.equal(stale.status, 404);
  assert.deepEqual(stale.headers['cache-control'], ['no-store']);
  assert.equal(stale.headers['x-facetheory-isr'], undefined);
  assert.ok(!decodeBody(stale.body as Uint8Array).includes('account-1'));

  // A forged pointer with the same cache-key digest but a new generation suffix
  // is refused too: the check is generation identity, not just syntax.
  const forged = firstHref.replace(/\/[0-9]+-[0-9a-f-]+\.hydration\.json$/i, `/9999999-${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}.hydration.json`);
  const forgedResponse = await app.handle({ method: 'GET', path: forged });
  assert.equal(forgedResponse.status, 404);

  // Positive control: the current generation still serves.
  const current = await app.handle({ method: 'GET', path: secondHref });
  assert.equal(current.status, 200);
  assert.equal(renderCount, 2);
});
