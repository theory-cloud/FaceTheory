import { createHash, randomUUID } from 'node:crypto';

import { utf8 } from './bytes.js';
import { safeJson } from './html.js';
import {
  reportFaceError,
  type FaceMetricRecord,
  type FaceObservabilityHooks,
} from './ops.js';
import {
  requiresStrictCspDocumentValidation,
  validateStrictCspDocument,
} from './security.js';
import type {
  CookieMap,
  FaceCspPolicy,
  FaceContext,
  FaceModule,
  FaceResponse,
  FaceHeaders,
  Query,
} from './types.js';
import {
  canonicalizeHeaders,
  normalizePath,
  trimLeadingSlashes,
  trimOuterSlashes,
} from './types.js';

const HTML_CONTENT_TYPE = 'text/html; charset=utf-8';
const DEFAULT_REVALIDATE_SECONDS = 60;
const DEFAULT_LEASE_DURATION_MS = 5_000;
const DEFAULT_REGEN_WAIT_TIMEOUT_MS = 7_000;
const DEFAULT_REGEN_POLL_INTERVAL_MS = 25;
const DEFAULT_AUTH_VARY_HEADERS = [
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-amz-security-token',
] as const;
const DEFAULT_TENANT_BOUNDARY_HEADERS = [
  'x-tenant-id',
  'x-facetheory-tenant',
] as const;
const ISR_HYDRATION_QUERY_PARAM = '__facetheory_isr_hydration';
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const HYDRATION_SIDECAR_CACHE_CONTROL = 'no-store';
const ISR_PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-store';
const ISR_HTML_METADATA_CONTENT_SECURITY_POLICY =
  'facetheory-content-security-policy';
const ISR_HTML_METADATA_STATUS = 'facetheory-status';
const ISR_HTML_METADATA_CONTENT_TYPE = 'facetheory-content-type';
const ISR_STATE_STALE_METADATA_ERROR = 'stale-metadata-error';
const DEFAULT_LAST_KNOWN_ISR_RECORD_LIMIT = 128;
const DEFAULT_MAX_QUERY_VARIANTS_PER_ROUTE = 1024;

/**
 * Policy for metadata/storage failures: either serve the last known stale entry when
 * safe or surface the error through FaceTheory's deterministic 500 path.
 */
export type IsrFailurePolicy = 'serve-stale' | 'error';
/**
 * Policy for concurrent ISR regeneration when another Lambda owns the lease: wait for
 * the fresh entry or serve stale immediately when allowed.
 */
export type IsrLockContentionPolicy = 'wait' | 'serve-stale';
/**
 * Cache-state label emitted in ISR cache headers and observability for miss, hit,
 * stale, wait-hit, uncached bypass, and degraded metadata-error paths.
 */
export type IsrCacheState =
  | 'miss'
  | 'hit'
  | 'stale'
  | 'wait-hit'
  | 'bypass'
  | typeof ISR_STATE_STALE_METADATA_ERROR;

/**
 * Payload written to the ISR HTML object store, including body bytes and metadata
 * needed to rebuild cached responses deterministically.
 */
export interface HtmlStoreWriteInput {
  key: string;
  body: Uint8Array;
  contentType?: string;
  cacheControl?: string | null;
  metadata?: Record<string, string>;
}

/**
 * Result returned by the ISR HTML object store after a successful write.
 */
export interface HtmlStoreWriteResult {
  etag?: string | null;
}

/**
 * Cached HTML object returned by an ISR HTML store read.
 */
export interface HtmlStoreReadResult {
  body: Uint8Array;
  etag?: string | null;
  metadata?: Record<string, string>;
}

/**
 * Storage abstraction for ISR-rendered HTML bodies; production deployments should use
 * AWS-shaped storage while metadata/leases stay in TableTheory.
 */
export interface HtmlStore {
  read: (key: string) => Promise<HtmlStoreReadResult | null>;
  write: (input: HtmlStoreWriteInput) => Promise<HtmlStoreWriteResult>;
  /**
   * Optional. Removes one object this runtime wrote. The runtime calls it to
   * retire the generation a successful regeneration superseded: the previous
   * HTML object and its hydration sidecar, and nothing else. A store that does
   * not implement it keeps the old objects until the deployment's object
   * lifecycle policy expires them; a throw is contained and never fails the
   * regeneration that already committed.
   */
  delete?: (key: string) => Promise<void>;
}

/**
 * Metadata record for one ISR cache key, including freshness timestamps, response
 * metadata, and the active regeneration lease fields.
 */
export interface IsrMetaRecord {
  cacheKey: string;
  htmlPointer: string | null;
  generatedAt: number;
  revalidateSeconds: number;
  status: number;
  contentType: string;
  contentSecurityPolicy?: string | null;
  strictCspPolicy?: IsrCachedStrictCspPolicy | null;
  etag: string | null;
  leaseOwner: string | null;
  leaseToken: string | null;
  leaseExpiresAt: number;
}

/**
 * Request to acquire or renew an ISR regeneration lease for a cache key.
 */
export interface TryAcquireIsrLeaseInput {
  cacheKey: string;
  leaseOwner: string;
  nowMs: number;
  leaseDurationMs: number;
  fallbackRevalidateSeconds: number;
}

/**
 * Lease acquisition result with the current metadata record and an owned token only
 * when acquisition succeeded.
 */
export interface TryAcquireIsrLeaseResult {
  acquired: boolean;
  record: IsrMetaRecord;
  leaseToken: string | null;
}

/**
 * Commit payload for a completed ISR regeneration, guarded by the lease owner/token
 * that produced the HTML pointer.
 */
export interface CommitIsrGenerationInput {
  cacheKey: string;
  leaseOwner: string;
  leaseToken: string;
  htmlPointer: string;
  generatedAt: number;
  revalidateSeconds: number;
  status: number;
  contentType: string;
  contentSecurityPolicy?: string | null;
  strictCspPolicy?: IsrCachedStrictCspPolicy | null;
  etag?: string | null;
  /**
   * Reading of the ISR clock (`FaceIsrOptions.now`) at commit time. This is the same
   * clock the lease was acquired with (`TryAcquireIsrLeaseInput.nowMs`), so a store
   * that refuses a commit whose lease window has already closed must compare against
   * this value rather than re-reading a clock of its own: one lease is acquired and
   * committed on one clock. Stores that do not evaluate lease expiry at commit time
   * may ignore it.
   */
  nowMs?: number;
}

/**
 * Payload used to release a held ISR lease after regeneration fails or is abandoned.
 */
export interface ReleaseIsrLeaseInput {
  cacheKey: string;
  leaseOwner: string;
  leaseToken: string;
}

/**
 * Metadata and lease store contract for blocking ISR; TableTheory-backed stores own
 * production persistence and optimistic lease semantics.
 */
export interface IsrMetaStore {
  get: (cacheKey: string) => Promise<IsrMetaRecord | null>;
  invalidate: (cacheKey: string) => Promise<void>;
  tryAcquireLease: (
    input: TryAcquireIsrLeaseInput,
  ) => Promise<TryAcquireIsrLeaseResult>;
  commitGeneration: (input: CommitIsrGenerationInput) => Promise<void>;
  releaseLease: (input: ReleaseIsrLeaseInput) => Promise<void>;
}

/**
 * Inputs used to derive an ISR cache key from route, params, query, tenant, and
 * allowlisted request variants without exposing raw secrets.
 */
export interface IsrCacheKeyInput {
  tenant: string;
  routePattern: string;
  params: Record<string, string>;
  query: Query;
  headers?: FaceHeaders;
  cookies?: CookieMap;
  varyCookies?: readonly string[];
}

/**
 * Options for building the Cache-Control header emitted with ISR cached responses.
 */
export interface IsrCacheControlOptions {
  browserMaxAgeSeconds?: number;
  sharedMaxAgeSeconds?: number;
  staleIfErrorSeconds?: number;
}

/**
 * Inputs supplied to an ISR cache-control callback for state-aware response caching
 * headers.
 */
export interface IsrCacheHeaderInput {
  revalidateSeconds: number;
  state: IsrCacheState;
  isFresh: boolean;
}

/**
 * Internal runtime request to handle one ISR Face, including the route context and
 * callback that performs a fresh server render under lease.
 */
export interface HandleIsrFaceInput {
  face: FaceModule;
  ctx: FaceContext;
  routePattern: string;
  renderFresh: (options?: IsrRenderFreshOptions) => Promise<FaceResponse>;
}

/**
 * External hydration data pointer generated during strict ISR regeneration so cached
 * HTML can reference a matching same-origin JSON sidecar.
 */
export interface IsrHydrationSidecar {
  data: unknown;
  dataUrl: string;
}

/**
 * Options passed into a fresh ISR render to coordinate strict external hydration
 * sidecar URLs and capture sidecar data.
 */
export interface IsrRenderFreshOptions {
  strictExternalHydrationDataUrl?: string;
  onHydrationSidecar?: (sidecar: IsrHydrationSidecar) => void;
}

/**
 * Blocking ISR runtime that serves fresh hits, coordinates regeneration leases, and
 * returns deterministic Face responses for one ISR Face request.
 */
export interface IsrRuntime {
  handleFace: (input: HandleIsrFaceInput) => Promise<FaceResponse>;
}

/**
 * Public ISR configuration for stores, timers, failure policies, tenant partitioning,
 * cache keys, cookie variance, cache headers, and observability.
 */
export interface FaceIsrOptions {
  htmlStore?: HtmlStore;
  metaStore?: IsrMetaStore;
  now?: () => number;
  createLeaseOwner?: () => string;
  leaseDurationMs?: number;
  regenerationWaitTimeoutMs?: number;
  regenerationPollIntervalMs?: number;
  failurePolicy?: IsrFailurePolicy;
  lockContentionPolicy?: IsrLockContentionPolicy;
  tenantKey?: (ctx: FaceContext) => string | null | undefined;
  cacheKey?: (input: IsrCacheKeyInput) => string;
  /**
   * Non-empty cookie-name allowlist for the default ISR cache key. Omit this
   * option to keep the fail-safe all-cookies request variant.
   */
  varyCookies?: string[];
  /**
   * Maximum distinct query-bearing cache keys tracked and therefore persisted per
   * route pattern per runtime instance. Once the cap is reached, a new query
   * variant renders fresh without touching the shared cache, so a caller cannot
   * force unbounded metadata records, leases, and object-store writes. `0`
   * disables the cap; the default is 1024.
   */
  maxQueryVariantsPerRoute?: number;
  tenantBoundaryHeaders?: string[];
  htmlPointerPrefix?: string;
  cacheControl?: (input: IsrCacheHeaderInput) => string;
  observability?: FaceObservabilityHooks | null;
}

interface CreateIsrRuntimeOptions {
  htmlStore: HtmlStore;
  metaStore: IsrMetaStore;
  now: () => number;
  createLeaseOwner: () => string;
  leaseDurationMs: number;
  regenerationWaitTimeoutMs: number;
  regenerationPollIntervalMs: number;
  failurePolicy: IsrFailurePolicy;
  lockContentionPolicy: IsrLockContentionPolicy;
  tenantKey: (ctx: FaceContext) => string | null | undefined;
  hasExplicitTenantKey: boolean;
  cacheKey: (input: IsrCacheKeyInput) => string;
  hasExplicitCacheKey: boolean;
  varyCookies: readonly string[] | null;
  tenantBoundaryHeaders: readonly string[];
  maxQueryVariantsPerRoute: number;
  htmlPointerPrefix: string;
  cacheControl: (input: IsrCacheHeaderInput) => string;
  observability: FaceObservabilityHooks | null;
}

interface PreparedFreshResponse {
  body: Uint8Array;
  status: number;
  contentType: string;
  contentSecurityPolicy: string | null;
  strictCspPolicy: IsrCachedStrictCspPolicy | null;
  etag: string | null;
}

/**
 * Subset of strict CSP policy persisted with cached ISR HTML so no-inline validation
 * can be enforced before re-serving stored bytes.
 */
export interface IsrCachedStrictCspPolicy {
  inlineScripts?: false | undefined;
  inlineStyles?: false | undefined;
}

class IsrLeaseConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IsrLeaseConflictError';
  }
}

/**
 * Process-local HTML store for tests and examples; it is not a durable production ISR
 * cache.
 */
export class InMemoryHtmlStore implements HtmlStore {
  private readonly objects = new Map<
    string,
    {
      body: Uint8Array;
      etag: string | null;
      metadata: Record<string, string> | null;
    }
  >();

  async read(key: string): Promise<HtmlStoreReadResult | null> {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return {
      body: Uint8Array.from(entry.body),
      ...(entry.etag !== null ? { etag: entry.etag } : {}),
      ...(entry.metadata !== null ? { metadata: { ...entry.metadata } } : {}),
    };
  }

  async write(input: HtmlStoreWriteInput): Promise<HtmlStoreWriteResult> {
    const etag = `W/"${createHash('sha1').update(input.body).digest('hex')}"`;
    this.objects.set(input.key, {
      body: Uint8Array.from(input.body),
      etag,
      metadata: input.metadata ? { ...input.metadata } : null,
    });
    return { etag };
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

/**
 * Process-local ISR metadata and lease store for tests and examples; production ISR
 * metadata should be routed through TableTheory.
 */
export class InMemoryIsrMetaStore implements IsrMetaStore {
  private readonly records = new Map<string, IsrMetaRecord>();

  async get(cacheKey: string): Promise<IsrMetaRecord | null> {
    const record = this.records.get(cacheKey);
    return record ? cloneIsrMetaRecord(record) : null;
  }

  async invalidate(cacheKey: string): Promise<void> {
    this.records.delete(cacheKey);
  }

  async tryAcquireLease(
    input: TryAcquireIsrLeaseInput,
  ): Promise<TryAcquireIsrLeaseResult> {
    const current =
      this.records.get(input.cacheKey) ??
      createDefaultMetaRecord(input.cacheKey);
    const hasActiveLease =
      current.leaseToken !== null &&
      current.leaseOwner !== null &&
      current.leaseExpiresAt > input.nowMs &&
      current.leaseOwner !== input.leaseOwner;

    if (hasActiveLease) {
      return {
        acquired: false,
        record: cloneIsrMetaRecord(current),
        leaseToken: null,
      };
    }

    const leaseToken = randomUUID();
    const next: IsrMetaRecord = {
      ...current,
      revalidateSeconds:
        current.revalidateSeconds > 0
          ? current.revalidateSeconds
          : normalizeRevalidateSeconds(input.fallbackRevalidateSeconds),
      leaseOwner: input.leaseOwner,
      leaseToken,
      leaseExpiresAt: input.nowMs + input.leaseDurationMs,
    };
    this.records.set(input.cacheKey, next);

    return {
      acquired: true,
      record: cloneIsrMetaRecord(next),
      leaseToken,
    };
  }

  async commitGeneration(input: CommitIsrGenerationInput): Promise<void> {
    const current = this.records.get(input.cacheKey);
    if (
      !current ||
      current.leaseOwner !== input.leaseOwner ||
      current.leaseToken !== input.leaseToken
    ) {
      throw new IsrLeaseConflictError(
        `ISR lease lost for cache key "${input.cacheKey}"`,
      );
    }

    const next: IsrMetaRecord = {
      ...current,
      htmlPointer: input.htmlPointer,
      generatedAt: input.generatedAt,
      revalidateSeconds: normalizeRevalidateSeconds(input.revalidateSeconds),
      status: normalizeStatus(input.status),
      contentType: normalizeContentType(input.contentType),
      contentSecurityPolicy: input.contentSecurityPolicy ?? null,
      strictCspPolicy: input.strictCspPolicy ?? null,
      etag: input.etag ?? null,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: 0,
    };

    this.records.set(input.cacheKey, next);
  }

  async releaseLease(input: ReleaseIsrLeaseInput): Promise<void> {
    const current = this.records.get(input.cacheKey);
    if (!current) return;
    if (
      current.leaseOwner !== input.leaseOwner ||
      current.leaseToken !== input.leaseToken
    )
      return;

    this.records.set(input.cacheKey, {
      ...current,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: 0,
    });
  }

  debugSnapshot(): IsrMetaRecord[] {
    return Array.from(this.records.values())
      .map((record) => cloneIsrMetaRecord(record))
      .sort((left, right) => left.cacheKey.localeCompare(right.cacheKey));
  }
}

/**
 * Minimal AWS S3-shaped client contract used by `S3HtmlStore` without coupling core
 * ISR to a concrete AWS SDK version.
 */
export interface S3HtmlStoreClient {
  getObject: (input: { bucket: string; key: string }) => Promise<{
    body: Uint8Array | string | AsyncIterable<Uint8Array> | null;
    etag?: string | null;
    metadata?: Record<string, string>;
  } | null>;
  putObject: (input: {
    bucket: string;
    key: string;
    body: Uint8Array;
    contentType: string;
    cacheControl?: string;
    metadata?: Record<string, string>;
  }) => Promise<{ etag?: string | null }>;
  /**
   * Optional. Deletes one object. A client that omits it makes `S3HtmlStore`
   * refuse a delete, which the runtime contains and reports; it never fails a
   * regeneration.
   */
  deleteObject?: (input: { bucket: string; key: string }) => Promise<void>;
}

/**
 * Configuration for storing ISR HTML objects in a specific S3 bucket and optional key
 * prefix.
 */
export interface S3HtmlStoreOptions {
  client: S3HtmlStoreClient;
  bucket: string;
  keyPrefix?: string;
}

/**
 * HTML object store backed by an S3-shaped client; it stores rendered bytes only and
 * does not replace TableTheory metadata or leases.
 */
export class S3HtmlStore implements HtmlStore {
  private readonly client: S3HtmlStoreClient;
  private readonly bucket: string;
  private readonly keyPrefix: string;

  constructor(options: S3HtmlStoreOptions) {
    this.client = options.client;
    this.bucket = options.bucket;
    this.keyPrefix = normalizeObjectPrefix(options.keyPrefix ?? '');
  }

  async read(key: string): Promise<HtmlStoreReadResult | null> {
    const output = await this.client.getObject({
      bucket: this.bucket,
      key: this.objectKey(key),
    });
    if (!output) return null;
    if (output.body === null) return null;

    const body = await toUint8Array(output.body);
    return {
      body,
      ...(output.etag !== undefined ? { etag: output.etag ?? null } : {}),
      ...(output.metadata ? { metadata: { ...output.metadata } } : {}),
    };
  }

  async write(input: HtmlStoreWriteInput): Promise<HtmlStoreWriteResult> {
    const output = await this.client.putObject({
      bucket: this.bucket,
      key: this.objectKey(input.key),
      body: Uint8Array.from(input.body),
      contentType: normalizeContentType(input.contentType),
      ...(input.cacheControl ? { cacheControl: input.cacheControl } : {}),
      ...(input.metadata ? { metadata: { ...input.metadata } } : {}),
    });

    return {
      ...(output.etag !== undefined ? { etag: output.etag ?? null } : {}),
    };
  }

  async delete(key: string): Promise<void> {
    if (!this.client.deleteObject) {
      throw new Error(
        'FaceTheory S3HtmlStore cannot delete an ISR object: the S3 client does not implement deleteObject',
      );
    }
    await this.client.deleteObject({
      bucket: this.bucket,
      key: this.objectKey(key),
    });
  }

  private objectKey(key: string): string {
    return this.keyPrefix.length > 0
      ? `${this.keyPrefix}${stripLeadingSlash(key)}`
      : stripLeadingSlash(key);
  }
}

/**
 * Creates the blocking ISR runtime that derives cache keys, serves fresh/stale
 * entries, acquires regeneration leases, writes HTML, and fails closed according to
 * policy.
 */
export function createIsrRuntime(options: FaceIsrOptions): IsrRuntime {
  const runtimeOptions = normalizeRuntimeOptions(options);
  const lastKnownRecords = new Map<string, IsrMetaRecord>();
  const requestVariantKeysByRoute = new Map<string, Set<string>>();
  const rememberRecord = (record: IsrMetaRecord | null): void => {
    rememberLastKnownRecord(lastKnownRecords, record);
  };
  const lastKnownRecord = (cacheKey: string): IsrMetaRecord | null => {
    return readLastKnownRecord(lastKnownRecords, cacheKey);
  };

  return {
    handleFace: async (input) => {
      const revalidateSeconds = normalizeRevalidateSeconds(
        input.face.revalidateSeconds,
      );
      const tenantPartition = resolveTenantPartition(runtimeOptions, input.ctx);

      const hydrationSidecarPointer = hydrationSidecarPointerFromRequest(
        input.ctx.request.query,
        runtimeOptions.htmlPointerPrefix,
      );

      const tenant =
        tenantPartition.mode === 'partitioned'
          ? tenantPartition.tenant
          : resolveTenant(runtimeOptions, input.ctx);
      if (tenant === null) {
        if (hydrationSidecarPointer.present) {
          return hydrationSidecarNotFoundResponse();
        }
        throw new Error(
          'ISR explicit tenantKey resolved to an empty tenant; refusing to fall back to the shared default tenant',
        );
      }
      const requestMethod = normalizeIsrRequestMethod(
        input.ctx.request.method,
      );
      if (!isShareableIsrRequest(requestMethod, input.ctx.request.body)) {
        emitIsrBypassMetric(runtimeOptions, input, requestMethod);
        return uncachedIsrResponse(await input.renderFresh());
      }

      const query = hydrationSidecarPointer.present
        ? queryWithoutHydrationSidecar(input.ctx.request.query)
        : input.ctx.request.query;
      const cacheKeyInput: IsrCacheKeyInput = {
        tenant,
        routePattern: normalizePath(input.routePattern),
        params: input.ctx.params,
        query,
        headers: input.ctx.request.headers,
        cookies: input.ctx.request.cookies,
      };
      if (runtimeOptions.varyCookies !== null) {
        cacheKeyInput.varyCookies = runtimeOptions.varyCookies;
      }
      const logicalCacheKey = runtimeOptions.cacheKey(cacheKeyInput);
      const cacheKey =
        tenantPartition.mode === 'partitioned'
          ? composeTenantPartitionedCacheKey(
              tenantPartition.tenant,
              logicalCacheKey,
            )
          : logicalCacheKey;

      if (hydrationSidecarPointer.present) {
        if (
          !hydrationSidecarPointer.pointer ||
          !hydrationSidecarPointerMatchesCacheKey(
            hydrationSidecarPointer.pointer,
            cacheKey,
            runtimeOptions.htmlPointerPrefix,
          )
        ) {
          return hydrationSidecarNotFoundResponse();
        }
        if (
          !(await isCurrentHydrationSidecarPointer(
            runtimeOptions,
            cacheKey,
            hydrationSidecarPointer.pointer,
          ))
        ) {
          return hydrationSidecarNotFoundResponse();
        }
        return cachedHydrationSidecarResponse(
          runtimeOptions,
          hydrationSidecarPointer.pointer,
        );
      }

      const guarded = isGuardedIsrRequest(
        runtimeOptions,
        input.ctx.request.headers,
        input.ctx.request.cookies,
      );

      if (
        !allowRequestVariantCaching(
          runtimeOptions,
          requestVariantKeysByRoute,
          input.routePattern,
          tenant,
          input.ctx.params,
          query,
        )
      ) {
        emitIsrQueryVariantCapMetric(runtimeOptions, input);
        const shared = await sharedVariantOnBudgetRefusal(
          runtimeOptions,
          cacheKey,
          guarded,
        );
        if (shared) return shared;
        return uncachedIsrResponse(await input.renderFresh());
      }

      const currentNow = runtimeOptions.now();
      let existing: IsrMetaRecord | null;
      try {
        existing = await runtimeOptions.metaStore.get(cacheKey);
        rememberRecord(existing);
      } catch (err) {
        const stale = await staleResponseForMetadataFailure(
          runtimeOptions,
          input,
          lastKnownRecord(cacheKey),
          err,
          guarded,
        );
        if (stale) return stale;
        throw err;
      }

      if (existing && isFresh(existing, currentNow)) {
        const cachedFresh = await cachedResponseFromRecord(
          runtimeOptions,
          existing,
          'hit',
          currentNow,
          false,
          guarded,
        );
        if (cachedFresh) {
          rememberRecord(existing);
          return cachedFresh;
        }
      }

      const leaseOwner = runtimeOptions.createLeaseOwner();
      let acquire: TryAcquireIsrLeaseResult;
      try {
        acquire = await runtimeOptions.metaStore.tryAcquireLease({
          cacheKey,
          leaseOwner,
          nowMs: currentNow,
          leaseDurationMs: runtimeOptions.leaseDurationMs,
          fallbackRevalidateSeconds: revalidateSeconds,
        });
        rememberRecord(acquire.record);
      } catch (err) {
        const stale = await staleResponseForMetadataFailure(
          runtimeOptions,
          input,
          existing ?? lastKnownRecord(cacheKey),
          err,
          guarded,
        );
        if (stale) return stale;
        throw err;
      }

      if (!acquire.acquired) {
        emitIsrLeaseContentionMetric(runtimeOptions, input);
      }

      if (acquire.acquired && acquire.leaseToken) {
        return regenerateAndCommit(
          runtimeOptions,
          input,
          cacheKey,
          leaseOwner,
          acquire.leaseToken,
          revalidateSeconds,
          existing ?? acquire.record,
          rememberRecord,
          guarded,
        );
      }

      const staleRecord = existing ?? acquire.record;
      if (runtimeOptions.lockContentionPolicy === 'wait') {
        const deadline =
          runtimeOptions.now() + runtimeOptions.regenerationWaitTimeoutMs;
        let waited: IsrMetaRecord | null;
        try {
          waited = await waitForRegeneratedRecord(
            runtimeOptions,
            cacheKey,
            staleRecord.generatedAt,
            deadline,
          );
          rememberRecord(waited);
        } catch (err) {
          const stale = await staleResponseForMetadataFailure(
            runtimeOptions,
            input,
            staleRecord,
            err,
            guarded,
          );
          if (stale) return stale;
          throw err;
        }
        if (waited) {
          const cached = await cachedResponseFromRecord(
            runtimeOptions,
            waited,
            'wait-hit',
            runtimeOptions.now(),
            true,
            guarded,
          );
          if (cached) return cached;
        }
      }

      let retryAcquire: TryAcquireIsrLeaseResult;
      try {
        retryAcquire = await runtimeOptions.metaStore.tryAcquireLease({
          cacheKey,
          leaseOwner,
          nowMs: runtimeOptions.now(),
          leaseDurationMs: runtimeOptions.leaseDurationMs,
          fallbackRevalidateSeconds: revalidateSeconds,
        });
        rememberRecord(retryAcquire.record);
      } catch (err) {
        const stale = await staleResponseForMetadataFailure(
          runtimeOptions,
          input,
          staleRecord,
          err,
          guarded,
        );
        if (stale) return stale;
        throw err;
      }
      if (retryAcquire.acquired && retryAcquire.leaseToken) {
        return regenerateAndCommit(
          runtimeOptions,
          input,
          cacheKey,
          leaseOwner,
          retryAcquire.leaseToken,
          revalidateSeconds,
          staleRecord,
          rememberRecord,
          guarded,
        );
      }

      if (
        runtimeOptions.lockContentionPolicy === 'serve-stale' ||
        runtimeOptions.failurePolicy === 'serve-stale'
      ) {
        const stale = await cachedResponseFromRecord(
          runtimeOptions,
          staleRecord,
          'stale',
          runtimeOptions.now(),
          true,
          guarded,
        );
        if (stale) return stale;
      }

      throw new Error(`ISR regeneration lock is busy for key "${cacheKey}"`);
    },
  };
}

/**
 * Builds the default ISR cache key from tenant, normalized route, sorted params/query,
 * and digests of auth headers/cookies so raw secrets never appear in the key.
 */
export function defaultIsrCacheKey(input: IsrCacheKeyInput): string {
  const routePattern = normalizePath(input.routePattern);
  const paramParts = Object.keys(input.params)
    .sort((left, right) => left.localeCompare(right))
    .map(
      (key) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(input.params[key]))}`,
    );
  const queryParts = Object.keys(input.query)
    .sort((left, right) => left.localeCompare(right))
    .flatMap((key) =>
      (input.query[key] ?? []).map(
        (value) =>
          `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
      ),
    );

  const keyParts = [...paramParts, ...queryParts];
  const requestVariantParts = requestVariantKeyParts(input);
  const requestVariant =
    requestVariantParts.length > 0 ? `#${requestVariantParts.join('&')}` : '';
  return `${input.tenant}::${routePattern}?${keyParts.join('&')}${requestVariant}`;
}

function requestVariantKeyParts(input: IsrCacheKeyInput): string[] {
  const parts: string[] = [];
  const authHeadersDigest = digestSelectedHeaders(
    input.headers,
    DEFAULT_AUTH_VARY_HEADERS,
  );
  if (authHeadersDigest) parts.push(`auth=${authHeadersDigest}`);

  const cookiesDigest = digestCookies(input.cookies, input.varyCookies);
  if (cookiesDigest) parts.push(`cookies=${cookiesDigest}`);
  return parts;
}

function digestSelectedHeaders(
  headers: FaceHeaders | undefined,
  headerNames: readonly string[],
): string | null {
  const canonical = canonicalizeHeaders(headers);
  const lines: string[] = [];

  for (const name of [...headerNames].sort((left, right) =>
    left.localeCompare(right),
  )) {
    const values = canonical[name] ?? [];
    if (values.length === 0) continue;
    lines.push(
      `${name}=${values.map((value) => String(value)).join('\u0000')}`,
    );
  }

  return digestVariantLines(lines);
}

function digestCookies(
  cookies: CookieMap | undefined,
  varyCookies?: readonly string[],
): string | null {
  if (!cookies) return null;
  const cookieNames =
    varyCookies === undefined ? Object.keys(cookies) : [...varyCookies];
  const lines = [...new Set(cookieNames)]
    .filter((name) => Object.hasOwn(cookies, name))
    .sort((left, right) => left.localeCompare(right))
    .map((name) => `${name}=${String(cookies[name])}`);
  return digestVariantLines(lines);
}

function digestVariantLines(lines: string[]): string | null {
  if (lines.length === 0) return null;
  return createHash('sha256')
    .update(lines.join('\n'))
    .digest('hex')
    .slice(0, 24);
}

/**
 * Returns a tenant resolver backed by a request header. Only use this when an
 * upstream trusted boundary (for example AppTheory middleware or CloudFront)
 * strips client-supplied copies and writes the header after authentication.
 * The default ISR tenant resolver intentionally ignores request headers.
 */
export function tenantKeyFromTrustedHeader(
  headerName = 'x-tenant-id',
): (ctx: FaceContext) => string | null {
  const normalized = String(headerName).trim().toLowerCase();
  return (ctx) =>
    normalized ? firstHeaderValue(ctx.request.headers, normalized) : null;
}

/**
 * Builds the default stale-if-error Cache-Control value for blocking ISR responses.
 */
export function blockingIsrCacheControl(
  revalidateSeconds: number,
  options: IsrCacheControlOptions = {},
): string {
  const safeRevalidate = normalizeRevalidateSeconds(revalidateSeconds);
  const browserMaxAge = normalizeNonNegativeInt(
    options.browserMaxAgeSeconds,
    0,
  );
  const sharedMaxAge = normalizeNonNegativeInt(options.sharedMaxAgeSeconds, 0);
  const staleIfError = normalizeNonNegativeInt(
    options.staleIfErrorSeconds,
    safeRevalidate,
  );
  return `public, max-age=${browserMaxAge}, s-maxage=${sharedMaxAge}, stale-if-error=${staleIfError}, must-revalidate`;
}

/**
 * Returns whether an ISR metadata record still points to HTML whose generated time is
 * within its revalidation TTL.
 */
export function isFresh(record: IsrMetaRecord, nowMs: number): boolean {
  if (!record.htmlPointer) return false;
  return nowMs < record.generatedAt + record.revalidateSeconds * 1_000;
}

async function regenerateAndCommit(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
  cacheKey: string,
  leaseOwner: string,
  leaseToken: string,
  revalidateSeconds: number,
  staleRecord: IsrMetaRecord,
  rememberRecord: (record: IsrMetaRecord | null) => void,
  guarded: boolean,
): Promise<FaceResponse> {
  const regenerationMetricStartedAt = metricNow();
  let regenerationOutcome = 'error';
  const generatedAt = runtimeOptions.now();
  const htmlPointer = buildHtmlPointer(
    cacheKey,
    generatedAt,
    runtimeOptions.htmlPointerPrefix,
  );
  const hydrationSidecarPointer =
    buildHydrationSidecarPointerFromHtmlPointer(htmlPointer);
  const hydrationDataUrl = buildHydrationSidecarDataUrl(
    input.ctx.request.path,
    input.ctx.request.query,
    hydrationSidecarPointer,
  );
  const hydrationSidecarRef: { current: IsrHydrationSidecar | null } = {
    current: null,
  };

  try {
    const prepared = await prepareFreshResponse(
      await input.renderFresh({
        strictExternalHydrationDataUrl: hydrationDataUrl,
        onHydrationSidecar: (sidecar) => {
          hydrationSidecarRef.current = sidecar;
        },
      }),
    );
    if (prepared.status >= 500) {
      throw new Error(`ISR regeneration produced status ${prepared.status}`);
    }

    const hydrationSidecar = hydrationSidecarRef.current;
    if (hydrationSidecar !== null) {
      await runtimeOptions.htmlStore.write({
        key: hydrationSidecarPointer,
        body: utf8(`${safeJson(hydrationSidecar.data)}\n`),
        contentType: JSON_CONTENT_TYPE,
        cacheControl: HYDRATION_SIDECAR_CACHE_CONTROL,
      });
    }

    const htmlMetadata = htmlStoreMetadataFromPreparedFreshResponse(prepared);
    const write = await runtimeOptions.htmlStore.write({
      key: htmlPointer,
      body: prepared.body,
      contentType: prepared.contentType,
      cacheControl: guarded
        ? ISR_PRIVATE_NO_STORE_CACHE_CONTROL
        : blockingIsrCacheControl(revalidateSeconds),
      ...(htmlMetadata ? { metadata: htmlMetadata } : {}),
    });
    const etag = prepared.etag ?? write.etag ?? null;

    await runtimeOptions.metaStore.commitGeneration({
      cacheKey,
      leaseOwner,
      leaseToken,
      htmlPointer,
      generatedAt,
      revalidateSeconds,
      status: prepared.status,
      contentType: prepared.contentType,
      nowMs: runtimeOptions.now(),
      ...(prepared.contentSecurityPolicy !== null
        ? { contentSecurityPolicy: prepared.contentSecurityPolicy }
        : {}),
      ...(prepared.strictCspPolicy !== null
        ? { strictCspPolicy: prepared.strictCspPolicy }
        : {}),
      ...(etag !== null ? { etag } : {}),
    });

    regenerationOutcome = 'success';

    await deleteSupersededGeneration(
      runtimeOptions,
      input,
      cacheKey,
      staleRecord.htmlPointer,
      htmlPointer,
    );

    const committedRecord: IsrMetaRecord = {
      ...createDefaultMetaRecord(cacheKey, revalidateSeconds),
      htmlPointer,
      generatedAt,
      status: prepared.status,
      contentType: prepared.contentType,
      contentSecurityPolicy: prepared.contentSecurityPolicy,
      strictCspPolicy: prepared.strictCspPolicy,
      etag,
    };
    rememberRecord(committedRecord);

    return responseFromStoredHtml(
      runtimeOptions,
      committedRecord,
      prepared.body,
      'miss',
      runtimeOptions.now(),
      guarded,
    );
  } catch (err) {
    if (runtimeOptions.failurePolicy === 'serve-stale') {
      const stale = await cachedResponseFromRecord(
        runtimeOptions,
        staleRecord,
        'stale',
        runtimeOptions.now(),
        true,
        guarded,
      );
      if (stale) {
        regenerationOutcome = 'stale_after_error';
        return stale;
      }
    }
    throw err;
  } finally {
    emitIsrRegenerationMetric(
      runtimeOptions,
      input,
      Math.max(0, metricNow() - regenerationMetricStartedAt),
      regenerationOutcome,
    );
    await runtimeOptions.metaStore.releaseLease({
      cacheKey,
      leaseOwner,
      leaseToken,
    });
  }
}

function emitIsrLeaseContentionMetric(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
): void {
  emitIsrMetric(runtimeOptions, {
    name: 'facetheory.isr.lease_contention',
    value: 1,
    tags: {
      method: boundedIsrMethodLabel(input.ctx.request.method),
      route_pattern: input.routePattern,
      policy: runtimeOptions.lockContentionPolicy,
    },
  });
}

function normalizeIsrRequestMethod(value: string | undefined): string {
  return String(value ?? 'GET').trim().toUpperCase() || 'GET';
}

/**
 * Method labels an ISR metric may carry. A request method is caller input, so a
 * raw method in a metric tag is an unbounded tag value: one padding or case
 * variant - or a long arbitrary string - per request would multiply every metric
 * series. The label is normalized the same way the cache identity normalizes it
 * (`GET`, `HEAD`, `POST`, …) and anything outside that bounded set collapses to
 * `OTHER`, which is the useful signal ("not a method the cache represents")
 * without the cardinality.
 */
const ISR_METRIC_METHOD_LABELS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'TRACE',
  'CONNECT',
]);

function boundedIsrMethodLabel(value: string | undefined): string {
  const method = normalizeIsrRequestMethod(value);
  return ISR_METRIC_METHOD_LABELS.has(method) ? method : 'OTHER';
}

/**
 * Returns whether a request may read or write shared ISR cache entries. Only a
 * body-less GET or HEAD is representable by the shared cache identity, so every
 * other method or a body-bearing safe request renders fresh without touching the
 * cache; that keeps method- and body-dependent output from being served under
 * another request's key.
 */
function isShareableIsrRequest(
  method: string,
  body: Uint8Array | undefined,
): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return (body?.byteLength ?? 0) === 0;
}

/**
 * Marks an uncached ISR render request-private so no shared cache downstream can
 * store a response whose identity the ISR cache does not represent.
 */
function uncachedIsrResponse(response: FaceResponse): FaceResponse {
  const headers = canonicalizeHeaders(response.headers);
  headers['cache-control'] = [ISR_PRIVATE_NO_STORE_CACHE_CONTROL];
  headers['x-facetheory-isr'] = ['bypass'];
  return {
    ...response,
    headers: sortHeaders(headers),
  };
}

function emitIsrBypassMetric(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
  method: string,
): void {
  emitIsrMetric(runtimeOptions, {
    name: 'facetheory.isr.cache_bypass',
    value: 1,
    tags: {
      method: boundedIsrMethodLabel(input.ctx.request.method),
      route_pattern: input.routePattern,
      reason: method === 'GET' || method === 'HEAD' ? 'request-body' : 'method',
    },
  });
}

function hasQuerySurface(query: Query): boolean {
  return Object.keys(query).some((key) => (query[key]?.length ?? 0) > 0);
}

/**
 * Admits one request variant into the per-route variant budget. A variant that
 * was already admitted keeps its cache behaviour. Once the budget is exhausted, a
 * new variant is not persisted, so a caller cannot force unbounded metadata
 * records, leases, and object-store writes by walking query strings *or* path
 * parameters; the request still renders correct fresh output, and a variant that
 * another instance already persisted is still served from the shared cache (see
 * `sharedVariantOnBudgetRefusal`). Tracking is per runtime instance and
 * digest-based, so the tracked set cannot grow past the configured cap.
 *
 * The digest covers the dimensions a caller walks - the route pattern, the
 * tenant, the path parameters, and the query - and deliberately not the header or
 * cookie dimensions, which are deployment-configured surfaces rather than
 * something a caller can enumerate. A route with neither params nor query has
 * exactly one cache entry, so it is admitted without consuming budget.
 */
function allowRequestVariantCaching(
  runtimeOptions: CreateIsrRuntimeOptions,
  trackedByRoute: Map<string, Set<string>>,
  routePattern: string,
  tenant: string,
  params: Record<string, string>,
  query: Query,
): boolean {
  const limit = runtimeOptions.maxQueryVariantsPerRoute;
  if (limit === 0 || !hasRequestVariantSurface(params, query)) return true;

  const route = normalizePath(routePattern);
  let tracked = trackedByRoute.get(route);
  if (!tracked) {
    tracked = new Set<string>();
    trackedByRoute.set(route, tracked);
  }

  const digest = cacheKeyDigest(
    requestVariantIdentity(route, tenant, params, query),
  );
  if (tracked.has(digest)) return true;
  if (tracked.size >= limit) return false;
  tracked.add(digest);
  return true;
}

/** A route with neither path parameters nor a query has exactly one cache entry. */
function hasRequestVariantSurface(
  params: Record<string, string> | undefined,
  query: Query,
): boolean {
  return Object.keys(params ?? {}).length > 0 || hasQuerySurface(query);
}

/**
 * Canonical, order-independent identity of the variant dimensions a caller can
 * walk. Two requests that differ only in headers or cookies share one identity, so
 * the budget bounds persisted variants rather than every cache key.
 */
function requestVariantIdentity(
  route: string,
  tenant: string,
  params: Record<string, string>,
  query: Query,
): string {
  const sortedParams = Object.keys(params ?? {})
    .sort()
    .map((key) => [key, String(params[key] ?? '')]);
  const sortedQuery = Object.keys(query ?? {})
    .sort()
    .map((key) => [key, [...(query[key] ?? [])].map(String)]);
  return JSON.stringify([route, tenant, sortedParams, sortedQuery]);
}

/**
 * Retires the generation a successful commit superseded: the previous HTML object
 * and its hydration sidecar.
 *
 * Ownership is explicit and narrow. A key is deleted only when it sits directly
 * under this commit's own generation directory — `<htmlPointerPrefix><cache-key
 * digest>/<file>` — so no other cache key's objects, no other prefix, and no
 * current object is ever touched. The sidecar base of a superseded pointer is both
 * objects a generation owns; nothing else belongs to it.
 *
 * Best-effort by design: the commit already happened and the metadata record
 * already points at the new generation, so a delete failure — including a store
 * that does not implement `delete` — is reported through the observability hook
 * and never fails the request. The deployment's object lifecycle policy stays the
 * backstop for objects a failed delete leaves behind.
 */
async function deleteSupersededGeneration(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
  cacheKey: string,
  supersededHtmlPointer: string | null,
  currentHtmlPointer: string,
): Promise<void> {
  const store = runtimeOptions.htmlStore;
  if (typeof store.delete !== 'function') return;
  if (!supersededHtmlPointer) return;
  if (supersededHtmlPointer === currentHtmlPointer) return;

  const generationDirectory = `${runtimeOptions.htmlPointerPrefix}${cacheKeyDigest(cacheKey)}/`;
  for (const key of [
    supersededHtmlPointer,
    buildHydrationSidecarPointerFromHtmlPointer(supersededHtmlPointer),
  ]) {
    if (!isGenerationObjectKey(key, generationDirectory)) continue;
    try {
      await store.delete(key);
    } catch (err) {
      reportFaceError(runtimeOptions.observability, err, {
        requestId: String(input.ctx.request.headers['x-request-id']?.[0] ?? ''),
        method: boundedIsrMethodLabel(input.ctx.request.method),
        path: input.ctx.request.path,
        routePattern: input.routePattern,
        mode: 'isr',
        phase: 'isr-supersede',
        status: null,
        isrState: null,
      });
    }
  }
}

/**
 * Reports whether a key is one object directly inside a generation directory. The
 * check is what makes deletion owned rather than prefix-blind: a key that escapes
 * the directory, names a nested path, or resolves upward is not deleted.
 */
function isGenerationObjectKey(key: string, generationDirectory: string): boolean {
  if (!key.startsWith(generationDirectory)) return false;
  const relative = key.slice(generationDirectory.length);
  if (relative.length === 0) return false;
  if (relative.includes('/') || relative.includes('\\')) return false;
  if (relative === '.' || relative === '..' || relative.includes('..')) return false;
  return true;
}

/**
 * Serves a variant that the per-instance budget refused to create, when another
 * instance already persisted it fresh. The budget bounds who may *create* a
 * variant per instance; it must not make cache hits depend on which instance took
 * the request, or two instances of the same fleet disagree about an entry the
 * shared metadata store already holds. Read-only: it never leases, commits, or
 * writes, so the bound on persisted variants is unchanged.
 */
async function sharedVariantOnBudgetRefusal(
  runtimeOptions: CreateIsrRuntimeOptions,
  cacheKey: string,
  guarded: boolean,
): Promise<FaceResponse | null> {
  if (guarded) return null;
  try {
    const record = await runtimeOptions.metaStore.get(cacheKey);
    if (!record?.htmlPointer) return null;
    const nowMs = runtimeOptions.now();
    if (!isFresh(record, nowMs)) return null;
    return await cachedResponseFromRecord(
      runtimeOptions,
      record,
      'hit',
      nowMs,
      false,
      guarded,
    );
  } catch {
    return null;
  }
}

function emitIsrQueryVariantCapMetric(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
): void {
  emitIsrMetric(runtimeOptions, {
    name: 'facetheory.isr.query_variant_cap',
    value: 1,
    tags: {
      method: boundedIsrMethodLabel(input.ctx.request.method),
      route_pattern: input.routePattern,
      limit: String(runtimeOptions.maxQueryVariantsPerRoute),
    },
  });
}

function emitIsrRegenerationMetric(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
  durationMs: number,
  outcome: string,
): void {
  emitIsrMetric(runtimeOptions, {
    name: 'facetheory.isr.regeneration_ms',
    value: durationMs,
    tags: {
      method: boundedIsrMethodLabel(input.ctx.request.method),
      route_pattern: input.routePattern,
      outcome,
    },
  });
}

/**
 * Emits an ISR metric through the host sink while containing any exception it
 * throws. Telemetry must never bypass lease release (the regeneration metric is
 * emitted before `releaseLease` in the same `finally`) or fail an otherwise
 * ordinary ISR regeneration/contention journey. Ordinary emissions pass through
 * unchanged.
 */
function emitIsrMetric(
  runtimeOptions: CreateIsrRuntimeOptions,
  record: FaceMetricRecord,
): void {
  const sink = runtimeOptions.observability?.metric;
  if (!sink) return;
  try {
    sink(record);
  } catch {
    // Contained: a throwing metric callback cannot strand a lease or fail the request.
  }
}

function metricNow(): number {
  return Date.now();
}

async function staleResponseForMetadataFailure(
  runtimeOptions: CreateIsrRuntimeOptions,
  input: HandleIsrFaceInput,
  record: IsrMetaRecord | null,
  err: unknown,
  guarded: boolean,
): Promise<FaceResponse | null> {
  if (runtimeOptions.failurePolicy !== 'serve-stale') return null;

  const response = await cachedResponseFromRecord(
    runtimeOptions,
    record,
    ISR_STATE_STALE_METADATA_ERROR,
    runtimeOptions.now(),
    true,
    guarded,
  );
  if (!response) return null;

  reportFaceError(runtimeOptions.observability, err, {
    requestId: String(input.ctx.request.headers['x-request-id']?.[0] ?? ''),
    method: input.ctx.request.method,
    path: input.ctx.request.path,
    routePattern: input.routePattern,
    mode: 'isr',
    phase: 'isr-metadata',
    status: response.status,
    isrState: response.headers['x-facetheory-isr']?.[0] ?? null,
  });
  return response;
}

function rememberLastKnownRecord(
  records: Map<string, IsrMetaRecord>,
  record: IsrMetaRecord | null,
): void {
  if (!record?.htmlPointer) return;

  if (records.has(record.cacheKey)) {
    records.delete(record.cacheKey);
  }
  records.set(record.cacheKey, cloneIsrMetaRecord(record));

  while (records.size > DEFAULT_LAST_KNOWN_ISR_RECORD_LIMIT) {
    const oldestCacheKey = records.keys().next().value;
    if (oldestCacheKey === undefined) break;
    records.delete(oldestCacheKey);
  }
}

function readLastKnownRecord(
  records: Map<string, IsrMetaRecord>,
  cacheKey: string,
): IsrMetaRecord | null {
  const record = records.get(cacheKey);
  if (!record) return null;

  records.delete(cacheKey);
  records.set(cacheKey, record);
  return cloneIsrMetaRecord(record);
}

async function waitForRegeneratedRecord(
  runtimeOptions: CreateIsrRuntimeOptions,
  cacheKey: string,
  previousGeneratedAt: number,
  deadlineMs: number,
): Promise<IsrMetaRecord | null> {
  for (;;) {
    const nowMs = runtimeOptions.now();
    if (nowMs >= deadlineMs) return null;

    await sleep(runtimeOptions.regenerationPollIntervalMs);

    const record = await runtimeOptions.metaStore.get(cacheKey);
    if (!record) continue;
    if (!record.htmlPointer) continue;
    if (record.generatedAt > previousGeneratedAt) return record;
    if (isFresh(record, runtimeOptions.now())) return record;
  }
}

async function cachedResponseFromRecord(
  runtimeOptions: CreateIsrRuntimeOptions,
  record: IsrMetaRecord | null,
  state: IsrCacheState,
  nowMs: number,
  allowStale: boolean,
  guarded: boolean,
): Promise<FaceResponse | null> {
  if (!record?.htmlPointer) return null;
  if (!allowStale && !isFresh(record, nowMs)) return null;

  const html = await runtimeOptions.htmlStore.read(record.htmlPointer);
  if (!html) return null;

  const body = Uint8Array.from(html.body);
  return responseFromStoredHtml(
    runtimeOptions,
    record,
    body,
    state,
    nowMs,
    guarded,
    html.metadata,
  );
}

function responseFromStoredHtml(
  runtimeOptions: CreateIsrRuntimeOptions,
  record: IsrMetaRecord,
  body: Uint8Array,
  state: IsrCacheState,
  nowMs: number,
  guarded: boolean,
  htmlMetadata?: Record<string, string> | undefined,
): FaceResponse {
  const contentType = normalizeContentType(
    htmlMetadata?.[ISR_HTML_METADATA_CONTENT_TYPE] ?? record.contentType,
  );
  const status = normalizeStatusFromMetadata(
    htmlMetadata?.[ISR_HTML_METADATA_STATUS],
    record.status,
  );
  const contentSecurityPolicy = normalizeOptionalHeaderValue(
    record.contentSecurityPolicy ??
      htmlMetadata?.[ISR_HTML_METADATA_CONTENT_SECURITY_POLICY],
  );
  const strictCspPolicy = normalizeCachedStrictCspPolicy(
    record.strictCspPolicy,
    contentSecurityPolicy,
  );
  if (strictCspPolicy !== null) {
    validateStrictCspDocument(decodeUtf8Html(body), {
      policy: strictCspPolicy,
    });
  }

  const isRecordFresh = isFresh(record, nowMs);
  const headers: FaceHeaders = {
    'cache-control': [
      guarded
        ? ISR_PRIVATE_NO_STORE_CACHE_CONTROL
        : runtimeOptions.cacheControl({
            revalidateSeconds: record.revalidateSeconds,
            state,
            isFresh: isRecordFresh,
          }),
    ],
    'content-type': [contentType],
    'x-facetheory-isr': [state],
  };
  if (contentSecurityPolicy !== null) {
    headers['content-security-policy'] = [contentSecurityPolicy];
  }

  if (record.etag) {
    headers.etag = [record.etag];
  }

  return {
    status,
    headers: sortHeaders(headers),
    cookies: [],
    body,
    isBase64: false,
  };
}

function htmlStoreMetadataFromPreparedFreshResponse(
  prepared: PreparedFreshResponse,
): Record<string, string> {
  const metadata: Record<string, string> = {
    [ISR_HTML_METADATA_STATUS]: String(prepared.status),
    [ISR_HTML_METADATA_CONTENT_TYPE]: prepared.contentType,
  };
  if (prepared.contentSecurityPolicy !== null) {
    metadata[ISR_HTML_METADATA_CONTENT_SECURITY_POLICY] =
      prepared.contentSecurityPolicy;
  }
  return metadata;
}

function normalizeRuntimeOptions(
  input: FaceIsrOptions,
): CreateIsrRuntimeOptions {
  const htmlStore = input.htmlStore ?? new InMemoryHtmlStore();
  const metaStore = input.metaStore ?? new InMemoryIsrMetaStore();
  const tenantKey =
    typeof input.tenantKey === 'function' ? input.tenantKey : defaultTenantKey;
  const hasExplicitTenantKey = typeof input.tenantKey === 'function';
  const cacheKey =
    typeof input.cacheKey === 'function' ? input.cacheKey : defaultIsrCacheKey;
  const hasExplicitCacheKey = typeof input.cacheKey === 'function';
  const varyCookies =
    input.varyCookies === undefined
      ? null
      : normalizeVaryCookies(input.varyCookies);

  return {
    htmlStore,
    metaStore,
    now: input.now ?? (() => Date.now()),
    createLeaseOwner: input.createLeaseOwner ?? (() => randomUUID()),
    leaseDurationMs: normalizeNonNegativeInt(
      input.leaseDurationMs,
      DEFAULT_LEASE_DURATION_MS,
    ),
    regenerationWaitTimeoutMs: normalizeNonNegativeInt(
      input.regenerationWaitTimeoutMs,
      DEFAULT_REGEN_WAIT_TIMEOUT_MS,
    ),
    regenerationPollIntervalMs: Math.max(
      1,
      normalizeNonNegativeInt(
        input.regenerationPollIntervalMs,
        DEFAULT_REGEN_POLL_INTERVAL_MS,
      ),
    ),
    failurePolicy: input.failurePolicy ?? 'serve-stale',
    lockContentionPolicy: input.lockContentionPolicy ?? 'wait',
    tenantKey,
    hasExplicitTenantKey,
    cacheKey,
    hasExplicitCacheKey,
    varyCookies,
    tenantBoundaryHeaders: normalizeTenantBoundaryHeaders(
      input.tenantBoundaryHeaders,
    ),
    maxQueryVariantsPerRoute: normalizeNonNegativeInt(
      input.maxQueryVariantsPerRoute,
      DEFAULT_MAX_QUERY_VARIANTS_PER_ROUTE,
    ),
    htmlPointerPrefix: normalizeObjectPrefix(input.htmlPointerPrefix ?? 'isr'),
    cacheControl:
      input.cacheControl ??
      ((options) => blockingIsrCacheControl(options.revalidateSeconds)),
    observability: input.observability ?? null,
  };
}

function normalizeVaryCookies(varyCookies: unknown): readonly string[] {
  const normalized = [
    ...new Set(normalizeStringListOption('varyCookies', varyCookies)),
  ].filter((name) => name.length > 0);
  if (normalized.length === 0) {
    throw new TypeError('isr.varyCookies must include at least one cookie name');
  }
  return normalized;
}

function normalizeTenantBoundaryHeaders(
  tenantBoundaryHeaders: unknown,
): readonly string[] {
  const configured =
    tenantBoundaryHeaders === undefined
      ? []
      : normalizeStringListOption(
          'tenantBoundaryHeaders',
          tenantBoundaryHeaders,
        );
  return [
    ...new Set(
      [...DEFAULT_TENANT_BOUNDARY_HEADERS, ...configured]
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name.length > 0),
    ),
  ];
}

function normalizeStringListOption(
  optionName: 'tenantBoundaryHeaders' | 'varyCookies',
  input: unknown,
): string[] {
  if (!Array.isArray(input)) {
    throw new TypeError(`isr.${optionName} must be an array of strings`);
  }

  return input.map((name, index) => {
    if (typeof name !== 'string') {
      throw new TypeError(`isr.${optionName}[${index}] must be a string`);
    }
    return name.trim();
  });
}

type IsrTenantPartition =
  | { readonly mode: 'plain' }
  | { readonly mode: 'partitioned'; readonly tenant: string };

/**
 * Resolves whether a request must compose a framework-owned tenant partition and
 * enforces the fail-closed rules before any cache interaction. A tenant-boundary
 * signal proves only that the route is tenant-scoped; it never supplies tenant
 * authority. Authoritative tenant identity comes from the explicit trusted
 * `tenantKey` callback alone.
 */
function resolveTenantPartition(
  runtimeOptions: CreateIsrRuntimeOptions,
  ctx: FaceContext,
): IsrTenantPartition {
  const hasTenantBoundarySignal = hasNonEmptyHeader(
    ctx.request.headers,
    runtimeOptions.tenantBoundaryHeaders,
  );

  if (runtimeOptions.hasExplicitCacheKey) {
    if (!runtimeOptions.hasExplicitTenantKey) {
      if (hasTenantBoundarySignal) {
        throw new IsrTenantBoundaryError(
          'ISR custom cacheKey requires an explicit tenantKey when a tenant boundary signal is present',
        );
      }
      return { mode: 'plain' };
    }

    const tenant = String(runtimeOptions.tenantKey(ctx) ?? '').trim();
    if (tenant.length === 0) {
      // A trusted tenantKey that resolves to nothing is a host configuration
      // defect, not a request the caller can fix: it fails on every request and
      // stays a 500 so operators see it instead of a stream of client errors.
      throw new Error(
        'ISR custom cacheKey requires a non-empty trusted tenantKey for tenant partitioning',
      );
    }
    return { mode: 'partitioned', tenant };
  }

  if (!runtimeOptions.hasExplicitTenantKey && hasTenantBoundarySignal) {
    throw new IsrTenantBoundaryError(
      'ISR tenant boundary header requires explicit tenantKey or cacheKey configuration',
    );
  }

  return { mode: 'plain' };
}

/**
 * Raised when a request reaches a tenant-scoped ISR route without the trusted
 * configuration that would partition it.
 *
 * This is a client error, not a server failure: the offending input arrives in
 * the request (a tenant-boundary header such as `x-tenant-id`), so the request is
 * what has to be refused. The app maps it to `status` instead of a 500, which
 * keeps a healthy deployment from being turned into a stream of server errors by
 * any caller that sets that header. Stripping those headers at the edge is still
 * the documented deployment responsibility; this error only describes what the
 * runtime does when one arrives anyway.
 */
export class IsrTenantBoundaryError extends Error {
  readonly status = 400;
  readonly code = 'isr_tenant_boundary_configuration';

  constructor(message: string) {
    super(message);
    this.name = 'IsrTenantBoundaryError';
  }
}

const CUSTOM_CACHE_KEY_TENANT_PARTITION_PREFIX = 'isr-tenant:v1:';

/**
 * Composes the framework-owned effective cache identity for a custom cache key.
 * The framework-owned partition prefix folds the trusted tenant in as a short
 * digest so distinct tenants never share a stored key even when their logical
 * custom keys coincide, while the logical key remains consumer-owned. The
 * partition prefix never embeds the raw tenant, but the consumer-owned logical
 * key may (the recommended `defaultIsrCacheKey` does), which keeps the composed
 * custom-key representation distinct from the unchanged default key's raw-tenant
 * representation. That representation separation is not a global collision-freedom
 * or confidentiality guarantee.
 */
function composeTenantPartitionedCacheKey(
  tenant: string,
  logicalCacheKey: string,
): string {
  const tenantDigest = createHash('sha256')
    .update(utf8(tenant))
    .digest('hex')
    .slice(0, 24);
  return `${CUSTOM_CACHE_KEY_TENANT_PARTITION_PREFIX}${tenantDigest}::${logicalCacheKey}`;
}

function hasNonEmptyHeader(
  headers: FaceHeaders | undefined,
  headerNames: readonly string[],
): boolean {
  const canonical = canonicalizeHeaders(headers);
  for (const name of headerNames) {
    const values = canonical[name] ?? [];
    if (values.some((value) => String(value).trim().length > 0)) return true;
  }
  return false;
}

/**
 * Returns whether an ISR request must fail closed with a private `no-store`
 * cache-control value instead of a shared-cacheable one.
 *
 * A request is guarded when the deployment configured an explicit, opaque
 * custom `cacheKey` (a consumer-owned identity the framework cannot attribute to
 * a shared viewer) or when the request itself carries an auth-variant signal: any
 * `DEFAULT_AUTH_VARY_HEADERS` value or any request cookie. Every cookie counts,
 * independent of `varyCookies` (which only scopes the default key digest), so an
 * unlisted cookie can never re-share a request-private response. The ordinary
 * anonymous default-key request stays shared-cacheable.
 */
function isGuardedIsrRequest(
  runtimeOptions: CreateIsrRuntimeOptions,
  headers: FaceHeaders | undefined,
  cookies: CookieMap | undefined,
): boolean {
  if (runtimeOptions.hasExplicitCacheKey) return true;
  if (hasNonEmptyHeader(headers, DEFAULT_AUTH_VARY_HEADERS)) return true;
  return cookies !== undefined && Object.keys(cookies).length > 0;
}

function resolveTenant(
  runtimeOptions: CreateIsrRuntimeOptions,
  ctx: FaceContext,
): string | null {
  const rawTenant = runtimeOptions.tenantKey(ctx);
  const tenant = String(rawTenant ?? '').trim();
  if (tenant.length > 0) return tenant;
  return runtimeOptions.hasExplicitTenantKey ? null : 'default';
}

function defaultTenantKey(ctx: FaceContext): string {
  void ctx;
  return 'default';
}

function buildHtmlPointer(
  cacheKey: string,
  generatedAt: number,
  prefix: string,
): string {
  return `${prefix}${cacheKeyDigest(cacheKey)}/${generatedAt}-${randomUUID()}.html`;
}

function cacheKeyDigest(cacheKey: string): string {
  return createHash('sha256').update(cacheKey).digest('hex').slice(0, 24);
}

function buildHydrationSidecarPointerFromHtmlPointer(
  htmlPointer: string,
): string {
  return htmlPointer.endsWith('.html')
    ? `${htmlPointer.slice(0, -'.html'.length)}.hydration.json`
    : `${htmlPointer}.hydration.json`;
}

function buildHydrationSidecarDataUrl(
  routePath: string,
  query: Query,
  sidecarPointer: string,
): string {
  const token = Buffer.from(sidecarPointer, 'utf8').toString('base64url');
  const params = new URLSearchParams();
  for (const [key, values] of Object.entries(query)) {
    if (key === ISR_HYDRATION_QUERY_PARAM) continue;
    for (const value of values ?? []) {
      params.append(key, String(value));
    }
  }
  params.append(ISR_HYDRATION_QUERY_PARAM, token);
  return `${normalizePath(routePath)}?${params.toString()}`;
}

function hydrationSidecarPointerFromRequest(
  query: Query,
  htmlPointerPrefix: string,
): { present: false } | { present: true; pointer: string | null } {
  const values = query[ISR_HYDRATION_QUERY_PARAM] ?? [];
  if (values.length === 0) return { present: false };
  if (values.length !== 1) return { present: true, pointer: null };

  const token = String(values[0] ?? '').trim();
  if (!token) return { present: true, pointer: null };

  let pointer: string;
  try {
    pointer = Buffer.from(token, 'base64url').toString('utf8');
  } catch {
    return { present: true, pointer: null };
  }

  if (!isValidHydrationSidecarPointer(pointer, htmlPointerPrefix)) {
    return { present: true, pointer: null };
  }

  return { present: true, pointer };
}

function isValidHydrationSidecarPointer(
  pointer: string,
  htmlPointerPrefix: string,
): boolean {
  const normalized = String(pointer ?? '').trim();
  if (!normalized) return false;
  if (normalized.startsWith('/') || normalized.includes('\\')) return false;
  if (!normalized.endsWith('.hydration.json')) return false;
  if (htmlPointerPrefix && !normalized.startsWith(htmlPointerPrefix)) {
    return false;
  }

  const relative = htmlPointerPrefix
    ? normalized.slice(htmlPointerPrefix.length)
    : normalized;
  const parts = relative.split('/');
  if (
    parts.length !== 2 ||
    !/^[a-f0-9]{24}$/i.test(parts[0] ?? '') ||
    !/^\d+-[a-f0-9-]{36}\.hydration\.json$/i.test(parts[1] ?? '')
  ) {
    return false;
  }

  for (const part of normalized.split('/')) {
    if (!part || part === '.' || part === '..') return false;
  }

  return true;
}

function hydrationSidecarPointerMatchesCacheKey(
  pointer: string,
  cacheKey: string,
  htmlPointerPrefix: string,
): boolean {
  const relative = htmlPointerPrefix
    ? pointer.slice(htmlPointerPrefix.length)
    : pointer;
  const pointerDigest = relative.split('/')[0] ?? '';
  return pointerDigest.toLowerCase() === cacheKeyDigest(cacheKey);
}

function queryWithoutHydrationSidecar(query: Query): Query {
  const out: Query = {};
  for (const [key, values] of Object.entries(query)) {
    if (key === ISR_HYDRATION_QUERY_PARAM) continue;
    out[key] = [...(values ?? [])];
  }
  return out;
}

/**
 * Sidecar pointers are generation-scoped: only the sidecar paired with the
 * current metadata record's HTML pointer stays readable. Superseded pointers
 * must not keep serving hydration data after a regeneration.
 */
async function isCurrentHydrationSidecarPointer(
  runtimeOptions: CreateIsrRuntimeOptions,
  cacheKey: string,
  pointer: string,
): Promise<boolean> {
  try {
    const record = await runtimeOptions.metaStore.get(cacheKey);
    if (!record || !record.htmlPointer) return false;
    return (
      buildHydrationSidecarPointerFromHtmlPointer(record.htmlPointer) === pointer
    );
  } catch {
    return false;
  }
}

async function cachedHydrationSidecarResponse(
  runtimeOptions: CreateIsrRuntimeOptions,
  pointer: string,
): Promise<FaceResponse> {
  const sidecar = await runtimeOptions.htmlStore.read(pointer);
  if (!sidecar) return hydrationSidecarNotFoundResponse();

  const headers: FaceHeaders = {
    'cache-control': [HYDRATION_SIDECAR_CACHE_CONTROL],
    'content-type': [JSON_CONTENT_TYPE],
  };
  if (sidecar.etag) {
    headers.etag = [sidecar.etag];
  }

  return {
    status: 200,
    headers: sortHeaders(headers),
    cookies: [],
    body: Uint8Array.from(sidecar.body),
    isBase64: false,
  };
}

function hydrationSidecarNotFoundResponse(): FaceResponse {
  return {
    status: 404,
    headers: {
      'cache-control': ['no-store'],
      'content-type': ['text/plain; charset=utf-8'],
    },
    cookies: [],
    body: utf8('Not Found'),
    isBase64: false,
  };
}

function createDefaultMetaRecord(
  cacheKey: string,
  revalidateSeconds = DEFAULT_REVALIDATE_SECONDS,
): IsrMetaRecord {
  return {
    cacheKey,
    htmlPointer: null,
    generatedAt: 0,
    revalidateSeconds: normalizeRevalidateSeconds(revalidateSeconds),
    status: 200,
    contentType: HTML_CONTENT_TYPE,
    contentSecurityPolicy: null,
    strictCspPolicy: null,
    etag: null,
    leaseOwner: null,
    leaseToken: null,
    leaseExpiresAt: 0,
  };
}

function cloneIsrMetaRecord(record: IsrMetaRecord): IsrMetaRecord {
  return { ...record };
}

function sortHeaders(headers: FaceHeaders): FaceHeaders {
  const canonical = canonicalizeHeaders(headers);
  const out: FaceHeaders = {};
  for (const key of Object.keys(canonical).sort()) {
    out[key] = [...(canonical[key] ?? [])];
  }
  return out;
}

function normalizeContentType(value: string | null | undefined): string {
  const normalized = String(value ?? '').trim();
  return normalized.length > 0 ? normalized : HTML_CONTENT_TYPE;
}

function normalizeStatus(value: number): number {
  const int = Math.trunc(Number(value));
  if (!Number.isFinite(int) || int < 100 || int > 599) return 200;
  return int;
}

function normalizeStatusFromMetadata(
  metadataValue: string | undefined,
  fallback: number,
): number {
  if (metadataValue === undefined) return normalizeStatus(fallback);
  return normalizeStatus(Number(metadataValue));
}

function firstHeaderValue(headers: FaceHeaders, key: string): string | null {
  const values = headers[key] ?? headers[key.toLowerCase()] ?? [];
  const first = values[0] ?? '';
  const normalized = String(first).trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeRevalidateSeconds(value: number | undefined): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_REVALIDATE_SECONDS;
  return Math.max(0, numeric);
}

function normalizeNonNegativeInt(
  value: number | undefined,
  fallback: number,
): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.trunc(numeric));
}

function normalizeObjectPrefix(value: string): string {
  const cleaned = trimOuterSlashes(String(value).trim());
  if (!cleaned) return '';
  return `${cleaned}/`;
}

function stripLeadingSlash(value: string): string {
  return trimLeadingSlashes(value);
}

async function prepareFreshResponse(
  response: FaceResponse,
): Promise<PreparedFreshResponse> {
  if (response.isBase64) {
    throw new Error('ISR does not support FaceResponse.isBase64=true');
  }

  const headers = canonicalizeHeaders(response.headers);
  const status = normalizeStatus(response.status);
  const contentType = normalizeContentType(
    firstHeaderValue(headers, 'content-type'),
  );
  const contentSecurityPolicy = normalizeOptionalHeaderValue(
    firstHeaderValue(headers, 'content-security-policy'),
  );
  const strictCspPolicy = inferCachedStrictCspPolicy(contentSecurityPolicy);
  const etag = firstHeaderValue(headers, 'etag');
  const body = await collectBody(response.body);

  return {
    body,
    status,
    contentType,
    contentSecurityPolicy,
    strictCspPolicy,
    etag,
  };
}

function normalizeCachedStrictCspPolicy(
  policy: IsrCachedStrictCspPolicy | null | undefined,
  contentSecurityPolicy: string | null,
): FaceCspPolicy | null {
  const normalizedPolicy =
    policy ?? inferCachedStrictCspPolicy(contentSecurityPolicy);
  if (!normalizedPolicy) return null;

  const cspPolicy: FaceCspPolicy = {};
  if (normalizedPolicy.inlineScripts === false) {
    cspPolicy.inlineScripts = false;
  }
  if (normalizedPolicy.inlineStyles === false) {
    cspPolicy.inlineStyles = false;
  }
  return requiresStrictCspDocumentValidation(cspPolicy) ? cspPolicy : null;
}

function inferCachedStrictCspPolicy(
  contentSecurityPolicy: string | null,
): IsrCachedStrictCspPolicy | null {
  if (contentSecurityPolicy === null) return null;

  const directives = parseCspDirectives(contentSecurityPolicy);
  const scriptDirective =
    directives.get('script-src') ?? directives.get('default-src');
  const styleDirective =
    directives.get('style-src') ?? directives.get('default-src');
  const policy: IsrCachedStrictCspPolicy = {};

  if (scriptDirective && !directiveAllowsUnsafeInline(scriptDirective)) {
    policy.inlineScripts = false;
  }
  if (styleDirective && !directiveAllowsUnsafeInline(styleDirective)) {
    policy.inlineStyles = false;
  }

  return policy.inlineScripts === false || policy.inlineStyles === false
    ? policy
    : null;
}

function parseCspDirectives(value: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const rawDirective of value.split(';')) {
    const tokens = rawDirective.trim().split(/\s+/).filter(Boolean);
    const name = tokens.shift()?.toLowerCase();
    if (!name || directives.has(name)) continue;
    directives.set(
      name,
      tokens.map((token) => token.toLowerCase()),
    );
  }
  return directives;
}

function directiveAllowsUnsafeInline(values: readonly string[]): boolean {
  return values.some(
    (value) => value.replace(/^'+|'+$/g, '') === 'unsafe-inline',
  );
}

function normalizeOptionalHeaderValue(
  value: string | null | undefined,
): string | null {
  const normalized = String(value ?? '').trim();
  return normalized.length > 0 ? normalized : null;
}

function decodeUtf8Html(body: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(body);
}

async function collectBody(body: FaceResponse['body']): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;

  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    total += chunk.length;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function toUint8Array(
  input: Uint8Array | string | AsyncIterable<Uint8Array>,
): Promise<Uint8Array> {
  if (input instanceof Uint8Array) return Uint8Array.from(input);
  if (typeof input === 'string') {
    return new TextEncoder().encode(input);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of input) {
    const normalizedChunk =
      chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    chunks.push(normalizedChunk);
    total += normalizedChunk.length;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
