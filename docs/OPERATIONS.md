---
title: Operations
permalink: /operations/
---

# FaceTheory Operations (H4)

This document describes production hardening guidance for FaceTheory apps and the AWS example stacks in `infra/`.

## Production Checklist

- Request correlation:
  - Ensure every response includes `x-request-id`.
  - Prefer propagating an inbound `x-request-id` from edge/CDN/LB.
- Caching invariants:
  - SSR responses should be explicitly non-cacheable (example: `cache-control: private, no-store`).
  - SSG HTML and hydration JSON should be served from S3 with explicit `cache-control`.
  - ISR responses must include an `x-facetheory-isr` state header (`hit` | `miss` | `stale` | `wait-hit`) and deterministic cache headers.
  - Query-dependent ISR output now partitions by query string by default; request-personalized output still needs an explicit `tenantKey` (with a custom `cacheKey` when a richer logical partition is needed) or SSR. Requests with known tenant boundary headers (`x-tenant-id`, `x-facetheory-tenant`) fail closed unless an explicit, trusted `tenantKey` is configured; a custom `cacheKey` alone does not exempt a tenant-scoped route.
- Security headers:
  - Set baseline security headers at the CDN layer (HSTS, nosniff, frame-options, referrer-policy, permissions-policy).
  - Do not attempt to set a nonce-based CSP at CloudFront (nonces are per-request).
  - Attach strict no-inline CSP headers from the Face response when a route opts into
    `csp: { inlineScripts:false, inlineStyles:false, rawHead:false }`; the runtime validates output but does not add the
    header automatically.
- Timeouts/limits:
  - Configure Lambda timeout and memory for worst-case SSR render + streaming.
  - For React streaming, ensure `abortDelayMs` is comfortably below your Lambda timeout.
- Logs/metrics:
  - Emit structured, parseable JSON logs (one record per request minimum).
  - Emit minimal metrics (request count, render duration; ISR state counts; React shell/all-ready readiness timing if streaming).

- Client hydration failure beacons:
  - Wire `reportHydrationFailure({ endpoint })` from `@theory-cloud/facetheory/client` into framework hydrate error hooks only when the application has a same-origin collection route.
  - The helper is opt-in and does nothing unless the consumer calls the returned reporter.

## Observability

### Request ID conventions

- FaceTheory always normalizes and emits `x-request-id` on responses:
  - If an inbound `x-request-id` is present, it is preserved.
  - Otherwise, FaceTheory generates one (UUID).
- When using the AppTheory adapter (`ts/src/apptheory/index.ts`), the AppTheory `ctx.requestId` is injected into the
  FaceTheory request as `x-request-id` to keep correlation consistent across both runtimes.

AWS example (`infra/apptheory-ssg-isr-site/`) additionally:

- Sets `x-request-id` in a CloudFront viewer-request function (defaulting to the CloudFront request ID).
- Echoes `x-request-id` back to the viewer for S3 and SSR responses via a viewer-response function.

### Stable diagnostic headers

- `x-request-id`: request correlation across edge/origin/logs.
- `x-facetheory-ssr: 1`: marker for SSR responses in the infra examples.
- `x-facetheory-isr`: ISR cache state (`hit` | `miss` | `stale` | `wait-hit`; `stale-metadata-error` means stale HTML was served because the metadata store failed after a last-known pointer was available).

### Structured logs and minimal metrics

FaceTheory `createFaceApp({ observability: ... })` supports:

- `observability.log(record)`:
  - `event: "facetheory.request.completed"`
  - `requestId`, `routePattern`, `mode`, `status`, `durationMs`, `renderMs`, `isrState`, `isStream`, `errorClass`
- `observability.metric(record)`:
  - `facetheory.request` counter (tags include `route_pattern`, `mode`, `status`, `isr_state`, `error_class`, and `cold_start`; the first request handled by a FaceApp instance reports `cold_start: "1"`, later requests report `"0"`)
  - `facetheory.render_ms` timing for requests that actually rendered
  - `facetheory.isr.cache` counter for ISR responses (tags include `state: hit|miss|stale|wait-hit|stale-metadata-error`, `route_pattern`, and `status`)
  - `facetheory.isr.regeneration_ms` timing for ISR regeneration attempts, distinct from Face render timing and tagged with `outcome`
  - `facetheory.isr.lease_contention` counter when an ISR request observes another active regeneration lease
  - `facetheory.isr.cache_bypass` counter when an ISR request renders without touching the shared cache (tags include `reason: method|request-body`, `route_pattern`, and `method`)
  - every ISR metric's `method` tag is the bounded, normalized method label the cache identity uses (`GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, `TRACE`, `CONNECT`), and any other request method reports `OTHER`. A request method is caller input, so the raw string is never a tag value and cannot create metric cardinality.
  - `facetheory.stream_error` counter when a non-strict streaming body fails after bytes have started
  - `route_pattern` is always the matched route template (for example `/items/{id}`, including trailing-slash redirects to a matched route). Unmatched requests (404s) share the fixed label `unmatched` so arbitrary request paths cannot create metric cardinality; the full request path is reported only in the `path` field of the structured log records.
- `observability.log(record)` also receives `event: "facetheory.stream_error"` when a non-strict streaming response emits the bounded `<template data-facetheory-stream-error="true">` marker after a body failure. This log is emitted in addition to the historical `console.error` and the response bytes remain unchanged by telemetry hooks.
- `observability.onError(err, ctx)`:
  - Receives the original thrown value when FaceTheory converts an internal failure into a deterministic response, fallback fragment, sidecar miss, or degraded ISR state.
  - The hook is for telemetry only; rendered error HTML remains bounded and does not include the thrown message or stack.
  - `ctx.phase` names the failure surface (`render`, `stream-preflight`, `resource`, `ssr-hydration-sidecar`, `control-plane-section`, `control-plane-section-validation`, `isr-metadata`, or `isr-supersede`), and `ctx.errorClass` matches the request metric tag.
  - Face contract warnings are not emitted in v4: invalid ISR/SSG Face declarations throw during `createFaceApp()` before a request log record exists.

### Client hydration failure beacons

FaceTheory does not install browser telemetry globally. Consumers that want client-side hydration visibility can opt in from their bootstrap module:

```ts
import { reportHydrationFailure } from "@theory-cloud/facetheory/client";

const onRecoverableError = reportHydrationFailure({
  endpoint: "/ops/hydration-failure",
  framework: "react",
  tags: { surface: "checkout" },
});

hydrateRoot(root, app, { onRecoverableError });
```

Operational contract:

- `endpoint` must resolve to the same origin as the active document. Cross-origin endpoints throw before wiring.
- The reporter first uses `navigator.sendBeacon(endpoint, payload)` and falls back to a `POST` with `credentials: "same-origin"`, `keepalive: true`, and `redirect: "error"` when `sendBeacon` is unavailable or returns `false`.
- The JSON payload has `event: "facetheory.hydration_failure"`, `framework`, `message`, `errorClass`, `path`, optional React-style `componentStack`/`digest`, and caller-supplied string tags.
- The helper is intentionally opt-in: importing `@theory-cloud/facetheory/client` or rendering a Face does not add listeners, patch console methods, or send network traffic.
- The collection route is host-owned. Treat payloads as diagnostic telemetry, not as proof of root cause; correlate them with server `x-request-id`/route metrics and hydration-equivalence tests before changing render code.

For React, wire the returned reporter to `hydrateRoot(..., { onRecoverableError })`. For Vue or Svelte, call the returned reporter from the framework error hook only for hydration/mount failures you intend to count.

React streaming readiness (React adapter):

- `renderReactStream(..., { onReadiness })` emits readiness timing for:
  - `phase: "shell"` (React `onShellReady`)
  - `phase: "all-ready"` (React `onAllReady`)

## Security

### CSP nonce conventions (SSR only)

FaceTheory supports CSP nonces via `FaceRequest.cspNonce`:

- `renderFaceHead(...)` applies `nonce="..."` to inline `<script>`/`<style>` tags (including hydration data scripts).
- React streaming passes the nonce to React’s streaming renderer.

Important constraint:

- A per-request nonce must not be baked into cached HTML (SSG/ISR). If an ISR/SSG HTML document contains a nonce,
  your CSP header must match the cached nonce value for every request, which is not compatible with per-request nonces.
  For cached HTML, prefer a hash-based CSP or avoid inline scripts/styles entirely.

Helper:

- `createCspNonce()` is available at `ts/src/security.ts`.

### Strict no-inline CSP operations

Strict no-inline routes replace inline hydration with same-origin JSON sidecars and should be checked as a render/data
pair:

- SSR: confirm the response carries `content-security-policy` from the Face and the external hydration `dataUrl` is
  same-origin. If the data is request-time, route the sidecar URL to Lambda/AppTheory or another host-owned same-origin
  endpoint that can reproduce the exact render data.
- Streaming strict-CSP SSR is intentionally buffered for whole-document validation. FaceTheory enforces
  `createFaceApp({ strictCsp: { maxStreamingBodyBytes } })` while reading raw stream chunks and defaults to 5 MiB. If the
  limit is exceeded, the route fails closed with a bounded `413 Payload Too Large` response instead of validating or
  returning a truncated partial document. Non-strict streaming remains streaming and is not collected by this limit.
- SSG: confirm HTML and `/_facetheory/data/*` sidecars are uploaded together and routed to S3 through CloudFront. Cache
  headers and invalidations should keep the HTML and sidecar from different builds from being mixed.
- ISR: confirm `x-facetheory-isr` behavior stays normal and hydration sidecar URLs with
  `__facetheory_isr_hydration=...` route to Lambda/FaceTheory. The runtime validates the opaque pointer token against
  the current tenant/cache-key request variant before serving the pointer-derived `.hydration.json` object from the same
  `S3HtmlStore` used for HTML. Treat copied sidecar URLs as insufficient on their own; mismatched tenant, auth-like
  headers, cookies, or query variants should fail closed with `404`.
- SPA navigation: confirm `startFaceNavigation()` or non-CSP `startAwsOacFormTransport({ navigationPolicy: "spa" })`
  responses load external hydration data before mutating the document. Use `navigationPolicy: "full-page"` when fetched
  CSP-protected HTML should become a real browser navigation instead of a document-write or SPA DOM replacement.

Evidence boundary:

- A local strict-CSP test or example build proves repository behavior only.
- A successful RC validation must name the exact FaceTheory GitHub Release tarball installed by the consuming app.
- Do not record "AWS deployment verified", "Simulacrum verified", or "customer deployed" unless that system supplied
  independent evidence through the owning operator or steward.

### Response headers policy guidance

Recommended baseline (CDN layer preferred):

- `strict-transport-security` (HSTS)
- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `referrer-policy: strict-origin-when-cross-origin`
- `permissions-policy` (disable features you don’t need)

The SSG/ISR example stack provisions these via `cloudfront.ResponseHeadersPolicy`:

- `infra/apptheory-ssg-isr-site/src/stack.ts`

### Tenant partitioning guidance

- FaceTheory’s default ISR tenant resolver ignores request tenant headers and uses the `default` tenant.
- Treat request headers as untrusted until AppTheory middleware, CloudFront, or another authenticated boundary strips client-supplied copies and writes trusted values.
- If tenant identity is derived from a session, auth token, host mapping, or trusted header, override `tenantKey` so cached HTML keys follow that trusted source instead of raw client input.
- If `x-tenant-id` or `x-facetheory-tenant` reaches an ISR route without an explicit, trusted `tenantKey`, FaceTheory refuses the ISR request before metadata lookup or HTML writes. A custom `cacheKey` alone does not exempt a tenant-scoped route; pair it with `tenantKey`. Remove tenant-like headers for tenant-invariant ISR, or keep the route on SSR until partitioning is explicit.

## Limits and Timeouts

- Lambda timeout:
  - Set based on worst-case SSR render + dependencies + cold start.
  - Ensure React streaming `abortDelayMs` is lower than the Lambda timeout to avoid hanging responses.
- Request size:
  - Prefer enforcing request body size limits at the edge/LB layer.
  - When using AppTheory as the AWS entrypoint, AppTheory supports `limits.maxRequestBytes`.

## Runbooks

### Deploy / rollback (SSR + assets)

Recommended approach:

1. Deploy assets to S3 (hashed assets `immutable`; manifests and HTML short-lived).
2. Deploy SSR Lambda (versioned + alias in real deployments).
3. Invalidate CloudFront only when you deploy non-hashed, cacheable keys.

Rollback:

1. Roll back the SSR Lambda alias to the previous version.
2. Roll back assets by switching the assets prefix (preferred) or redeploying the previous assets set.
3. Invalidate CloudFront for any non-hashed keys that may be cached.

### ISR on-demand invalidation and orphaned HTML objects

`IsrMetaStore.invalidate(cacheKey)` invalidates the metadata pointer, not the stored HTML object. That is deliberate: FaceTheory's ISR state authority is the metadata record and regeneration lease. Deleting an S3 object independently of the metadata/lease flow can turn a still-fresh pointer into a cache read failure.

Operational guidance:

- Local/in-memory invalidation deletes the metadata record; the next request regenerates and writes a new HTML pointer.
- The TableTheory adapter throws `IsrInvalidateUnsupportedError` until TableTheory provides a coordinated invalidation/delete operation for the FaceTheory ISR metadata model. Do not patch around it with raw DynamoDB writes from FaceTheory.
- A successful regeneration retires the generation it superseded: the runtime deletes that generation's HTML object and its hydration sidecar through `HtmlStore.delete`, and only objects directly inside that cache key's own generation directory (`<htmlPointerPrefix><cache-key digest>/<file>`) can be deleted. The current generation, another cache key's objects, another prefix, and any nested key are never touched; a delete that fails is reported through `observability.onError` with `phase: "isr-supersede"` and never fails the request that already committed.
- An `HtmlStore` that does not implement `delete` keeps the previous objects, exactly as before; for those stores, configure lifecycle expiration for the ISR HTML prefix (and strict-CSP ISR hydration sidecar suffixes) so metadata-invalidated or superseded objects age out automatically. Keep the lifecycle rule configured even with deletion enabled: it is the backstop for a failed delete and for objects written before the runtime deleted them. Choose the lifecycle window longer than your maximum rollback/debugging window and longer than any CloudFront/S3 cache horizon for the same keys.
- If you need emergency removal of sensitive HTML, coordinate both sides: invalidate or remove the metadata pointer through the supported meta-store path, remove or deny the S3 object, and invalidate CloudFront for affected paths.

### SSG cache invalidation strategy

Prefer versioned prefixes for HTML/data outputs:

- Example: deploy under `ssg/<build-id>/...` and switch CloudFront behavior/origin path.

If using stable keys:

- Invalidate HTML keys (`/*` or targeted paths) on deploy.
- Do not invalidate immutable hashed assets.

### GitHub Pages publication posture

Production documentation at <https://facetheory.theorycloud.ai/> is release-gated. The `.github/workflows/pages.yml`
workflow deploys on every push to `main` and, automatically, right after each stable release publishes: release.yml
dispatches pages.yml with the exact tag (`workflow_dispatch` is the one event kind the built-in GITHUB_TOKEN may
create, so no PAT or other secret is involved), and the build checks out that tag rather than a mutable branch head.
The site therefore updates automatically whenever a stable release publishes — stamped with the release that just
shipped, never the previous one — and manual `workflow_dispatch` re-deploys are available for docs-only fixes
between releases. Every dispatch is ref-gated before any build work runs: only the `main` branch ref and stable
`vX.Y.Z` tag refs are accepted, so a dispatch from any other branch is refused instead of publishing that branch's
docs stamped with an unrelated release tag.

The Pages deploy job is the only job with `pages: write` and `id-token: write`, and both the build and deploy jobs
keep job-level guards so only `main` pushes and dispatches deploy; dispatch tag inputs are validated as stable
`vX.Y.Z` tags, and dispatch refs are validated to `main` or a stable tag, so prereleases never publish the site and
no arbitrary branch head can. Do not broaden the Pages environment's allowed refs without recording an explicit,
reviewed protected deployment posture for that environment.

### Strict CSP RC and stable release handoff

Use this checklist before promoting strict-CSP changes from release candidate to stable:

1. Release Please owns the RC and stable tags/releases; do not hand-create tags, GitHub Releases, changelogs, or assets.
2. Install the RC in the validating app from the immutable GitHub Release tarball, not a workspace link.
3. Ask Simulacrum validation to exercise the strict-CSP surface it owns, including:
   - an SSR strict route with explicit CSP header attachment
   - SSG sidecar routing through CloudFront/S3 for `/_facetheory/data/*`
   - ISR sidecar hydration through the Lambda/FaceTheory query-param URL
   - OAC form navigation policy behavior when CSP-protected HTML responses are involved
4. Capture evidence as RC validation, not as publication proof: exact RC version, PR/release URL, commands or browser
   route checks, observed headers/URLs, and whether app-local workarounds were removed.
5. Stable promotion criteria:
   - FaceTheory CI and local release checks are green
   - strict-CSP docs and examples match the implementation
   - Simulacrum or another authorized consumer has validated the RC from the release tarball if the release scope depends
     on deployed behavior
   - no docs claim AWS/customer deployment proof beyond the evidence captured
   - `main` is back-merged to `staging` after stable release per the normal release flow

Rollback:

- pin consumers to the previous FaceTheory release tarball, or remove the strict-CSP opt-in on affected routes.
- do not weaken OAC, expose direct Lambda Function URLs, or remove CSP headers as the framework rollback path.

### Release train watchpoints

FaceTheory follows the same single-lane release train as AppTheory and TableTheory:

1. feature or maintenance work merges to `staging`;
2. `staging` promotes to `premain`;
3. the generated `release-please--branches--premain` PR publishes the RC from `premain`;
4. `premain` promotes to `main`;
5. the generated `release-please--branches--main` PR publishes the stable release from `main`;
6. `main` returns to `staging` by an explicit back-merge PR.

The workflow guardrails are intentionally fail-closed:

- PRs into `premain` and `main` are release intent. If Release Please does not open the expected RC/stable PR, the postcondition scripts fail instead of silently skipping.
- Premain owns RC tags and releases. Main must never create or publish an RC tag: the publish gate binds the created tag to the version the released tree records and refuses an RC tag on `main` by that value. A release pull request's title, its label text and the shape of the version it advertises are not facts any gate reads.
- The lane verifies facts, never text. A merged Release Please PR is found by release-please's own label together with the version its merge commit records, through the REST pulls list — not by title through the search index, which is eventually consistent and answered nothing minutes after a merge. A recovery dispatch proves the version it publishes from the commit it releases from (`scripts/verify-release-source-version.sh`, before the build normalizes the workspace copy), and the push path proves it from the commit it releases. The code-owner approval is the release intent; nothing else about the PR decides it.
- The recovery lookup reads a bounded window: it walks the closed-pull-request list for the release branch newest-updated first (`per_page=100`, at most `max_pages=10`, i.e. the 1000 most-recently-updated closed pull requests, `sort=updated&direction=desc`) and stops at the first short page. If every page in the window comes back full, the window may not contain the merged release PR at all, so the lane **fails closed by name** ("the closed pull request window … is exhausted") instead of reporting that no merged release PR exists; re-run the lookup with a higher `--max-pages`. An ambiguity is also a refusal, not a guess: when more than one merged pull request carrying the release label records the requested `VERSION`, the lane refuses by name and lists every candidate PR number (FT3894-ADV-2/ADV-3). The same fail-closed rule covers what the lane cannot read: a labelled candidate whose merge commit is not in the checkout, or whose manifest or `VERSION` cannot be read at that commit, is refused by name rather than skipped, because a fact this lane cannot read is never read as absence (ADV-FT703-R0-F8).
- Gates run only for `staging` PRs, and only as a verification of the committed evidence record; nothing executes a gate on a release-branch pull request, a release-branch push or a release publication job.
- `promotion-hygiene` is the release-branch head check. Release Please opens its RC and stable PRs with the built-in token, which starts no `pull_request` workflow, so `prerelease-pr.yml` and `release-pr.yml` dispatch that check against the generated branch, hold the PR as a draft until its head is green, and mark it ready only after re-reading the head. That dispatch is an early, head-bound verdict, not the ruleset: GitHub counts a required status check only for a run from `push`, `pull_request`, `pull_request_review`, `pull_request_target`, `deployment` or `deployment_status`, so the ruleset is satisfied by the code-owner approval the promotion ruleset already requires. The submitted review runs the same `promotion-hygiene` context for the reviewed pull request (`pull_request_review: [submitted]` in `promotion-hygiene.yml`).
- Release workflows run hygiene/build/postcondition checks only and never automate the post-release `main` -> `staging` sync.

### Release tag identity (2026-10-17 RC incident)

The 5.0.0 RC cycle stalled because the publish path stopped preserving the release's tag identity. The
FACESEC45-M1 `release-publish-target-binding` step PATCHed the draft release's `target_commitish` without
re-asserting `tag_name`; GitHub replaced the draft tag name with its `untagged-<hex>` placeholder, and the final
`-F draft=false` PATCH then created that placeholder tag. The prerelease run reported success while no `v5.0.0-rc`
tag existed, and the stable Release PR gate then refused to open a 5.0.0 release PR because the RC never appeared
fully published.

The publish path now pins the tag identity end to end:

- every draft release PATCH (prerelease, stable, and existing-tag sites) re-asserts `tag_name=<intended tag>`
  alongside `target_commitish`/`draft`/`prerelease`;
- after the publish PATCH, `scripts/verify-published-release-tag.sh` re-reads the release by id and fails the job
  unless it is published (`draft == false`), its `tag_name` is exactly the intended tag, its `prerelease` flag
  matches the tag shape, and `refs/tags/<tag>` resolves (annotated tag objects dereferenced) to the verified
  source commit;
- `scripts/verify-release-publish-binding.sh` keeps these invariants, and the publish-target binding, in force for
  every publication site so a later edit cannot silently drop them.

`cleanup-failed-draft` still selects drafts only, so a failed postcondition on a release that did publish is
reported by the failing job and is not auto-cleaned.

Note: the bad 5.0.0 prerelease (release `415791926`) and the stray `untagged-fb5dc7816e2a84b46b74` tag are cleaned
up by the operator by hand. Release and tag cleanup is never automated for published releases; no workflow deletes
a published release.

### ISR lock contention diagnostics

Symptoms:

- Elevated `x-facetheory-isr: stale` or `x-facetheory-isr: wait-hit`.
- Any `x-facetheory-isr: stale-metadata-error` response, which indicates a metadata-store read or lease failure was degraded to stale HTML using a last-known pointer.

Checks:

- CloudWatch logs for request patterns and render durations (`renderMs`).
- `observability.onError` events with `ctx.phase === "isr-metadata"`; inspect `ctx.errorClass` and the associated `x-request-id` before treating the stale response as healthy.
- DynamoDB table hot partitions (if tenant+route concentrates traffic).
- Regeneration time vs lease duration:
  - If regeneration routinely exceeds the lease, you will see contention and repeated stale serving.

Mitigations (FaceTheory ISR options):

- Increase `leaseDurationMs`.
- Increase `regenerationWaitTimeoutMs` or switch `lockContentionPolicy` to `serve-stale`.
- Ensure the regeneration path does not block on external dependencies without timeouts.
