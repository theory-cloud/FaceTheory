import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CreateTableCommand,
  DeleteItemCommand,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import { createStatefulDynamoDBClient } from '@theory-cloud/tabletheory-ts/testkit';

import { createFaceApp } from '../../src/app.js';
import { InMemoryHtmlStore, type IsrMetaStore } from '../../src/isr.js';
import { createTableTheoryIsrMetaStore } from '../../src/tabletheory/index.js';
import {
  createJourneyClock,
  JOURNEY_ETAG_V2,
  JOURNEY_HTML_POINTER_V1,
  JOURNEY_HTML_POINTER_V2,
  JOURNEY_LEASE_DURATION_MS,
  JOURNEY_REVALIDATE_SECONDS,
  JOURNEY_START_MS,
  runIsrMetaStoreJourney,
} from '../helpers/isr-meta-store-journey.js';

/**
 * The TableTheory-backed ISR metadata store is the production surface: in a deployed
 * FaceTheory app it is the only thing standing between a request and DynamoDB. These
 * tests drive the real `createFaceTheoryIsrMetaStore` from
 * `@theory-cloud/tabletheory-ts/facetheory` through TableTheory's own stateful
 * DynamoDB testkit, so the conditional writes, the lease conditions and the persisted
 * attribute names are exercised end to end instead of against a hand-written fake.
 *
 * `@aws-sdk/client-dynamodb` is TableTheory's declared peer dependency and supplies
 * the command classes the testkit dispatches on; no AWS call leaves the process.
 */

const TABLE_NAME = 'facetheory-isr-meta';

const META_SK = 'META';
const LOCK_SK = 'LOCK';
const DEFAULT_PK_PREFIX = 'CACHE#';
const LEASE_TTL_BUFFER_SECONDS = 60 * 60;

interface Harness {
  /** The real store, wired to the testkit client. */
  store: IsrMetaStore;
  /** Raw table contents, so a test can assert what was actually persisted. */
  items: () => Record<string, unknown>[];
  /** Command class names the store has sent, in order. */
  commands: string[];
  resetCommands: () => void;
  /** Reading of the injected clock the store was built with. */
  clock: ReturnType<typeof createJourneyClock>;
  /** Deletes one metadata row, which is what DynamoDB TTL expiry looks like. */
  expireMetadataRow: (cacheKey: string) => Promise<void>;
  /** Deletes every metadata row regardless of the cache key it was written under. */
  expireAllMetadataRows: () => Promise<void>;
}

async function createHarness(
  options: { metaTtlSeconds?: number; startMs?: number } = {},
): Promise<Harness> {
  const { fake, client } = createStatefulDynamoDBClient();
  await client.send(
    new CreateTableCommand({
      TableName: TABLE_NAME,
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      AttributeDefinitions: [
        { AttributeName: 'pk', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
      ],
      BillingMode: 'PAY_PER_REQUEST',
    }),
  );

  const commands: string[] = [];
  const recordingClient = {
    send: async (command: { constructor: { name: string } }) => {
      commands.push(command.constructor.name);
      return await client.send(command as never);
    },
  } as unknown as DynamoDBClient;

  const clock = createJourneyClock(options.startMs ?? JOURNEY_START_MS);
  const deleteRow = async (pk: string, sk: string): Promise<void> => {
    await client.send(
      new DeleteItemCommand({
        TableName: TABLE_NAME,
        Key: { pk: { S: pk }, sk: { S: sk } },
      }),
    );
  };

  const store = createTableTheoryIsrMetaStore({
    config: {
      ddb: recordingClient,
      tableName: TABLE_NAME,
      ...(options.metaTtlSeconds === undefined
        ? {}
        : { metaTtlSeconds: options.metaTtlSeconds }),
    },
  });

  return {
    store,
    items: () => fake.items(TABLE_NAME),
    commands,
    resetCommands: () => {
      commands.length = 0;
    },
    clock,
    expireMetadataRow: async (cacheKey: string) => {
      await deleteRow(`${DEFAULT_PK_PREFIX}${cacheKey}`, META_SK);
    },
    expireAllMetadataRows: async () => {
      for (const row of fake.items(TABLE_NAME)) {
        if ((row.sk as { S?: string } | undefined)?.S !== META_SK) continue;
        const pk = (row.pk as { S?: string } | undefined)?.S;
        if (pk === undefined) continue;
        await deleteRow(pk, META_SK);
      }
    },
  };
}

function rowFor(
  items: Record<string, unknown>[],
  sortKey: string,
): Record<string, unknown> {
  const row = items.find(
    (item) => (item.sk as { S?: string } | undefined)?.S === sortKey,
  );
  assert.ok(row, `expected a persisted ${sortKey} row`);
  return row;
}

function numberAttribute(row: Record<string, unknown>, name: string): number {
  const value = row[name] as { N?: string } | undefined;
  assert.equal(typeof value?.N, 'string', `expected numeric attribute ${name}`);
  const numeric = Number(value?.N);
  assert.equal(
    String(numeric),
    value?.N,
    `attribute ${name} must be an integer, not a float or an ISO string`,
  );
  return numeric;
}

function stringAttribute(row: Record<string, unknown>, name: string): string {
  const value = row[name] as { S?: string } | undefined;
  assert.equal(typeof value?.S, 'string', `expected string attribute ${name}`);
  return String(value?.S);
}

function decodeBody(body: unknown): string {
  assert.ok(body instanceof Uint8Array, 'expected a byte body');
  return new TextDecoder().decode(body);
}

/** The cache key a persisted metadata row was written under. */
function cacheKeyOf(row: Record<string, unknown>): string {
  const pk = stringAttribute(row, 'pk');
  assert.equal(
    pk.startsWith(DEFAULT_PK_PREFIX),
    true,
    'the metadata row is keyed by the cache-key prefix',
  );
  return pk.slice(DEFAULT_PK_PREFIX.length);
}

test('isr meta store journey: the real TableTheory store satisfies the shared contract', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });

  await runIsrMetaStoreJourney(
    harness.store,
    'TableTheoryIsrMetaStore',
    harness.clock,
  );

  // The journey leaves exactly one published metadata row and no lease row.
  const items = harness.items();
  assert.equal(items.length, 1);
  assert.equal(stringAttribute(items[0] ?? {}, 'sk'), META_SK);
  assert.equal(
    stringAttribute(items[0] ?? {}, 's3_key'),
    JOURNEY_HTML_POINTER_V2,
  );
});

test('isr meta store journey: refusing to hold the lease never writes the metadata row', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const cacheKey = '/pricing';

  // An acquire whose conditional put loses writes the LOCK row only, never a META
  // row: the generation is not published until the winner commits.
  const first = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.equal(first.acquired, true);
  assert.equal(await harness.store.get(cacheKey), null);
  assert.deepEqual(
    harness.items().map((item) => stringAttribute(item, 'sk')),
    [LOCK_SK],
  );
});

test('isr meta store journey: the persisted metadata row is the documented cache record', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const cacheKey = '/pricing';

  const acquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.equal(acquire.acquired, true);

  const leaseRow = rowFor(harness.items(), LOCK_SK);
  const leaseExpiresAt = numberAttribute(leaseRow, 'lease_expires_at');
  assert.equal(
    leaseExpiresAt,
    Math.floor(harness.clock.now() / 1000) +
      Math.ceil(JOURNEY_LEASE_DURATION_MS / 1000),
    'the lease row stores expiry in whole epoch seconds derived from the ISR clock',
  );
  assert.equal(
    numberAttribute(leaseRow, 'ttl'),
    leaseExpiresAt + LEASE_TTL_BUFFER_SECONDS,
    'the lease row carries a TTL one buffer past its expiry so DynamoDB sweeps it',
  );
  assert.equal(
    stringAttribute(leaseRow, 'pk'),
    `${DEFAULT_PK_PREFIX}${cacheKey}`,
    'the partition key is the documented cache-key prefix',
  );

  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(acquire.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
    etag: '"v1"',
  });

  const metaRow = rowFor(harness.items(), META_SK);
  const generatedAtSeconds = Math.floor(harness.clock.now() / 1000);

  // The whole row, exactly: this is the schema every FaceTheory ISR deployment
  // reads back, so an accidental extra or renamed attribute is a breaking change
  // rather than a detail.
  assert.deepEqual(metaRow, {
    pk: { S: `${DEFAULT_PK_PREFIX}${cacheKey}` },
    sk: { S: META_SK },
    s3_key: { S: JOURNEY_HTML_POINTER_V1 },
    generated_at: { N: String(generatedAtSeconds) },
    revalidate_seconds: { N: String(JOURNEY_REVALIDATE_SECONDS) },
    etag: { S: '"v1"' },
    ttl: { N: String(generatedAtSeconds + 86_400) },
  });

  // The lease row is gone: a commit closes the generation atomically.
  assert.equal(harness.items().length, 1);

  // No lifecycle timestamps exist on this model. TableTheory's write-once
  // created_at/updated_at rule only applies to a model that declares those roles,
  // and the FaceTheory ISR metadata model declares pk/sk/ttl only - so there is no
  // creation instant to preserve across a regeneration, and no read to resolve one.
  for (const lifecycle of [
    'created_at',
    'updated_at',
    'createdAt',
    'updatedAt',
  ]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(metaRow, lifecycle),
      false,
      `the ISR metadata row must not carry ${lifecycle}`,
    );
  }
});

test('isr meta store journey: revalidation rewrites the one row and moves the TTL forward', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const cacheKey = '/pricing';

  const first = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(first.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
  });
  const firstGeneratedAt = numberAttribute(
    rowFor(harness.items(), META_SK),
    'generated_at',
  );

  harness.clock.advance(JOURNEY_REVALIDATE_SECONDS * 1000);

  const second = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.equal(second.acquired, true);
  assert.equal(
    second.record.htmlPointer,
    JOURNEY_HTML_POINTER_V1,
    'the revalidating Lambda still sees the previously published pointer',
  );

  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(second.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V2,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
    etag: JOURNEY_ETAG_V2,
  });

  const items = harness.items();
  assert.equal(items.length, 1, 'revalidation must not create a second record');
  const metaRow = rowFor(items, META_SK);
  const secondGeneratedAt = numberAttribute(metaRow, 'generated_at');
  assert.ok(
    secondGeneratedAt > firstGeneratedAt,
    'revalidation moves generated_at forward',
  );
  assert.equal(
    numberAttribute(metaRow, 'ttl'),
    secondGeneratedAt + 86_400,
    'the TTL window restarts with the new generation',
  );
  assert.equal(stringAttribute(metaRow, 's3_key'), JOURNEY_HTML_POINTER_V2);
  assert.equal(stringAttribute(metaRow, 'etag'), JOURNEY_ETAG_V2);
});

test('isr meta store journey: a lost lease cannot overwrite the published record', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const cacheKey = '/pricing';

  const acquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(acquire.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
  });

  // A second Lambda wins the lease while the first is still rendering.
  const winner = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-b',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.equal(winner.acquired, true);

  const before = structuredClone(harness.items());

  await assert.rejects(
    () =>
      harness.store.commitGeneration({
        cacheKey,
        leaseOwner: 'owner-a',
        leaseToken: String(acquire.leaseToken),
        htmlPointer: JOURNEY_HTML_POINTER_V2,
        generatedAt: harness.clock.now(),
        revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
        status: 200,
        contentType: 'text/html; charset=utf-8',
        nowMs: harness.clock.now(),
      }),
    (err: unknown) => err instanceof Error,
    'the loser of the lease cannot commit',
  );

  // One transaction: the metadata put rolls back with the lease delete, so the
  // winner's lease row and the published pointer both survive untouched.
  assert.deepEqual(
    harness.items(),
    before,
    'a refused commit must leave the table byte-identical',
  );
});

test('isr meta store journey: commit uses one clock, so an injected ISR clock still commits', async () => {
  // A FaceTheory app may inject `now` (deterministic replay, tests, a fixed clock).
  // The lease row is then written from that clock and must be closed by that same
  // clock: reading a wall clock at commit time would refuse every generation whose
  // logical instant sits outside the real lease window.
  const logicalStartMs = JOURNEY_START_MS - 400 * 24 * 60 * 60 * 1000;
  const harness = await createHarness({
    metaTtlSeconds: 86_400,
    startMs: logicalStartMs,
  });
  const cacheKey = '/pricing';

  const acquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.equal(acquire.acquired, true);

  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(acquire.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
  });

  const record = await harness.store.get(cacheKey);
  assert.ok(record, 'the generation is readable after commit');
  assert.equal(record.htmlPointer, JOURNEY_HTML_POINTER_V1);
  assert.equal(
    record.generatedAt,
    logicalStartMs,
    'the logical generation instant round-trips through epoch seconds',
  );
});

test('isr meta store journey: an expired metadata record reads as missing and is re-acquired', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const cacheKey = '/pricing';

  const acquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(acquire.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
  });
  assert.ok(await harness.store.get(cacheKey));

  // DynamoDB deletes a TTL-expired row itself; the store must report the key as
  // cold rather than surfacing a not-found error, and must be able to re-acquire it.
  await harness.expireMetadataRow(cacheKey);
  assert.equal(await harness.store.get(cacheKey), null);

  const reacquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-b',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 90,
  });
  assert.equal(reacquire.acquired, true);
  assert.equal(
    reacquire.record.htmlPointer,
    null,
    'a re-acquire after expiry starts from a cold record',
  );
  assert.equal(reacquire.record.revalidateSeconds, 90);
});

test('isr meta store journey: no TTL attribute is written when no metadata TTL is configured', async () => {
  const harness = await createHarness();
  const cacheKey = '/pricing';

  const acquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(acquire.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
  });

  const metaRow = rowFor(harness.items(), META_SK);
  assert.equal(
    Object.prototype.hasOwnProperty.call(metaRow, 'ttl'),
    false,
    'without a configured metadata TTL the record is permanent',
  );
});

test('isr meta store journey: the store issues one write per step and no lifecycle read', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const cacheKey = '/pricing';

  harness.resetCommands();
  const acquire = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.deepEqual(
    harness.commands,
    ['GetItemCommand', 'PutItemCommand'],
    'an acquire reads the record it is about to preserve, then conditionally puts the lease',
  );

  harness.resetCommands();
  await harness.store.commitGeneration({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(acquire.leaseToken),
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: harness.clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    nowMs: harness.clock.now(),
  });
  assert.deepEqual(
    harness.commands,
    ['TransactWriteItemsCommand'],
    'a commit is one transaction: the metadata put and the lease delete, with no separate read for a creation time this model does not declare',
  );

  harness.resetCommands();
  const record = await harness.store.get(cacheKey);
  assert.ok(record);
  assert.deepEqual(harness.commands, ['GetItemCommand']);

  harness.resetCommands();
  const second = await harness.store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'owner-a',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  await harness.store.releaseLease({
    cacheKey,
    leaseOwner: 'owner-a',
    leaseToken: String(second.leaseToken),
  });
  assert.equal(harness.commands.at(-1), 'DeleteItemCommand');
});

test('isr meta store journey: an ISR app creates, serves, revalidates, degrades and recovers on the real store', async () => {
  const harness = await createHarness({ metaTtlSeconds: 86_400 });
  const htmlStore = new InMemoryHtmlStore();
  let renderCount = 0;

  const app = createFaceApp({
    faces: [
      {
        route: '/pricing',
        mode: 'isr',
        revalidateSeconds: 60,
        render: () => ({ html: `<main>render-${++renderCount}</main>` }),
      },
    ],
    isr: {
      htmlStore,
      metaStore: harness.store,
      now: harness.clock.now,
      leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
      lockContentionPolicy: 'serve-stale',
    },
  });

  // First render: no record, so the app acquires the lease, renders, and publishes.
  const cold = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(cold.headers['x-facetheory-isr']?.[0], 'miss');
  assert.match(decodeBody(cold.body), /render-1/);
  assert.equal(renderCount, 1);

  const published = rowFor(harness.items(), META_SK);
  assert.equal(numberAttribute(published, 'revalidate_seconds'), 60);
  assert.equal(
    numberAttribute(published, 'generated_at'),
    Math.floor(harness.clock.now() / 1000),
  );
  assert.equal(
    stringAttribute(published, 's3_key').startsWith('isr/'),
    true,
    'the published pointer names the HTML object the render wrote',
  );

  // Second request inside the revalidation window is served from the cache.
  const hit = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(hit.headers['x-facetheory-isr']?.[0], 'hit');
  assert.match(decodeBody(hit.body), /render-1/);
  assert.equal(renderCount, 1, 'a fresh entry must not re-render');

  // Past revalidation one request regenerates and rewrites the record in place.
  harness.clock.advance(61_000);
  const regenerated = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(regenerated.headers['x-facetheory-isr']?.[0], 'miss');
  assert.match(decodeBody(regenerated.body), /render-2/);
  assert.equal(renderCount, 2);

  const revalidated = rowFor(harness.items(), META_SK);
  assert.ok(
    numberAttribute(revalidated, 'generated_at') >
      numberAttribute(published, 'generated_at'),
    'the regenerated record moves generated_at forward',
  );
  assert.equal(
    harness.items().length,
    1,
    'a committed generation closes its lease row',
  );

  // Another Lambda already holds the lease: this request degrades to the stale
  // entry instead of regenerating in parallel, and writes nothing.
  harness.clock.advance(61_000);
  const otherLambda = await harness.store.tryAcquireLease({
    cacheKey: cacheKeyOf(revalidated),
    leaseOwner: 'other-lambda',
    nowMs: harness.clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: 60,
  });
  assert.equal(otherLambda.acquired, true);

  const contendedRecord = rowFor(harness.items(), META_SK);
  const contended = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(contended.headers['x-facetheory-isr']?.[0], 'stale');
  assert.match(decodeBody(contended.body), /render-2/);
  assert.equal(
    renderCount,
    2,
    'a contended request must not start a second regeneration',
  );
  assert.deepEqual(
    rowFor(harness.items(), META_SK),
    contendedRecord,
    'a contended request leaves the published record untouched',
  );

  await harness.store.releaseLease({
    cacheKey: cacheKeyOf(revalidated),
    leaseOwner: 'other-lambda',
    leaseToken: String(otherLambda.leaseToken),
  });

  // Once the contention clears, the next stale request regenerates again.
  const recovered = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(recovered.headers['x-facetheory-isr']?.[0], 'miss');
  assert.match(decodeBody(recovered.body), /render-3/);
  assert.equal(renderCount, 3);

  // A metadata record that DynamoDB TTL removed reads as a cold key.
  await harness.expireAllMetadataRows();
  assert.equal(harness.items().length, 0);
  const afterExpiry = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(afterExpiry.headers['x-facetheory-isr']?.[0], 'miss');
  assert.match(decodeBody(afterExpiry.body), /render-4/);
  assert.equal(renderCount, 4);

  // ...and the recreated record serves hits again.
  const afterExpiryHit = await app.handle({ method: 'GET', path: '/pricing' });
  assert.equal(afterExpiryHit.headers['x-facetheory-isr']?.[0], 'hit');
  assert.match(decodeBody(afterExpiryHit.body), /render-4/);
  assert.equal(renderCount, 4);
});
