import assert from 'node:assert/strict';

import type { IsrMetaRecord, IsrMetaStore } from '../../src/isr.js';

/**
 * A stored ISR metadata record is only useful if every `IsrMetaStore` implementation
 * agrees on what the blocking-ISR runtime may rely on. FaceTheory ships two of them:
 * `InMemoryIsrMetaStore` (the dev/test default) and the TableTheory-backed
 * `createTableTheoryIsrMetaStore`. This module is the single journey both must pass,
 * so a change to one surface cannot silently drift from the other.
 *
 * The journey is the one an ISR Face actually walks: a first render creates the
 * record, later requests read it, a revalidation rewrites it, a second Lambda is
 * refused while a lease is live, a missing or lapsed record is re-acquired, and a
 * lease that is no longer owned cannot commit.
 *
 * Deliberately outside the shared journey, because it is not store state:
 * `status`, `contentType`, `contentSecurityPolicy` and `strictCspPolicy` are
 * recovered from the ISR HTML object's metadata on cache hits
 * (`responseFromStoredHtml` in `src/isr.ts`), so a store that persists only
 * pointers stays correct.
 */

/** Cache key the shared journey drives. */
export const JOURNEY_CACHE_KEY = '/pricing';
/** A second cache key the journey never writes, standing in for a cold route. */
export const JOURNEY_COLD_CACHE_KEY = '/pricing/never-generated';

export const JOURNEY_LEASE_DURATION_MS = 30_000;
export const JOURNEY_FALLBACK_REVALIDATE_SECONDS = 60;
export const JOURNEY_REVALIDATE_SECONDS = 300;

export const JOURNEY_HTML_POINTER_V1 = 's3://facetheory-isr/v1.html';
export const JOURNEY_HTML_POINTER_V2 = 's3://facetheory-isr/v2.html';
export const JOURNEY_ETAG_V1 = '"v1"';
export const JOURNEY_ETAG_V2 = '"v2"';

export const JOURNEY_CONTENT_TYPE = 'text/html; charset=utf-8';

/** First generation instant: a whole second, so every store can round-trip it. */
export const JOURNEY_START_MS = 1_760_000_000_000;

/** A clock the journey can move, standing in for `FaceIsrOptions.now`. */
export interface JourneyClock {
  now: () => number;
  advance: (ms: number) => void;
  set: (ms: number) => void;
}

export function createJourneyClock(startMs = JOURNEY_START_MS): JourneyClock {
  let current = startMs;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (ms: number) => {
      current = ms;
    },
  };
}

export interface IsrMetaStoreJourneyResult {
  /** Record as the store first reported it, on the cold acquire. */
  created: IsrMetaRecord;
  /** Record as `get` reported it after the first commit. */
  committed: IsrMetaRecord;
  /** Record as `get` reported it after the revalidation commit. */
  revalidated: IsrMetaRecord;
}

interface CommitOptions {
  store: IsrMetaStore;
  cacheKey: string;
  leaseOwner: string;
  leaseToken: string;
  htmlPointer: string;
  generatedAt: number;
  revalidateSeconds: number;
  nowMs: number;
  etag?: string;
}

async function commit(options: CommitOptions): Promise<void> {
  await options.store.commitGeneration({
    cacheKey: options.cacheKey,
    leaseOwner: options.leaseOwner,
    leaseToken: options.leaseToken,
    htmlPointer: options.htmlPointer,
    generatedAt: options.generatedAt,
    revalidateSeconds: options.revalidateSeconds,
    status: 200,
    contentType: JOURNEY_CONTENT_TYPE,
    nowMs: options.nowMs,
    ...(options.etag === undefined ? {} : { etag: options.etag }),
  });
}

function requireRecord(
  record: IsrMetaRecord | null,
  label: string,
): IsrMetaRecord {
  assert.ok(record, `${label}: expected a stored ISR metadata record`);
  return record;
}

/**
 * Walks the blocking-ISR metadata journey against one real store and asserts the
 * contract every store must satisfy. `label` names the surface in failure output.
 */
export async function runIsrMetaStoreJourney(
  store: IsrMetaStore,
  label: string,
  clock: JourneyClock = createJourneyClock(),
): Promise<IsrMetaStoreJourneyResult> {
  const cacheKey = JOURNEY_CACHE_KEY;

  // 1. A cold key has no record.
  assert.equal(await store.get(cacheKey), null, `${label}: cold get`);
  assert.equal(
    await store.get(JOURNEY_COLD_CACHE_KEY),
    null,
    `${label}: cold get on an unrelated key`,
  );

  // 2. The first render acquires the lease and sees the fallback revalidation TTL,
  //    with no HTML pointer yet.
  const firstAcquire = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(firstAcquire.acquired, true, `${label}: cold acquire`);
  const firstToken: string = firstAcquire.leaseToken ?? '';
  assert.notEqual(firstToken, '', `${label}: cold acquire token`);
  assert.equal(firstAcquire.record.cacheKey, cacheKey, `${label}: acquire key`);
  assert.equal(
    firstAcquire.record.htmlPointer,
    null,
    `${label}: acquire pointer before first generation`,
  );
  assert.equal(
    firstAcquire.record.revalidateSeconds,
    JOURNEY_FALLBACK_REVALIDATE_SECONDS,
    `${label}: acquire fallback revalidate`,
  );
  assert.equal(
    firstAcquire.record.leaseOwner,
    'journey-owner-a',
    `${label}: acquire owner`,
  );
  assert.ok(
    firstAcquire.record.leaseExpiresAt > clock.now(),
    `${label}: acquire lease expiry is in the future`,
  );

  // 3. A second Lambda is refused while that lease is live: this is the single-flight
  //    guard that keeps a thundering herd from regenerating one key in parallel.
  const blockedAcquire = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-b',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(
    blockedAcquire.acquired,
    false,
    `${label}: contended acquire must be refused`,
  );
  assert.equal(
    blockedAcquire.leaseToken,
    null,
    `${label}: contended acquire must not hand out a token`,
  );

  // 4. Committing the generation publishes the pointer and clears the lease.
  await commit({
    store,
    cacheKey,
    leaseOwner: 'journey-owner-a',
    leaseToken: firstToken,
    htmlPointer: JOURNEY_HTML_POINTER_V1,
    generatedAt: clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    nowMs: clock.now(),
    etag: JOURNEY_ETAG_V1,
  });

  const committed = requireRecord(await store.get(cacheKey), `${label}: read`);
  assert.equal(
    committed.htmlPointer,
    JOURNEY_HTML_POINTER_V1,
    `${label}: committed pointer`,
  );
  assert.equal(
    committed.generatedAt,
    clock.now(),
    `${label}: committed generatedAt`,
  );
  assert.equal(
    committed.revalidateSeconds,
    JOURNEY_REVALIDATE_SECONDS,
    `${label}: committed revalidateSeconds`,
  );
  assert.equal(committed.etag, JOURNEY_ETAG_V1, `${label}: committed etag`);
  assert.equal(
    committed.leaseOwner,
    null,
    `${label}: a commit closes the lease`,
  );
  assert.equal(committed.leaseToken, null, `${label}: committed lease token`);
  assert.equal(committed.leaseExpiresAt, 0, `${label}: committed lease expiry`);
  assert.equal(
    committed.contentSecurityPolicy ?? null,
    null,
    `${label}: the metadata store is not the CSP carrier`,
  );

  // 5. A commit that does not hold the lease is refused and leaves the published
  //    record untouched: a losing regeneration must never overwrite a winner.
  clock.advance(1_000);
  const staleAcquire = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(
    staleAcquire.acquired,
    true,
    `${label}: re-acquire for stale commit`,
  );
  const staleToken: string = staleAcquire.leaseToken ?? '';
  assert.notEqual(staleToken, '', `${label}: stale acquire token`);

  await assert.rejects(
    () =>
      commit({
        store,
        cacheKey,
        leaseOwner: 'journey-owner-a',
        leaseToken: 'journey-not-the-lease-token',
        htmlPointer: JOURNEY_HTML_POINTER_V2,
        generatedAt: clock.now(),
        revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
        nowMs: clock.now(),
        etag: JOURNEY_ETAG_V2,
      }),
    (err: unknown) => err instanceof Error,
    `${label}: a commit without the lease must be refused`,
  );

  const afterRefusedCommit = requireRecord(
    await store.get(cacheKey),
    `${label}: read after refused commit`,
  );
  assert.equal(
    afterRefusedCommit.htmlPointer,
    JOURNEY_HTML_POINTER_V1,
    `${label}: a refused commit leaves the published pointer alone`,
  );
  assert.equal(
    afterRefusedCommit.etag,
    JOURNEY_ETAG_V1,
    `${label}: a refused commit leaves the published etag alone`,
  );

  await store.releaseLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    leaseToken: staleToken,
  });

  // 6. Revalidation: the record is rewritten in place, not duplicated.
  clock.advance(JOURNEY_REVALIDATE_SECONDS * 1_000);
  const revalidateAcquire = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(
    revalidateAcquire.acquired,
    true,
    `${label}: revalidation acquire`,
  );
  assert.equal(
    revalidateAcquire.record.htmlPointer,
    JOURNEY_HTML_POINTER_V1,
    `${label}: revalidation acquire still reports the published pointer`,
  );
  assert.ok(revalidateAcquire.leaseToken, `${label}: revalidation token`);
  const revalidateToken: string = revalidateAcquire.leaseToken ?? '';
  assert.notEqual(revalidateToken, '', `${label}: revalidation token`);

  await commit({
    store,
    cacheKey,
    leaseOwner: 'journey-owner-a',
    leaseToken: revalidateToken,
    htmlPointer: JOURNEY_HTML_POINTER_V2,
    generatedAt: clock.now(),
    revalidateSeconds: JOURNEY_REVALIDATE_SECONDS,
    nowMs: clock.now(),
    etag: JOURNEY_ETAG_V2,
  });

  const revalidated = requireRecord(
    await store.get(cacheKey),
    `${label}: read after revalidation`,
  );
  assert.equal(
    revalidated.htmlPointer,
    JOURNEY_HTML_POINTER_V2,
    `${label}: revalidated pointer`,
  );
  assert.equal(
    revalidated.generatedAt,
    clock.now(),
    `${label}: revalidation moves generatedAt forward`,
  );
  assert.equal(revalidated.etag, JOURNEY_ETAG_V2, `${label}: revalidated etag`);
  assert.equal(
    revalidated.cacheKey,
    committed.cacheKey,
    `${label}: revalidation keeps the record identity`,
  );

  // 7. A lease that lapses stops protecting the key: the next Lambda takes over, and
  //    once that window lapses too the key is free again.
  clock.advance(1_000);
  const takeoverAcquire = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-b',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(takeoverAcquire.acquired, true, `${label}: takeover acquire`);
  assert.ok(takeoverAcquire.leaseToken, `${label}: takeover token`);
  assert.ok(
    takeoverAcquire.record.leaseExpiresAt > clock.now(),
    `${label}: takeover extends the lease window`,
  );

  const stillHeld = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(
    stillHeld.acquired,
    false,
    `${label}: the takeover now holds the key`,
  );

  clock.advance(JOURNEY_LEASE_DURATION_MS);
  const afterLapse = await store.tryAcquireLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    nowMs: clock.now(),
    leaseDurationMs: JOURNEY_LEASE_DURATION_MS,
    fallbackRevalidateSeconds: JOURNEY_FALLBACK_REVALIDATE_SECONDS,
  });
  assert.equal(
    afterLapse.acquired,
    true,
    `${label}: an expired lease frees the key`,
  );
  const afterLapseToken: string = afterLapse.leaseToken ?? '';
  assert.notEqual(afterLapseToken, '', `${label}: after-lapse token`);

  // 8. Releasing is best effort and leaves the published record readable.
  await store.releaseLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    leaseToken: afterLapseToken,
  });
  const afterRelease = requireRecord(
    await store.get(cacheKey),
    `${label}: read after release`,
  );
  assert.equal(
    afterRelease.htmlPointer,
    JOURNEY_HTML_POINTER_V2,
    `${label}: release keeps the published pointer`,
  );
  assert.equal(
    afterRelease.leaseToken,
    null,
    `${label}: release clears the lease token`,
  );

  // 9. Releasing again, or without the token, is a no-op rather than a failure: the
  //    runtime releases in a `finally` after a commit has already closed the lease.
  await store.releaseLease({
    cacheKey,
    leaseOwner: 'journey-owner-a',
    leaseToken: afterLapseToken,
  });

  return {
    created: firstAcquire.record,
    committed,
    revalidated,
  };
}
