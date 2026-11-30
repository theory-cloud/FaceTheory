import assert from 'node:assert/strict';
import test from 'node:test';

import { InMemoryIsrMetaStore } from '../../src/isr.js';
import {
  createJourneyClock,
  JOURNEY_CACHE_KEY,
  JOURNEY_HTML_POINTER_V2,
  runIsrMetaStoreJourney,
} from '../helpers/isr-meta-store-journey.js';

test('isr meta store journey: InMemoryIsrMetaStore satisfies the shared contract', async () => {
  const store = new InMemoryIsrMetaStore();

  const result = await runIsrMetaStoreJourney(
    store,
    'InMemoryIsrMetaStore',
    createJourneyClock(),
  );

  assert.equal(result.created.leaseOwner, 'journey-owner-a');
  assert.equal(result.committed.htmlPointer !== null, true);
  assert.equal(result.revalidated.htmlPointer, JOURNEY_HTML_POINTER_V2);
});

test('isr meta store journey: InMemoryIsrMetaStore keeps extra records isolated', async () => {
  const store = new InMemoryIsrMetaStore();

  await runIsrMetaStoreJourney(
    store,
    'InMemoryIsrMetaStore',
    createJourneyClock(),
  );

  // The shared journey touches one cache key; a second key must stay absent so the
  // contract run cannot be satisfied by a single global record.
  assert.equal(await store.get('/another-route'), null);
  assert.equal(store.debugSnapshot().length, 1);
  assert.equal(store.debugSnapshot()[0]?.cacheKey, JOURNEY_CACHE_KEY);
});
