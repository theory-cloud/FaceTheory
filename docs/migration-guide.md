---
title: Migration Guide
---

# FaceTheory Migration Guide

This guide focuses on the supported migration paths into the current FaceTheory runtime contract and deployment model.

## When To Use This Guide

Use this guide when you are:

- replacing an ad hoc SSR handler with FaceTheory entrypoints
- introducing SSG or ISR into an SSR-only FaceTheory app
- updating AppTheory or TableTheory dependency pins
- moving a deployed stack or a generated project off the deprecated `nodejs20.x` Lambda runtime

## Versioned Migration Index

Use this index to find the migration path by release line. Release Please updates version markers automatically; do not hand-edit `x-release-please-version` comments when adding migration notes.

| From                                               | To                    | Migration path                                                                            | Notes                                                                                                                                    |
| -------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| App-local SSR glue                                 | Post-1.0 release line | [Migration 1](#migration-1-ad-hoc-handler-to-canonical-aws-entrypoint)                    | Move request translation into `createFaceApp()` and the Lambda/AppTheory entrypoints.                                                    |
| SSR-only FaceTheory apps                           | Post-1.0 release line | [Migration 2](#migration-2-ssr-only-routes-to-mixed-ssr-ssg-and-isr)                      | Reclassify routes into the three server `FaceMode` values before adding SPA navigation.                                                  |
| ISR routes without tenant partitioning             | Post-1.0 release line | [Migration 4](#migration-4-adopt-isr-tenant-fail-closed-defaults)                         | Tenant-varying cached HTML needs an explicit trusted `tenantKey` or `cacheKey`; otherwise use SSR.                                       |
| Inline hydration / raw head workarounds            | Post-1.0 release line | [Migration 7](#migration-7-move-legacy-inline-hydration-to-strict-csp-hydration-sidecars) | Strict no-inline routes move data, styles, and bootstraps to same-origin sidecars/assets.                                                |
| Svelte 4 adapter consumers                         | v4.0.0                | [Migration 8](#migration-8-svelte-4-to-svelte-5-v400)                                     | v4.0.0 requires Svelte `>=5.55.7`; Svelte 4 support is dropped and Stitch primitives are authored with runes.                            |
| Deprecated 3.x public surface                      | v4.0.0                | [Migration 9](#migration-9-v4-public-surface-curation)                                    | The root barrel is curated; `Headers` and `head.html` are removed; optional surfaces move to subpaths.                                   |
| Invalid 3.x Face contracts                         | v4.0.0                | [Migration 10](#migration-10-v4-face-contract-construction-errors)                        | ISR Faces must set `revalidateSeconds` and parameterized SSG Faces must set `generateStaticParams()` before `createFaceApp()`.           |
| `nodejs20.x` Lambda stacks                         | `nodejs24.x`          | [Migration 11](#migration-11-node-20-to-node-24-lambda-runtime)                           | Support-contract update, not a breaking API change: regenerate or edit the one runtime line and redeploy before the AWS creation cutoff. |
| Reference-stack deployments before resource naming | Next release line     | [Migration 12](#migration-12-adopt-the-resource-naming-contract-in-a-reference-stack)     | Buckets, the ISR table and CloudFront log destination are named by `theorycloud_resource_naming.v0.1`; the first deploy replaces them.   |
| SSG builds with an unsafe output directory         | Next release line     | [Migration 14](#migration-14-ssg-clean-builds-refuse-an-unsafe-output-directory)          | A clean SSG build refuses an empty, root, home, working-directory, ancestor, containing, symlinked or checkout-root `outDir`.            |

## Scope Guardrails

- Keep migration steps user-facing and task-oriented.
- Prefer published package exports and documented deployment conventions.
- Do not claim support for an unpinned AppTheory or TableTheory combination.
- Use the current package exports, examples, and deployment docs as the migration baseline for this repository.

## Migration 1: Ad Hoc Handler To Canonical AWS Entrypoint

Use this path when the current app still owns request translation or response shaping outside the FaceTheory runtime. It replaces custom handler glue with the documented FaceTheory entrypoints.

1. Inventory the current handler surface.
2. Move request routing into `createFaceApp({ faces })`.
3. Expose the app through one of the supported entrypoints:
   - `createLambdaUrlStreamingHandler({ app })`, or
   - AppTheory `createLambdaFunctionURLStreamingHandler(app)` plus `createAppTheoryFaceHandler({ app })`
4. Re-run local verification.

Validation:

```bash
cd ts
npm run typecheck
npm test
npm run example:streaming:serve
```

## Migration 2: SSR-Only Routes To Mixed SSR, SSG, And ISR

Use this migration when route freshness requirements have diverged and a single SSR-only mode is no longer the right fit. It helps reclassify routes before you change any deployment wiring.

1. Review each route and assign the correct `FaceMode`.
2. For build-time routes, switch to `mode: 'ssg'`.
3. For cacheable pages that need periodic regeneration, switch to `mode: 'isr'` and set `revalidateSeconds`.
4. Keep `mode: 'ssr'` for request-time or personalized pages.
5. For dynamic SSG routes, add `generateStaticParams()`.

Validation:

```bash
cd ts
npm run example:ssg:build
npm run example:ssg:serve
```

## Migration 3: Introduce Production ISR Safely

Use this path only after you are ready to provision and verify the storage and lease coordination that blocking ISR depends on. It treats ISR as an infrastructure-backed runtime mode, not a flag flip.

1. Provision HTML storage through `S3HtmlStore`.
2. Provision metadata and lease storage through `createTableTheoryIsrMetaStore({ config })` or another `IsrMetaStore`.
3. Configure `htmlPointerPrefix` intentionally.
4. Confirm cache headers and `x-facetheory-isr` states on a known route.

Validation:

```bash
curl -I https://<cloudfront-domain>/isr-demo
```

Expected:

- `x-facetheory-isr: miss|hit|wait-hit|stale`

## Migration 4: Adopt ISR Tenant Fail-Closed Defaults

Use this path when upgrading an app that already has ISR routes and request traffic may carry tenant boundary
headers such as `x-tenant-id` or `x-facetheory-tenant`. FaceTheory now fails closed before ISR metadata lookup or
HTML writes when those headers reach an ISR route without an explicit, trusted `isr.tenantKey`. A custom
`isr.cacheKey` alone no longer exempts a tenant-scoped route: FaceTheory composes a framework-owned,
privacy-preserving digest of the trusted tenant with the consumer's logical key, so existing tenant-scoped custom-key
cache identities change and repopulate after upgrade. This prevents tenant-varying HTML from silently sharing the
default ISR cache partition.

1. Classify every ISR route:
   - **Tenant-invariant** routes do not read tenant headers, auth headers, cookies, or other request-varying tenant
     state while rendering cached HTML.
   - **Tenant-varying** routes render different HTML for different tenants or request-scoped identities.
2. For tenant-invariant ISR, strip viewer-supplied tenant-like headers at the CloudFront/AppTheory boundary before
   the request reaches FaceTheory.
3. For tenant-varying pages that are personalized or permission-sensitive, prefer `mode: 'ssr'` unless the rendered
   HTML is safe to cache independently per tenant.
4. For tenant-varying ISR that is safe to cache, configure an explicit, trusted partition:
   - use `tenantKey: tenantKeyFromTrustedHeader('x-tenant-id')` only after CloudFront/AppTheory has stripped
     viewer-supplied values and injected trusted tenant context, and
   - add a custom `cacheKey` (for example one that delegates to `defaultIsrCacheKey`) when you need a richer logical
     partition. A custom `cacheKey` alone no longer exempts a tenant-scoped route: FaceTheory requires the trusted
     `tenantKey` and composes it into the effective custom-key identity.
5. Do not trust tenant identity from a raw viewer header. Treat tenant headers as deployment-internal context after
   the trusted boundary has normalized them.

Validation:

```bash
# tenant-invariant route: no tenant headers reach FaceTheory
curl -I https://<cloudfront-domain>/isr-demo

# explicit trusted partition: tenant A and tenant B must not share the same cached HTML
curl -I -H 'x-tenant-id: tenant-a' https://<cloudfront-domain>/tenant-isr-demo
curl -I -H 'x-tenant-id: tenant-b' https://<cloudfront-domain>/tenant-isr-demo
```

Expected:

- tenant-invariant ISR returns `x-facetheory-isr: miss` and then `hit` or `wait-hit` on repeat requests
- unpartitioned ISR with tenant boundary headers returns a deterministic `400` client error, raises
  `IsrTenantBoundaryError` on the observability hook, and does not write ISR metadata or HTML cache entries
- explicitly partitioned ISR keeps tenants separated and still reports normal `x-facetheory-isr` transitions

Rollback:

- switch affected tenant-varying routes back to `mode: 'ssr'`, or
- strip tenant-like headers for routes proven to be tenant-invariant before they reach FaceTheory.

## Migration 5: Align Upstream Dependency Pins

Use this cleanup when dependency installation drift is the main risk and runtime wiring is otherwise already in the supported shape. It restores the exact AppTheory and TableTheory combinations validated by this repo.

1. Replace floating installs with exact GitHub release tarballs.
2. Keep `ts/package.json` pins and overrides synchronized.
3. Update docs when pins change.

FaceTheory 5.1.1 moves the AppTheory pins to `v7.1.0`. That is a minor on the v7 line: the only commit its
changelog marks breaking is the `mcpfacade` refresh-reuse change, which FaceTheory does not use. There is no FaceTheory
API change. TableTheory stays at `v6.3.0` and `aws-cdk-lib` stays at `2.275.0`.

The modernization-wave pin move takes AppTheory to `v7.4.0` and TableTheory to `v6.5.1`, both immutable GitHub
releases. Resolve the current tags as `docs/UPSTREAM_RELEASE_PINS.md` describes instead of reading this paragraph as
the pin. FaceTheory's API does not change and no configuration key is removed, but three upstream facts reach
consumers: AppTheory raises its `@aws-sdk/*` floor from `^3.1164.0` to `^3.1169.0` and adds `@aws-sdk/client-ssm`, so
a lockfile pinned from that line moves with it; AppTheory's TypeScript package declares TableTheory `v6.5.0` while the
same tag's Go module requires `v6.5.0`, so the two now agree and the gap that `v7.3.1` carried is closed; and the CDK
package raises its exact `aws-cdk-lib` peer to `2.277.0`. Keep the
`@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override pointed at the resolved TableTheory tarball, as
`ts/package.json` does, so both resolve one TableTheory copy. `aws-cdk-lib` moves to `2.277.0`, and the reference infra
snapshots are regenerated because the bundled handler hash changes.

The release-wave pin move takes AppTheory to `v7.5.0` and TableTheory to `v6.5.3`, both immutable GitHub releases;
resolve the current tags as `docs/UPSTREAM_RELEASE_PINS.md` describes rather than reading this paragraph as the pin.
FaceTheory's API does not change and no configuration key is removed. Three upstream facts reach consumers: AppTheory
raises its `@aws-sdk/*` floor to `^3.1177.0`, which collapses the nested `@aws-sdk/*` copies the previous floor left in
lockfiles pinned from that line; the CDK package raises its exact `aws-cdk-lib` peer to `2.278.0`, which bundles
`minimatch` `11.0.9` (retiring this repository's `GHSA-g3hv-75wg-m249` exception) and changes no stack shape; and
AppTheory's TypeScript package and Go module now both name TableTheory `v6.5.3`, the release FaceTheory pins, so the
`overrides` block no longer changes the resolved version even though it is kept. `aws-cdk-lib` moves to `2.278.0`, and
the reference infra snapshots are regenerated because the bundled handler hash changes.

The next release-wave pin move takes AppTheory to `v7.6.0` and TableTheory to `v7.0.0`, both immutable GitHub releases;
resolve the current tags as `docs/UPSTREAM_RELEASE_PINS.md` describes rather than reading this paragraph as the pin.
TableTheory `v7.0.0` is a major, and its one breaking change is Go-only — a `time.Time` field named `CreatedAt` or
`UpdatedAt` no longer counts as a managed lifecycle timestamp unless it carries `theorydb:"created_at"` /
`theorydb:"updated_at"`. Nothing this repository owns is affected: there is no Go module here, TypeScript never inferred
a lifecycle role from a field name, and the FaceTheory ISR models declare only `pk`/`sk`/`ttl` roles, so the
`created_at` write-once rule adds no read to an ISR write. AppTheory's one breaking declaration change is the CDK
request-metric dimensions (`path` -> `route`, `status` -> `status_class`, `tenantId` removed, mirroring the emitted EMF
tuple), which this repository references nowhere. **FaceTheory's API does not change, no configuration key is removed,
and no source adaptation was needed.** `aws-cdk-lib` stays `2.278.0`, the Go floor stays `1.27.4`, and the local
`apptheory-local` runner follows the tag to `v7.6.0`. The reference infra snapshots are regenerated because the bundled
handler hash changes, and nothing else in either template moves.

The TableTheory pin then moves from `v7.0.0` to `v7.0.1`, a patch on the same line. Three fixes land and nothing is
removed: managed `created_at`/`updated_at` values are always written in UTC instead of following the writer's local
zone, a transaction's creation-time pre-reads run as one `BatchGetItem` per 100 keys inside the execute context
(the Go `ctx`, the TypeScript abort signal) with canonical-key matching and deduplication, and TableTheory's own
subtree-publish pins move. Neither fix is reachable from FaceTheory — there is no Go module here, the FaceTheory ISR
models declare only `pk`/`sk`/`ttl` roles so no managed lifecycle write happens, and FaceTheory issues no transactions
— and the `./facetheory`, `./lease` and `./release-state` subpaths are byte-identical between the two tags.
**FaceTheory's API does not change, no source adaptation was needed, and no workaround became redundant.** If your own
application stores a lifecycle timestamp through TableTheory on a non-UTC host, or relies on per-put read counts inside
a transaction, that behaviour is what changes for you.

The AppTheory pin then moves from `v7.6.0` to `v7.7.0`, a patch on the same line; resolve the current tags as
`docs/UPSTREAM_RELEASE_PINS.md` describes rather than reading this paragraph as the pin. Nothing the framework
publishes changes: the runtime's whole `dist` tree and all 78 `.d.ts` declarations are byte-identical between the two
tags, and the CDK package differs only in its JSII runtime-type version stamp and `.jsii` fingerprint. What does move
is internal to AppTheory — subtree-publish pins, a CI guard binding each publish stage to one account, TableTheory
`v7.0.1` in its Go, TypeScript, Python and CDK artifacts, and the regenerated CDK build output. For consumers, the
useful consequence is that AppTheory now declares TableTheory `v7.0.1` directly, so the documented
`@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override no longer changes the resolved version (keep it, as
`ts/package.json` does, so the single-path resolution stays explicit). **FaceTheory's API does not change, no source
adaptation was needed, and no configuration key is removed.** `aws-cdk-lib` stays `2.278.0`, the Go floor stays
`1.27.4`, the local `apptheory-local` runner follows the tag to `v7.7.0`, and the reference infra snapshots are
unchanged because the bundled runtime code is unchanged.

Validation:

```bash
cd ts
npm ci
npm run typecheck
npm test
```

## Migration 6: Replace App-Local OAC Form Workarounds

Use this path when an SSR control-plane page behind AppTheorySsrSite Lambda Function URL OAC has an app-local fetch
shim, disabled form, direct Lambda Function URL action, or temporary Function URL auth rollback because native browser
forms could not provide `x-amz-content-sha256`.

1. Keep the public form action on the same-origin CloudFront URL.
2. Route the mutating action path to Lambda/AppTheory with `ssrPathPatterns` when the deployment has an S3 or SSG/ISR
   origin path that could otherwise intercept the request.
3. Mark only supported URL-encoded forms with `data-facetheory-oac-form`.
4. Install `startAwsOacFormTransport()` from the Face's client bootstrap module.
5. Remove any direct Function URL form action or app-local transport workaround after the FaceTheory helper is verified.
6. Keep authentication, authorization, CSRF, idempotency, and business validation in the application layer; the
   `x-amz-content-sha256` value is only AWS signing plumbing.
7. Leave browser-generated multipart uploads out of this migration unless a separately scoped transport constructs and
   hashes the exact multipart bytes.

Validation:

```bash
cd ts
npx tsx test/unit/oac-form.test.ts
```

Deployed verification:

```bash
curl -I https://<cloudfront-domain>/control/items/new
```

Then submit the marked form in a browser through the CloudFront URL and confirm:

- the request reaches the AppTheory/FaceTheory Lambda instead of failing with `InvalidSignatureException`
- the request includes `x-amz-content-sha256` and `content-type: application/x-www-form-urlencoded;charset=UTF-8`
- unsupported marked encodings fail closed before sending
- Lambda Function URL auth remains `AWS_IAM` behind CloudFront OAC

Rollback:

- remove the `data-facetheory-oac-form` marker or the bootstrap call to return to native browser behavior while the app
  remains pinned to the previous known-good FaceTheory release tarball, or
- temporarily disable the affected mutating form in the consuming app.

Do not make `ssrUrlAuthType: NONE` a durable rollback. If an operator explicitly authorizes it to recover a broken
deployment, record an owner, expiration date, and restoration plan back to `AWS_IAM` + OAC.

## Migration 7: Move Legacy Inline Hydration To Strict CSP Hydration Sidecars

Use this path when a route currently relies on inline `__FACETHEORY_DATA__`, inline style output, or raw head HTML and
now needs to satisfy a strict no-inline CSP.

1. Classify the route's policy:
   - **Nonce-compatible SSR** can keep FaceTheory-owned inline hydration/styles only when each request receives a
     unique `FaceRequest.cspNonce` and the response CSP header carries the matching nonce.
   - **Strict no-inline** must set `csp: { inlineScripts: false, inlineStyles: false, rawHead: false }` and move scripts,
     CSS, and hydration data to same-origin external resources.
2. Pick the sidecar owner by delivery mode:
   - **SSR framework-owned sidecars**: keep `viteHydrationForEntry(manifest, entry, data)` in the Face and configure
     `createFaceApp({ ssrHydrationSidecars: { htmlStore, signingSecret } })`. FaceTheory stores the exact render-time
     payload once, emits a `/_facetheory/ssr-data/...` URL, and serves it through the same FaceApp handler without
     re-running `load()` or `render()`.
   - **Caller-managed external sidecars**: replace the inline hydration with
     `externalHydrationForEntry(manifest, entry, data, { dataUrl })` only when the application owns that same-origin
     JSON route or object and can serve the exact payload used for the HTML render.
   - **SSG sidecars**: let the SSG build write static strict hydration JSON under `/_facetheory/data/*` and route that
     prefix to S3 beside the generated HTML.
   - **ISR sidecars**: rely on the ISR runtime to pair strict hydration data with the cached HTML and metadata. Do not
     route ISR hydration through the SSR `/_facetheory/ssr-data/*` prefix.
3. Route the sidecar URL from the same origin as the page:
   - `/_facetheory/data/*` is the static SSG sidecar namespace and should route to S3/CloudFront static delivery.
   - `/_facetheory/ssr-data/*` is the framework-owned SSR runtime sidecar namespace and must route to the same
     Lambda/FaceApp handler as the SSR HTML.
   - Caller-managed URLs should use a distinct application-owned prefix and must not recompute request-dependent
     hydration on a later sidecar request.
4. Move CSS into the Vite client entry and emit assets with `viteAssetsForEntry(...)` instead of inline `<style>` tags.
5. Replace raw head HTML and framework-specific head shortcuts with FaceTheory structured `headTags`.
6. For Svelte strict pages, avoid `<svelte:head>` raw SSR output and component `<style>` fallback output; use external
   CSS imported by the client entry.
7. For React streaming strict pages, use `styleStrategy: "all-ready"` and avoid Emotion/AntD inline style extraction on
   routes with `inlineStyles:false`.
8. In the client bootstrap, import `loadFaceHydrationData()` from `@theory-cloud/facetheory/client` and call it before
   hydrating. If the route uses SPA-style navigation, export `hydrateFaceNavigation(context)` and confirm
   `startFaceNavigation()` loads external hydration data before it mutates the current document.

Validation:

```bash
cd ts
npm run example:vite:svelte:strict-csp:build
node --import tsx test/unit/strict-csp-harness.test.ts
node --import tsx test/unit/vite-strict-csp-svelte-example.test.ts
```

Deployed verification:

- request the HTML document and confirm the CSP header is attached explicitly
- confirm the HTML contains `<link rel="facetheory-hydration" ...>` rather than `__FACETHEORY_DATA__`
- fetch the referenced hydration sidecar through the same CloudFront origin and confirm it is same-origin JSON:
  `/_facetheory/data/*` should reach S3 for SSG output, and `/_facetheory/ssr-data/*` should reach the same
  Lambda/FaceApp handler for SSR runtime sidecars
- confirm external module, CSS, and asset URLs are routed through the documented S3/Lambda behavior split
- run a browser hydration smoke and check for hydration warnings or strict-CSP console errors

Rollback:

- keep the previous FaceTheory release tarball available until strict-CSP output is verified in the consuming app
- if a route cannot yet remove inline styles or inline hydration, leave it on the nonce-compatible SSR path and do not
  claim it is strict no-inline
- do not weaken the deployment CSP or publish a strict-CSP release claim without matching runtime, RC, and deployment
  evidence

## Migration 8: Svelte 4 To Svelte 5 (v4.0.0)

Use this path when upgrading a Svelte consumer from a FaceTheory 3.x line to v4.0.0. **v4.0.0 is a breaking release for the Svelte adapter: it requires Svelte `>=5.55.7` and drops Svelte 4 support.** The peer range moved from `>=4 <5.46.0 || >=5.55.7` to `>=5.55.7`. FaceTheory's bundled Stitch Svelte primitives (`stitch-shell`, `stitch-admin`, `stitch-hosted-auth`, `responsive-primitives`) are authored with Svelte 5 runes and no longer contain legacy `export let`, `$:`, `<slot>`, `$$slots`, `$$restProps`, or `on:` directives.

1. Upgrade the app's Svelte peer to `>=5.55.7`:

   ```bash
   npm install svelte@^5.55.7
   ```

   The excluded `5.46.0`–`5.55.6` band and Svelte 4 are unsupported because they are not validated for deterministic Svelte SSR/hydration; `facetheory doctor` fails closed with a floor message if the installed Svelte is below `5.55.7`.

2. Migrate your own Svelte components to runes (`$props`/`$state`/`$derived`, snippets and `{@render}` in place of `<slot>`, and `onclick=`-style event attributes). Svelte 5 compiles your components; FaceTheory renders them through `svelte/server`. Components that still use legacy syntax compile under Svelte 5's compatibility mode, but new authoring should use runes.

3. **Named-slot authoring change.** If a template fills a migrated FaceTheory Stitch primitive's named slot (for example the Stitch `Shell`/`Topbar`/`PageFrame` slots), migrate legacy `slot="name"` fills and `<svelte:fragment slot="name">` blocks to Svelte 5 snippets such as `{#snippet name()}…{/snippet}`. Legacy named-slot fills do not bind to the migrated runes snippet props and can silently drop that content. FaceTheory's internal Svelte SSR fixtures baseline the migration against the locked compiler/output shape; they are not a general proof that legacy and runes compilers emit byte-identical marker bytes. Any visible HTML change or intentional compiler-marker drift is recorded in the release notes when the fixture baseline moves.

4. Re-run local verification and rebuild the Svelte example:

   ```bash
   cd ts
   npm run check
   npm run example:vite:svelte:build
   ```

The `.render()` synchronous "bring-your-own-HTML" input to `createSvelteFace` (the `SvelteLegacySSRComponent` shape) is unchanged; only the Svelte 4 compiled-component path and its `svelte/server` deprecation-error fallback were removed.

## Migration 9: v4 Public Surface Curation

Use this path when upgrading a 3.x consumer that imported optional helpers or internal utilities from the root
`@theory-cloud/facetheory` barrel. v4 curates the root barrel to the core runtime contract and keeps optional surfaces
reachable through documented package subpaths.

1. Replace root imports for optional surfaces with their subpaths:
   - SPA navigation helpers: `@theory-cloud/facetheory/spa`
   - OAC mutating-form transport helpers: `@theory-cloud/facetheory/oac-form`
   - control-plane presets: `@theory-cloud/facetheory/control-plane`
   - navigation-pending UI helpers: `@theory-cloud/facetheory/navigation-pending`
   - adapter strict-CSP guards for adapter authors: `@theory-cloud/facetheory/adapter-csp`
2. Stop importing internal routing and request-normalization helpers from the root barrel. The removed internal router
   names are `Router`, `RouterOptions`, `RouteMatch`, `RoutePatternConflict`, `normalizeTrailingSlashPolicy`,
   `stripNonRootTrailingSlashes`, `canonicalizePathForTrailingSlashPolicy`,
   `redirectPathForTrailingSlashPolicy`, and `routePatternConflict`. The removed request-normalization helpers are
   `normalizePath`, `trimLeadingSlashes`, `trimTrailingSlashes`, `trimOuterSlashes`, `canonicalizeHeaders`,
   `parseQueryString`, `cloneQuery`, `parseCookiesFromHeaders`, and `cloneCookies`. Applications should pass normal
   `FaceModule` routes and let `createFaceApp()` / the Lambda or AppTheory entrypoint normalize requests.
3. Stop importing low-level head serialization helpers from the root barrel. Use structured `headTags`, helper
   constructors such as `titleTag()`, `metaTag()`, `canonical()`, and `jsonLd()`, and the full `renderFaceHead()`
   primitive when a test needs to inspect final head HTML.
4. Stop importing `prepareUIIntegrations` from the package root. It was reachable through the old `export *` barrel but
   is internal-only adapter-pipeline plumbing; v4 keeps that direct import inside FaceTheory and does not expose it as a
   consumer package API.
5. Replace the deprecated `Headers` type alias with `FaceHeaders`. The browser `Headers` class remains available from
   the DOM runtime; FaceTheory's canonical request/response header map is only `FaceHeaders`.
6. Replace `head.html` with the supported head channels:
   - use `head: { title }` for the document title
   - use structured `headTags` for meta/link/script/style/raw declarations
   - use `styleTags` for adapter or integration style output
7. Review any duplicate keyless head tags. v4 de-dupes keyless meta/link/script/style tags by their rendered
   structure, so identical duplicates collapse while distinct JSON-LD blocks remain distinct.
8. Remove any runtime import of control-plane guardrail scanners. The guardrail scanner is repository build/test
   tooling and is no longer shipped as runtime API.
9. Remove imports of `FaceContractWarningCode` and `FaceContractWarningLogRecord`. v4 no longer emits
   `facetheory.app.contract.warning`; invalid Face contracts throw during `createFaceApp()` instead.

Validation:

```bash
cd ts
npm run typecheck
```

Rollback:

- keep the previous pinned 3.x FaceTheory release tarball until all root imports have been migrated
- do not add app-local re-export barrels that recreate the removed internal surface; they reintroduce the drift the v4
  curation removes

## Migration 10: v4 Face Contract Construction Errors

Use this path when upgrading a 3.x app that relied on construction-time Face contract warnings. v4 makes those
contracts fail-fast so an invalid render-mode declaration cannot reach deployment.

1. Add `revalidateSeconds` to every `mode: 'isr'` Face. Choose a route-specific TTL that matches the rendered HTML's
   freshness promise, or change the Face to `mode: 'ssr'` when it must render on every request.
2. Add `generateStaticParams()` to every parameterized `mode: 'ssg'` Face. The function must enumerate every static
   params object the build should emit.
3. If a parameterized route cannot be enumerated at build time, change it to `mode: 'ssr'` for per-request rendering or
   `mode: 'isr'` with an explicit `revalidateSeconds` value when blocking regeneration is safe.
4. Remove observability handling for `facetheory.app.contract.warning`, `FaceContractWarningCode`, and
   `FaceContractWarningLogRecord`. These names/events were v3 warning scaffolding; v4 reports the affected route in the
   thrown `createFaceApp()` error message.
5. If your log sink was typed against a v3 union that included `FaceContractWarningLogRecord`, replace that import with
   `FaceAppLogRecord` (or a host-owned wider record type) and delete the `facetheory.app.contract.warning` switch case.
   FaceTheory will only call the sink with request-completed or stream-error records in v4.

Validation:

```bash
cd ts
npm run typecheck
npm test
```

Rollback:

- keep the previous pinned 3.x FaceTheory release tarball until every Face satisfies the v4 contract
- do not suppress construction errors in app-local factories; changing a mode or adding the missing contract field is
  the migration

## Migration 11: Node 20 To Node 24 Lambda Runtime

Use this path when a deployed stack or a generated project still declares the `nodejs20.x` Lambda runtime. This is a
support-contract update rather than a breaking API migration: no FaceTheory import, Face mode, or render contract
changes, so the release that carries it is a non-breaking `feat(...)` rather than a `feat!:`.

Nothing is retroactively fixed. The reference stacks and the `facetheory create` scaffold now emit `nodejs24.x`, but a
project that was already generated, and a stack that was already deployed, keep whatever runtime their own
`infra/stack.ts` declares until an operator changes it.

1. Regenerate the generated project's `infra/stack.ts` from the current scaffold, or edit the single `runtime:` line in
   place:

   ```ts
   runtime: lambda.Runtime.NODEJS_24_X,
   ```

2. Redeploy the stack.
3. Confirm the deployed function reports `nodejs24.x`.

Two AWS deadlines matter, and they are not the same date:

- **2027-02-01 - new stacks are blocked.** AWS disables _creation_ of `nodejs20.x` functions. Updating an existing
  function in place still works before this date, but a new stack, a new region, or a disaster-recovery rebuild cannot
  be created on `nodejs20.x` at all. Treat this as the real deadline.
- **2027-03-03 - updates stop.** AWS stops `nodejs20.x` _updates_ entirely. An in-place `cdk deploy` that only changes
  the runtime works until this date and not after it.

The `nodejs20.x` deprecation date itself was 2026-04-30, which is why CDK already emits a synth-time warning for any
stack that still declares it. `scripts/verify-lambda-runtime-deprecations.sh` turns that warning into a gate failure for
the surfaces this repository owns.

Validation:

```bash
cd <app>
npx cdk diff   # the SsrFunction runtime change should be the only Lambda change
npx cdk deploy
```

Rollback:

- reverting the one `runtime:` line still deploys in place until 2027-03-03, but it does not restore the ability to
  create a new `nodejs20.x` stack after 2027-02-01, so a rollback here is short-term only

## Migration 12: Adopt The Resource Naming Contract In A Reference Stack

The reference stacks (`infra/apptheory-ssr-site`, `infra/apptheory-ssg-isr-site`) now bind AppTheory's
`theorycloud_resource_naming.v0.1` contract, so every resource they create is named from stage config and those names
are reviewable in a template diff. FaceTheory derives every name through that contract and adds no naming rule of its
own. Cross-site uniqueness **within one account** is governed by the Factory resource-naming contract — [the separator
finding, `docs/155`](https://github.com/theory-cloud/factory/blob/staging/docs/155-resource-naming-separator-ambiguity-scoped-need-2026-11-25.md)
and [the contract,
`contracts/resource-naming`](https://github.com/theory-cloud/factory/blob/staging/contracts/resource-naming/v0.1/README.md)
— and is **not** guaranteed by FaceTheory today. Two classes stay open, both at the contract level: the
[separator ambiguity](/features/resource-naming/#known-limit-the-separator-is-ambiguous) and
[a shortened name that equals a valid name](/features/resource-naming/#known-limit-a-shortened-name-can-equal-a-valid-name).
Until that contract lands, compare the complete derived name set of two sites —
[both reference stacks ship the list](/features/resource-naming/#check-two-sites-before-they-share-an-account) —
before they share an account. That list assumes a config that synthesizes and does not validate one, so run
`cdk synth` (or construct the stack) on each config first: a legacy edit the stack refuses still produces a list, and an
empty comparison from such a config is not an all-clear. The framework API is unchanged; the deployed resource names are
not. The resource-by-resource table, the exact derived names and the upgrade consequences live in
[Resource Naming](/features/resource-naming/).

Before you deploy:

1. Set `account` in the stack's `src/stage-config.ts` to your twelve-digit account id. The committed value is a
   placeholder, and the stack is environment-bound because the standard logging profile can only prove the CloudFront
   log delivery lives in `us-east-1`.
2. Bootstrap that account and region if you have not already: the template now names the CDK asset bucket literally.
3. Copy out anything the deploy would delete. The upgrade removes the CloudFront access-log bucket and replaces the
   site buckets, and CloudFormation empties each removed bucket before deleting it. S3 access logs already written are
   historical records; anything an operator put in a site bucket is not regenerable at all. The exact logical IDs the
   change set removes are listed under
   [the stop condition](/features/resource-naming/#stop-keep-path-b-when-a-site-bucket-holds-objects-these-stacks-did-not-write).

```bash
cd infra/apptheory-ssg-isr-site
npm ci
npm run test
npx cdk diff      # expect: replace both buckets + the ISR table, remove the access-log bucket
npx cdk deploy
```

If nothing may be replaced — for example a bucket that holds objects the stacks did not put there — move the config to
the legacy naming and logging profiles first. That keeps every physical resource name **and** every CloudFormation
logical ID the deployment already owns, so `cdk diff` shows an in-place update and deletes nothing; the buckets take
`generated` entries (a `pins` entry for one is refused, because naming a CloudFormation-generated bucket replaces it),
and the stack exports `AccessLogsBucketName` instead of `AccessLogGroupName`. Both paths, with the exact
`pins`/`generated` entries, are in
[Resource Naming](/features/resource-naming/#upgrading-an-existing-deployment).

That legacy profile is where such a deployment **stays** until the objects are dealt with. Cutting over later deletes
the site buckets and their auto-delete custom resources, so do it only after copying those objects out **and** placing
them where the derived stack will not prune or overwrite them: the immutable `assets/` deployment prunes its prefix, so
an object put back at the same key under `assets/` is deleted at the next deployment whatever its key, and the
hydration-data prefix `_facetheory/data/` prunes for the same reason. Operator objects belong under a prefix of your own
that no deployment targets, or in a bucket these stacks do not manage — see
[where a restored object survives the deploy](/features/resource-naming/#where-a-restored-object-survives-the-deploy)
and [the stop condition](/features/resource-naming/#stop-keep-path-b-when-a-site-bucket-holds-objects-these-stacks-did-not-write).
If an object has no such destination, staying on the legacy profiles is the answer. A maintenance window does not make
the cutover lossless; it only chooses when the deletion happens.

Validation:

- `npm run test` in each affected stack asserts the derived names, the contract posture, that the two reference sites
  derive disjoint names in one account, that the complete derived name set the guide tells you to compare is exactly the
  set the synthesized template sets, that the separator ambiguity and the shortened-name collision are still the
  documented limits, that the legacy profile synthesizes the pre-contract template — logical IDs included — as a
  committed snapshot, and that the cutover's removed buckets and auto-delete resources are exactly the ones the guide
  lists.
- `npx cdk diff` is the review artefact: the resource names above should be the only physical-name changes.

## Migration 13: Node 22 Runtime Support Deprecation

Node.js 22 is deprecated as a FaceTheory runtime against its upstream end of life. This is a support-contract change, not
an API change and not a breaking change today: no import, Face mode, render contract, head primitive or style path
changes, and nothing is required of a consumer on 22 right now.

**Everything about Node status is [Runtime Support](/runtimes/support/)'s**: which lines are supported, tested and
deprecated, the `engines.node` floor each release line declares, the schedule, and which release carries each row. This
entry deliberately does not repeat any of it; it covers only what you do.

What to do now:

1. Nothing, if you are on Node 22 and it deploys: keep shipping. Re-read this entry when the floor-raise major is
   published.
2. New projects and new work: read `engines.node` out of the FaceTheory release you have installed, and pick a line that
   release verifies — [Runtime Support](/runtimes/support/) tables the floor and the verified lines per release line. Do
   not read either off this repository: a release you pinned predates any row added after it.
3. If you pin Node in CI or in a container image, add the line you intend to move to once the release you install
   carries it, ahead of the floor raise, so the move is one line when it lands.

When the floor raise ships, the migration is:

1. Move the local/CI Node major, then reinstall:

   ```bash
   nvm install 24 && nvm use 24
   rm -rf node_modules && npm ci
   ```

2. Re-run the app's gates (`cd ts && npm run check` here, or the consuming app's equivalent) and render one
   representative Face per mode, checking the browser console for hydration warnings.
3. Keep the previous pinned GitHub Release tarball until the new one is verified; the render contract does not change,
   so a rollback is a version pin, not a code change.

Two deadlines are separate and easy to conflate:

- **The package deadline is [Runtime Support](/runtimes/support/)'s.** It says which Node majors FaceTheory installs
  and renders on, and when the floor moves.
- **The Lambda runtime your stack declares** (`nodejs22.x`, `nodejs24.x`) follows AWS's own deprecation schedule, tracked
  in [Migration 11](#migration-11-node-20-to-node-24-lambda-runtime). A function can be on a supported managed runtime
  while the package floor, or the reverse, moves on a different date.

Validation:

```bash
node --version            # the line you are on
npx --package <pinned Facetheory release tarball> facetheory doctor
```

`facetheory doctor` reads the Node floor from the installed package's `engines.node` and reports a mismatch before a
deploy does.

Rollback:

- stay on the prior pinned tarball and Node 22 until the floor-raise major is verified against your Faces; the floor does
  not move under an existing pin.

## Migration 14: SSG Clean Builds Refuse An Unsafe Output Directory

`buildSsgSite()` deletes its output directory recursively before a clean build. It now refuses, before deleting anything, an `outDir` that is empty, the filesystem root, the home directory, the process working directory, an ancestor of the working directory, a Git checkout root, a directory that contains the home directory or the process working directory, a directory that contains a Git checkout (including a checkout nested below the destination), a symlink, or an existing non-directory path, and rejects with `SsgUnsafeOutDirError`. The repository CLI (`npm run ssg -- --out <dir>`) reports the refusal and exits non-zero.

Two ambiguous conditions are refused rather than guessed at, because neither is evidence that the destination is bounded: an `HOME` that resolves to an empty value (`HOME=`), and a `.git` entry the build cannot inspect — an unreadable directory, as opposed to an `ENOENT`/`ENOTDIR` absence. An unset `HOME` is unaffected: the platform reports the account home, and that home is protected alongside the configured one.

What to do:

1. Point `outDir` (or `--out`) at a dedicated build directory — `./dist-static`, `./dist`, or an equivalent sibling of your source tree. The destination must not contain your home directory, and it must not contain a Git checkout: a clean build refuses both, because deleting the destination would delete them too.
2. If CI computes the output directory from a variable, make sure it cannot expand to an empty value: an empty `outDir` previously resolved to the working directory and deleted it, and it is now refused.
3. If CI runs the build with an empty `HOME`, export the real home (or leave `HOME` unset) instead of emptying it: an empty `HOME` is refused.
4. If a build destination legitimately holds a nested checkout, move that checkout out of the build tree instead of pointing `outDir` at the tree that contains it.
5. Rendering, the manifest, incremental mode, trailing-slash policy, and every other SSG behaviour are unchanged. Only an output directory a clean build must not delete is rejected, and an incremental build never deletes.

Validation:

```bash
cd ts
npm run example:ssg:build     # a bounded output directory still builds
npm run ssg -- --entry ./examples/ssg-basic/faces.ts --out .
```

The second command is expected to exit non-zero with `the process working directory cannot be an SSG output directory` instead of clearing the repository.

Rollback:

- pass a bounded output directory and rebuild; no recorded state or asset changes, because the refusal happens before the first byte is written.

## Rollback Notes

- Keep the prior handler or deployable artifact available until the new path is verified.
- If ISR rollout introduces instability, revert affected routes to `mode: 'ssr'` while storage or lease settings are corrected.
- Keep environment-specific rollback commands in the operator runbooks that own the deployed stack.
