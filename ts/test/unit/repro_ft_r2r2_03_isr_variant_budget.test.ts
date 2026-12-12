// repro_FT-R2R2-03 — the ISR request-variant budget.
//
// Two residuals, both reproduced here before they were closed:
//
//   1. Path-parameter fan-out was uncapped. The budget only counted cache keys
//      whose request carried a query, so a caller walking `/items/1`,
//      `/items/2`, … on one route pattern minted a metadata record, a lease, and
//      an object-store write per value with nothing bounding it.
//   2. The budget is a per-instance map, so it cannot bound a fleet by itself -
//      and an instance that had exhausted its budget refused a variant another
//      instance had already persisted, so two instances of the same fleet
//      disagreed about an entry the shared metadata store was holding.
//
// The first is closed by counting a request variant (route, tenant, path
// parameters, query) instead of a query-bearing cache key. The second is closed
// at the read boundary: a budget refusal no longer hides a fresh entry that the
// shared store already holds. It is a read, so the bound on *created* variants is
// unchanged, and the per-instance nature of the creation budget stays a named,
// documented limit rather than becoming a silent fleet-wide claim.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createFaceApp } from '../../src/app.js';
import {
  type CommitIsrGenerationInput,
  InMemoryHtmlStore,
  InMemoryIsrMetaStore,
  type IsrMetaRecord,
  type ReleaseIsrLeaseInput,
  type TryAcquireIsrLeaseInput,
  type TryAcquireIsrLeaseResult,
} from '../../src/isr.js';
import type { FaceResponse } from '../../src/types.js';

class CountingMetaStore extends InMemoryIsrMetaStore {
  getCalls = 0;
  leaseCalls = 0;
  commitCalls = 0;

  override async get(cacheKey: string): Promise<IsrMetaRecord | null> {
    this.getCalls += 1;
    return await super.get(cacheKey);
  }

  override async tryAcquireLease(
    input: TryAcquireIsrLeaseInput,
  ): Promise<TryAcquireIsrLeaseResult> {
    this.leaseCalls += 1;
    return await super.tryAcquireLease(input);
  }

  override async commitGeneration(input: CommitIsrGenerationInput): Promise<void> {
    this.commitCalls += 1;
    await super.commitGeneration(input);
  }

  override async releaseLease(input: ReleaseIsrLeaseInput): Promise<void> {
    await super.releaseLease(input);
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

function decodeBody(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

function isrState(response: FaceResponse): string | undefined {
  return response.headers['x-facetheory-isr']?.[0];
}

function detailRouteApp(options: {
  htmlStore: CountingHtmlStore;
  metaStore: CountingMetaStore;
  maxVariants: number;
}) {
  return createFaceApp({
    faces: [
      {
        route: '/items/{id}',
        mode: 'isr',
        revalidateSeconds: 60,
        render: (ctx) => ({ html: `<main>item-${ctx.params.id}</main>` }),
      },
    ],
    isr: {
      htmlStore: options.htmlStore,
      metaStore: options.metaStore,
      maxQueryVariantsPerRoute: options.maxVariants,
    },
  });
}

test('repro_FT-R2R2-03: path-parameter fan-out is bounded by the same budget', async () => {
  const htmlStore = new CountingHtmlStore();
  const metaStore = new CountingMetaStore();
  const app = detailRouteApp({ htmlStore, metaStore, maxVariants: 2 });

  // Two values on one route pattern are admitted and persist normally.
  for (const id of ['1', '2']) {
    const response = await app.handle({ method: 'GET', path: `/items/${id}` });
    assert.equal(response.status, 200);
    assert.notEqual(isrState(response), 'bypass');
  }
  assert.equal(metaStore.commitCalls, 2);
  assert.equal(htmlStore.writeCalls, 2);

  // The third value still renders — the caller is not punished for a variant the
  // cache refuses — but it persists nothing.
  const overBudget = await app.handle({ method: 'GET', path: '/items/3' });
  assert.equal(overBudget.status, 200);
  assert.equal(isrState(overBudget), 'bypass');
  assert.deepEqual(overBudget.headers['cache-control'], ['private, no-store']);
  assert.equal(metaStore.commitCalls, 2);
  assert.equal(htmlStore.writeCalls, 2);
  assert.equal(metaStore.debugSnapshot().length, 2);

  // A fourth value is refused too: the cap is a bound, not a one-off.
  const overBudgetAgain = await app.handle({ method: 'GET', path: '/items/4' });
  assert.equal(isrState(overBudgetAgain), 'bypass');
  assert.equal(metaStore.commitCalls, 2);
});

test('repro_FT-R2R2-03: query and path variants share one budget', async () => {
  const htmlStore = new CountingHtmlStore();
  const metaStore = new CountingMetaStore();
  const app = createFaceApp({
    faces: [
      {
        route: '/items/{id}',
        mode: 'isr',
        revalidateSeconds: 60,
        render: (ctx) => ({
          html: `<main>item-${ctx.params.id}-${ctx.request.query.page?.[0] ?? '1'}</main>`,
        }),
      },
    ],
    isr: {
      htmlStore,
      metaStore,
      maxQueryVariantsPerRoute: 2,
    },
  });

  // Two variants of any shape are admitted; the third is refused whatever mix of
  // path and query it walks. That is what stops a caller alternating dimensions
  // to multiply the bound.
  assert.notEqual(isrState(await app.handle({ method: 'GET', path: '/items/1' })), 'bypass');
  assert.notEqual(
    isrState(await app.handle({ method: 'GET', path: '/items/1?page=2' })),
    'bypass',
  );
  assert.equal(isrState(await app.handle({ method: 'GET', path: '/items/2' })), 'bypass');
  assert.equal(isrState(await app.handle({ method: 'GET', path: '/items/2?page=2' })), 'bypass');
  assert.equal(metaStore.commitCalls, 2);
});

test('repro_FT-R2R2-03: an over-budget instance still serves a variant the fleet persisted', async () => {
  // One shared metadata store and object store, two runtimes: the shape of two
  // Lambda instances behind the same cache.
  const htmlStore = new CountingHtmlStore();
  const metaStore = new CountingMetaStore();

  const warm = detailRouteApp({ htmlStore, metaStore, maxVariants: 2 });
  const warmFirst = await warm.handle({ method: 'GET', path: '/items/1' });
  assert.equal(isrState(warmFirst), 'miss');
  const warmSecond = await warm.handle({ method: 'GET', path: '/items/2' });
  assert.equal(isrState(warmSecond), 'miss');
  assert.equal(metaStore.commitCalls, 2);

  // A second instance with no budget left of its own. Its third *new* variant is
  // still refused for creation…
  const cold = detailRouteApp({ htmlStore, metaStore, maxVariants: 2 });
  assert.notEqual(isrState(await cold.handle({ method: 'GET', path: '/items/1' })), 'bypass');
  assert.notEqual(isrState(await cold.handle({ method: 'GET', path: '/items/2' })), 'bypass');

  const before = { commits: metaStore.commitCalls, writes: htmlStore.writeCalls };
  const fresh = await cold.handle({ method: 'GET', path: '/items/1' });
  assert.equal(fresh.status, 200);
  // …but it reads the entry the fleet already holds instead of rendering around
  // it: a cache hit must not depend on which instance took the request.
  assert.equal(isrState(fresh), 'hit');
  assert.equal(metaStore.commitCalls, before.commits);
  assert.equal(htmlStore.writeCalls, before.writes);

  // And a variant nobody persisted is still a bypass: the read-through cannot be
  // used to create entries.
  const unpersisted = await cold.handle({ method: 'GET', path: '/items/9' });
  assert.equal(isrState(unpersisted), 'bypass');
  assert.equal(metaStore.commitCalls, before.commits);
  assert.equal(htmlStore.writeCalls, before.writes);
  assert.equal(metaStore.debugSnapshot().length, 2);
});

test('repro_FT-R2R2-03: a refused variant is never served from a stale or private entry', async () => {
  const htmlStore = new CountingHtmlStore();
  const metaStore = new CountingMetaStore();
  let nowMs = 1_000;
  const warm = createFaceApp({
    faces: [
      {
        route: '/items/{id}',
        mode: 'isr',
        revalidateSeconds: 1,
        render: (ctx) => ({ html: `<main>item-${ctx.params.id}</main>` }),
      },
    ],
    isr: { htmlStore, metaStore, now: () => nowMs, maxQueryVariantsPerRoute: 2 },
  });

  // Two entries, both admitted by the warm instance.
  assert.equal(isrState(await warm.handle({ method: 'GET', path: '/items/1' })), 'miss');
  assert.equal(isrState(await warm.handle({ method: 'GET', path: '/items/2' })), 'miss');

  // Past the TTL both records are stale.
  nowMs += 5_000;

  // A second instance spends its single slot on `/items/1` (which it regenerates,
  // so that key is fresh again) and then refuses `/items/2`. The refused key has a
  // record in the shared store — but a stale one, and the read-through is
  // fresh-only, so it is not served: the stale window belongs to an entry's own
  // key, not to a caller walking new variants.
  const cold = createFaceApp({
    faces: [
      {
        route: '/items/{id}',
        mode: 'isr',
        revalidateSeconds: 1,
        render: (ctx) => ({ html: `<main>cold-${ctx.params.id}</main>` }),
      },
    ],
    isr: { htmlStore, metaStore, now: () => nowMs, maxQueryVariantsPerRoute: 1 },
  });
  assert.equal(isrState(await cold.handle({ method: 'GET', path: '/items/1' })), 'miss');
  const refused = await cold.handle({ method: 'GET', path: '/items/2' });
  assert.equal(isrState(refused), 'bypass');
  assert.deepEqual(refused.headers['cache-control'], ['private, no-store']);
  assert.ok(!decodeBody(refused.body as Uint8Array).includes('item-2'));

  // An authenticated request never reads the shared entry through the budget
  // refusal, so the fail-closed request-private guard still wins.
  const privateMeta = new CountingMetaStore();
  const privateApp = createFaceApp({
    faces: [
      {
        route: '/items/{id}',
        mode: 'isr',
        revalidateSeconds: 60,
        render: (ctx) => ({ html: `<main>item-${ctx.params.id}</main>` }),
      },
    ],
    isr: { htmlStore, metaStore: privateMeta, maxQueryVariantsPerRoute: 1 },
  });
  assert.equal(isrState(await privateApp.handle({ method: 'GET', path: '/items/1' })), 'miss');
  const guarded = await privateApp.handle({
    method: 'GET',
    path: '/items/2',
    headers: { authorization: ['Bearer token'] },
  });
  assert.equal(isrState(guarded), 'bypass');
  assert.deepEqual(guarded.headers['cache-control'], ['private, no-store']);
});
