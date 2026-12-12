---
title: API Reference
---

# FaceTheory API Reference

This reference summarizes the supported package exports, runtime contracts, and deployment-facing conventions that back the canonical FaceTheory docs set.

## Overview

Package:

- `@theory-cloud/facetheory` from the versioned GitHub release asset shown below

Runtime:

- Node.js `>=22`. Which lines are tested, which is deprecated, and which release carries each row is [Runtime Support](/runtimes/support/); this page does not restate that matrix, and the `v5.2.0` asset installed below predates the newest row it lists.

Primary package exports are defined in `ts/package.json`. The repository also includes a local SSG CLI entrypoint used by `npm run ssg`.

## Install

Install the exact release asset before wiring one of the adapter surfaces into your application:

```bash
export FACETHEORY_VERSION=6.0.0-rc # x-release-please-version
npm install --save-exact \
  "https://github.com/theory-cloud/FaceTheory/releases/download/v${FACETHEORY_VERSION}/theory-cloud-facetheory-${FACETHEORY_VERSION}.tgz"
```

Adapter peers:

- React routes require `react` and `react-dom`
- React + AntD/Emotion integrations additionally require `antd`, `@emotion/react`, `@emotion/cache`, and `@emotion/server`
- Vue routes require `vue` and `@vue/server-renderer`
- Svelte routes require `svelte` satisfying `>=5.55.7` (Svelte 4 support was dropped in v4.0.0)

## Package Export Map

Use this table as the public entrypoint map for package consumers. It reflects the exports declared in `ts/package.json` and the corresponding source modules.

| Export                                                  | Surface                        | Primary interfaces                                                                                                                                                                  |
| ------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@theory-cloud/facetheory`                              | Core runtime                   | `createFaceApp`, `defineFace`, `FaceApp`, Face/resource contracts, SSG, Lambda URL, ISR, strict-CSP, head, Vite, and hydration helpers.                                             |
| `@theory-cloud/facetheory/spa`                          | SPA client runtime             | `parseFaceNavigationSnapshot`, `fetchFaceNavigationSnapshot`, `applyFaceNavigationSnapshot`, `loadFaceNavigationModule`, `startFaceNavigation`, and `faceNavigationCspMarkupShape`. |
| `@theory-cloud/facetheory/oac-form`                     | OAC form transport             | `startAwsOacFormTransport`, `createAwsOacUrlEncodedFormPayload`, and URL-encoded form hashing helpers for AppTheory OAC deployments.                                                |
| `@theory-cloud/facetheory/navigation-pending`           | Navigation pending UI          | `startNavigationPending`, link classification, and pending-state helpers for same-document navigation.                                                                              |
| `@theory-cloud/facetheory/control-plane`                | Control-plane presets          | Host-owned control-plane contracts, section delivery presets, guard states, and boundary helpers.                                                                                   |
| `@theory-cloud/facetheory/responsive-primitives`        | Shared responsive primitives   | Framework-neutral responsive primitive contracts, link/button sanitizers, selection helpers, and CSS contracts.                                                                     |
| `@theory-cloud/facetheory/client`                       | Browser hydration helpers      | `loadFaceHydrationData`, inline/external hydration readers, fetch helper, and same-origin URL resolver.                                                                             |
| `@theory-cloud/facetheory/testing`                      | Consumer test helpers          | `buildFaceRequest`, `renderFace`, hydration-equivalence assertions, strict-CSP assertions, and fixture fetch helpers.                                                               |
| `@theory-cloud/facetheory/adapter-csp`                  | Adapter-author CSP guards      | `enforceAdapterStrictCspResult` and `enforceReactStrictCspStreamingOptions` for adapter implementations.                                                                            |
| `@theory-cloud/facetheory/dev`                          | Development helpers            | Vite middleware development helpers and dev-server wiring for local FaceTheory SSR loops.                                                                                           |
| `@theory-cloud/facetheory/aws-s3`                       | AWS SDK S3 adapter             | `createAwsSdkS3HtmlStoreClient` for S3-backed SSG/ISR HTML object reads and writes.                                                                                                 |
| `@theory-cloud/facetheory/apptheory`                    | AppTheory adapter              | `createAppTheoryFaceHandler`, `appTheoryContextToFaceRequest`, and `faceResponseToAppTheoryResponse`.                                                                               |
| `@theory-cloud/facetheory/stitch-tokens`                | Shared Stitch token utilities  | `StitchTokenSet`, `StitchCssVarOptions`, `stitchToCssVars`, and `stitchCssVarsToRootBlock`.                                                                                         |
| `@theory-cloud/facetheory/stitch-shell`                 | Shared Stitch shell contracts  | `NavItem`, `BreadcrumbNode`, `ResolvedNav`, `CalloutVariant`, and `resolveActiveNav`.                                                                                               |
| `@theory-cloud/facetheory/stitch-hosted-auth`           | Shared hosted-auth contracts   | Framework-neutral hosted-auth layout, flow-step, OTP, consent, and state-card contracts.                                                                                            |
| `@theory-cloud/facetheory/stitch-admin`                 | Shared Stitch admin contracts  | Dense-admin data contracts for tabs, filters, logs, status, authority, guard state, metadata, health, visibility, and explicit empty states.                                        |
| `@theory-cloud/facetheory/react`                        | React adapter                  | `renderReact`, `renderReactStream`, `createReactFace`, and `createReactStreamFace`.                                                                                                 |
| `@theory-cloud/facetheory/react/antd`                   | React Ant Design integration   | `createAntdIntegration`.                                                                                                                                                            |
| `@theory-cloud/facetheory/react/antd-emotion`           | React AntD token bridge        | `createAntdEmotionTokenIntegration`.                                                                                                                                                |
| `@theory-cloud/facetheory/react/emotion`                | React Emotion integration      | `createEmotionIntegration`.                                                                                                                                                         |
| `@theory-cloud/facetheory/react/stitch-tokens`          | React Stitch token bridge      | `stitchToAntdTheme` plus the shared `stitch-tokens` exports.                                                                                                                        |
| `@theory-cloud/facetheory/react/stitch-shell`           | React Stitch shell primitives  | `Shell`, `Sidebar`, `Topbar`, `BrandHeader`, page/section/panel/stat/callout primitives, and `resolveActiveNav`.                                                                    |
| `@theory-cloud/facetheory/react/stitch-hosted-auth`     | React hosted-auth primitives   | React `AuthPageLayout`, `AuthCard`, flow, passkey, OTP, consent, and auth-state primitives.                                                                                         |
| `@theory-cloud/facetheory/react/stitch-admin`           | React dense-admin primitives   | React data table, detail/form/status/destructive/tabs/filter/log, metadata, operator, health, visibility, wizard, package-source, and audit primitives.                             |
| `@theory-cloud/facetheory/react/responsive-primitives`  | React responsive primitives    | React `ChoiceCard`, selectable card grid, responsive links/buttons, and related a11y helpers.                                                                                       |
| `@theory-cloud/facetheory/vue`                          | Vue adapter                    | `renderVue`, `renderVueStream`, `createVueFace`, `createVueStreamFace`, and re-exported `h`.                                                                                        |
| `@theory-cloud/facetheory/vue/responsive-primitives`    | Vue responsive primitives      | Vue `ChoiceCard`, selectable card grid, responsive links/buttons, and related a11y helpers.                                                                                         |
| `@theory-cloud/facetheory/vue/stitch-shell`             | Vue Stitch shell primitives    | Vue `Shell`, `Sidebar`, `Topbar`, `BrandHeader`, page/section/panel/stat/callout primitives, and `resolveActiveNav`.                                                                |
| `@theory-cloud/facetheory/vue/stitch-hosted-auth`       | Vue hosted-auth primitives     | Vue `AuthPageLayout`, `AuthCard`, flow, passkey, OTP, consent, and auth-state primitives.                                                                                           |
| `@theory-cloud/facetheory/vue/stitch-admin`             | Vue dense-admin primitives     | Vue dense-admin, metadata, operator, health, visibility, wizard, package-source, and audit primitives.                                                                              |
| `@theory-cloud/facetheory/svelte`                       | Svelte adapter                 | `renderSvelte` and `createSvelteFace`.                                                                                                                                              |
| `@theory-cloud/facetheory/svelte/responsive-primitives` | Svelte responsive primitives   | Svelte `ChoiceCard`, selectable card grid, responsive links/buttons, and related a11y helpers.                                                                                      |
| `@theory-cloud/facetheory/svelte/stitch-shell`          | Svelte Stitch shell primitives | Svelte `Shell`, `Sidebar`, `Topbar`, `BrandHeader`, page/section/panel/stat/callout primitives, and `resolveActiveNav`.                                                             |
| `@theory-cloud/facetheory/svelte/stitch-hosted-auth`    | Svelte hosted-auth primitives  | Svelte `AuthPageLayout`, `AuthCard`, flow, passkey, OTP, consent, and auth-state primitives.                                                                                        |
| `@theory-cloud/facetheory/svelte/stitch-admin`          | Svelte dense-admin primitives  | Svelte dense-admin, metadata, operator, health, visibility, wizard, package-source, and audit primitives.                                                                           |
| `@theory-cloud/facetheory/tabletheory`                  | TableTheory ISR adapter        | `TableTheoryIsrMetaStoreAdapter` and `createTableTheoryIsrMetaStore`.                                                                                                               |

The shared Stitch foundation lives under the framework-neutral `stitch-tokens`, `stitch-shell`, `stitch-hosted-auth`, and `stitch-admin` subpaths so React, Vue, and Svelte applications can consume the same token, navigation, hosted-auth, and dense-admin contracts. Responsive primitives also ship through shared, React, Vue, and Svelte subpaths so each adapter consumes the same conceptual surface without falling back to React-only wrappers.

The root `@theory-cloud/facetheory` barrel is curated to the core runtime contract. Optional browser helpers and product surfaces use their documented subpaths: import SPA navigation from `/spa`, OAC form transport from `/oac-form`, navigation-pending UI from `/navigation-pending`, control-plane presets from `/control-plane`, and adapter strict-CSP helpers from `/adapter-csp`. The control-plane guardrail source scanner is build/test tooling, not a runtime package export.

v4.0.0 also removes the old root re-export of internal router and request-normalization helpers. Do not import
`Router`, `RouterOptions`, `RouteMatch`, `RoutePatternConflict`, `normalizeTrailingSlashPolicy`,
`stripNonRootTrailingSlashes`, `canonicalizePathForTrailingSlashPolicy`, `redirectPathForTrailingSlashPolicy`,
`routePatternConflict`, `normalizePath`, `trimLeadingSlashes`, `trimTrailingSlashes`, `trimOuterSlashes`,
`canonicalizeHeaders`, `parseQueryString`, `cloneQuery`, `parseCookiesFromHeaders`, or `cloneCookies` from the package
root; use normal `FaceModule` routes and the framework entrypoints instead. `prepareUIIntegrations` was also reachable
through the old root barrel, but it is internal-only adapter-pipeline plumbing and is not a consumer package API.

The root HTML helpers (`escapeHTML`, `escapeJsonForHtml`, `safeJson`, `renderAttributes`, `renderHTMLDocument`, and
`streamHTMLDocument`) remain public because resource handlers, tests, and custom AWS entrypoints sometimes need the same
escaping and document assembly primitives FaceTheory uses internally. They are not a second rendering pipeline: Faces
should still return structured `FaceRenderResult` data and let `createFaceApp()` assemble deterministic head, style, CSP,
and hydration output. FaceTheory does not export an `html`/`htmlStream` template helper; adding one would be a separate
public API proposal with its own determinism review.

Operator visibility contracts in `@theory-cloud/facetheory/stitch-admin` are framework-neutral data shapes for guarded operator dashboards. They describe caller-supplied authorization state, authority/provenance/confidence/staleness/correlation metadata, health rows, entity × dimension visibility matrix rows/cells, and explicit empty states. Keep timestamps, age labels, confidence labels, staleness copy, and correlation IDs stable in `load()` or serialized hydration data; do not compute freshness or derive correlation from ambient time, browser/session state, or lookups during render.

## Operator Visibility Dashboard Boundary

The operator visibility surface is presentational. It renders stable state supplied by the host; it is not an auth provider, cache-invalidation service, or release-control-plane business-logic package.

Host-owned inputs:

- `OperatorGuardStatus` values derived before render by AppTheory middleware, an Autheory integration, or another request-authorized service. FaceTheory components display the resulting authorized, unauthorized, loading, or error state without importing Autheory validators or reading provider sessions.
- `OperatorVisibilityMetadata`, `OperatorHealthRow`, `VisibilityMatrixRow`, and `VisibilityMatrixCell` values loaded through `FaceModule.load()` or serialized hydration data. Provenance, confidence, staleness, correlation, health, and visibility labels are caller-supplied strings and timestamps.
- `OperatorCorrelationMetadata` values when operators need a normalized support/debug identifier. Set `correlationId` to the ID operators should see/copy, and optionally include `correlationSource`, `trigger`, and distinct `requestId` values from AppTheory envelopes, EventBridge payloads, DynamoDB Streams records, or other upstream workload metadata.
- `OperatorEmptyStateConfig` values that use `placeholderDataPolicy: "no-production-like-data"` when a screen would otherwise be empty, filtered, unauthorized, or waiting on upstream evidence.

Example correlation mappings:

```ts
const eventBridgeMetadata = {
  correlation: {
    correlationId: envelope.correlation_id,
    correlationSource: envelope.correlation_source,
    trigger: "eventbridge",
    requestId: envelope.request_id,
  },
};

const dynamoStreamMetadata = {
  correlation: {
    correlationId: streamRecord.eventID,
    correlationSource: "dynamodb.event_id",
    trigger: "dynamodb_stream",
    requestId: lambdaRequestId,
  },
};
```

Render-mode guidance:

- SSR is the default for request-authorized operator dashboards because each request can derive fresh guard, role, tenant, and visibility state.
- A deterministic SPA shell is acceptable when the first paint is stable and any client refresh starts from serialized hydration data.
- SSG is only for static documentation, training, or non-authorized snapshots; do not use it for live auth-varying operator visibility.
- ISR requires safe partitioning. If HTML varies by user, role, tenant, cookie, locale, environment, or visibility source, encode that variance in explicit `tenantKey` (plus a custom `cacheKey` when a richer logical partition is needed) or keep the route on SSR. Requests carrying known tenant boundary headers fail closed with a `400` client error (`IsrTenantBoundaryError`) unless an explicit, trusted `tenantKey` is configured; a custom `cacheKey` alone does not exempt a tenant-scoped route.

## Core Runtime Contracts

These contracts shape every adapter and delivery mode. If you change one of these interfaces, update the canonical docs in the same change.

| Interface           | Purpose                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FaceModule<TData>` | Route definition                     | Uses `route`, `mode`, optional `load`, optional `generateStaticParams`, optional `revalidateSeconds`, and `render`. `load` returns `TData` and `render(ctx, data)` receives that same type; `defineFace()` infers it from the loader. `createFaceApp()` rejects empty routes, non-function `render`, modes outside `ssr`, `ssg`, or `isr`, ISR Faces without `revalidateSeconds`, and parameterized SSG Faces without `generateStaticParams()`. SSG params must resolve to normal route segments; dot-segments such as `.` and `..` are rejected. |
| `FaceResourceRoute` | Raw resource route                   | Uses `route` and `handle`. The handler receives the same normalized `FaceContext` route params/proxy/request shape as a Face and returns a raw `FaceResponse` directly. Resource routes do not declare a `mode` and are not document-rendered.                                                                                                                                                                                                                                                                                                    |
| `FaceMode`          | Rendering mode                       | One of `ssr`, `ssg`, or `isr`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `FaceHeaders`       | Normalized HTTP headers              | Canonical FaceTheory header map: `Record<string, string[]>`. Import `FaceHeaders` for request/response header shapes; the legacy `Headers` alias was removed in v4.0.0.                                                                                                                                                                                                                                                                                                                                                                           |
| `FaceRequest`       | Normalized request input             | Supports `FaceHeaders`, cookies, query, body, base64 marker, and optional `cspNonce`.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `FaceResponse`      | Runtime response                     | Includes normalized `FaceHeaders`, cookies array, status, body, and `isBase64`. Resource helpers return this shape directly for JSON/text/empty/method-not-allowed routes.                                                                                                                                                                                                                                                                                                                                                                        |
| `FaceRenderResult`  | Render output before HTTP conversion | Supports document-shell attrs (`lang`, `htmlAttrs`, `bodyAttrs`), `head.title`, `headTags`, `styleTags`, `csp`, `html`, cookies, headers, and hydration payload. Use `head.title` for the page title and structured `headTags` / `styleTags` for all other head output.                                                                                                                                                                                                                                                                           |
| `FaceContext`       | Per-request context                  | Exposes normalized request, route params, and proxy match.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `FaceAppOptions`    | App constructor options              | Accepts `faces`, optional `canonicalOrigin` for explicit strict head URL validation, optional raw `resources`, optional framework-owned SSR hydration sidecars, optional ISR config, optional observability hooks, and optional strict-CSP runtime limits.                                                                                                                                                                                                                                                                                        |
| `FaceIsrOptions`    | ISR runtime tuning                   | Configures HTML store, metadata store, lease timing, contention policy, cache key, tenant key, cache-control generation, and the per-route query-variant cap. ISR responses fail closed to `private, no-store` for authenticated requests (a default auth-vary header or any cookie), for every request on a deployment with an explicit custom `cacheKey`, and for every uncached bypass (a non-GET/HEAD or body-bearing request, or a query variant past `maxQueryVariantsPerRoute`); the anonymous default-key value is unchanged.             |

Structured head/style emission is the supported default:

- `headTags: [{ type: 'style', cssText, attrs? }]` and `styleTags` participate in FaceTheory's normal `<head>` serialization, escaping, and CSP nonce handling.
- `FaceHeadTag` with `type: 'raw'` is the explicit raw HTML escape hatch inserted verbatim into `<head>`; reserve it for caller-owned HTML.
- `titleTag`, `metaTag`, `openGraph`, `twitterCard`, `canonical`, and `jsonLd` are helper-first authoring APIs that return normal `FaceHeadTag` values. They compose through the same deterministic ordering and de-duplication path as hand-authored tags.
- Keyless meta/link/script/style tags now de-duplicate structurally: identical rendered tags collapse with last-wins ordering, while distinct JSON-LD blocks or other distinct structured tags remain present. Add an `id`, `name`, `property`, `rel`/`href`, `src`, or `data-emotion` when you need a semantic de-duplication key.
- `stitchCssVarsToRootBlock()` returns CSS text, not a full `<style>` tag, and escapes `</style>` terminators as defense-in-depth. Feed that string into `styleTags` or a `headTags` style entry rather than wrapping it in caller-owned raw head HTML.

## Core Usage

These examples show the shortest supported path from route definitions to a deployable handler.

### Create an app

```ts
import { createFaceApp, defineFace } from "@theory-cloud/facetheory";

const homeFace = defineFace({
  route: "/",
  mode: "ssr",
  load: async () => ({ greeting: "Hello FaceTheory", visits: 1 }),
  render: async (_ctx, data) => ({
    html: `<h1>${data.greeting}</h1><p>Visit ${data.visits.toFixed(0)}</p>`,
  }),
});

const app = createFaceApp({ faces: [homeFace] });
```

`defineFace()` is an identity helper for the core `FaceModule<TData>` contract:
when a Face declares `load`, TypeScript infers the loader's resolved data shape
and gives `render(ctx, data)` that same type without annotating `data` manually.
Existing untyped `FaceModule[]` declarations remain supported for routes that do
not need typed load data.

Header maps use the `FaceHeaders` name to avoid colliding with the browser
`Headers` class. v4.0.0 removes the legacy `Headers` type alias; update
consumer imports to `FaceHeaders`.

### Add a raw resource route

Resource routes live beside Faces for framework-owned and caller-owned raw
responses such as JSON health checks, text probes, and hydration sidecars. They
are adapter-neutral route handlers, not a new render mode. A resource handler
returns its
`FaceResponse` directly; FaceTheory still normalizes request headers and adds the
request id, but it does not call `renderHTMLDocument()` or emit head/style or
hydration document markup for the body.

```ts
import {
  createFaceApp,
  jsonResourceResponse,
  methodNotAllowedResourceResponse,
  textResourceResponse,
  type FaceModule,
  type FaceResourceRoute,
} from "@theory-cloud/facetheory";

const faces: FaceModule[] = [
  {
    route: "/",
    mode: "ssr",
    render: async () => ({ html: "<h1>Hello FaceTheory</h1>" }),
  },
];

const resources: FaceResourceRoute[] = [
  {
    route: "/api/health",
    handle: async (ctx) => {
      if (ctx.request.method !== "GET") {
        return methodNotAllowedResourceResponse(["GET"]);
      }

      return jsonResourceResponse({
        ok: true,
        route: ctx.request.path,
      });
    },
  },
  {
    route: "/robots.txt",
    handle: () => textResourceResponse("User-agent: *\nDisallow:\n"),
  },
];

const app = createFaceApp({ faces, resources });
```

Route precedence uses the same router specificity rules for Faces and resources:
static segments outrank params, params outrank proxy segments, and more-specific
resource routes can safely sit beside broad Face catch-alls. Exact duplicate
Face/resource routes and same-precedence overlapping Face/resource shapes fail
closed at app construction so a raw response cannot silently take the document
route (or vice versa) by insertion order.

Resource response helpers keep raw responses deterministic:

- `jsonResourceResponse(value, options?)` serializes with FaceTheory's safe JSON
  escaping for `<`, `>`, `&`, U+2028, and U+2029, then emits
  `content-type: application/json; charset=utf-8`.
- `textResourceResponse(body, options?)` emits UTF-8 plain text.
- `emptyResourceResponse(options?)` defaults to status `204` with an empty body
  and no `content-type` header.
- `methodNotAllowedResourceResponse(allowedMethods, options?)` returns a raw
  `405` response, canonicalizes methods to a sorted `allow` header, and does
  not render an HTML document.

Helpers lower-case and sort headers, default `cache-control` to `no-store`, and
accept caller extensions through `headers`, `cookies`, and `cacheControl`.
Protected helper-owned headers such as `content-type`, `cache-control`, and
`allow` stay deterministic; use the explicit helper options rather than relying
on mixed-case header overrides.

Avoid registering caller resources under FaceTheory-owned sidecar prefixes unless
the feature explicitly tells you to. In particular, framework-owned SSR
hydration sidecars reserve `/_facetheory/ssr-data/*` when
`createFaceApp({ ssrHydrationSidecars })` is configured.

### Serve framework-owned SSR hydration sidecars

`createFaceApp({ ssrHydrationSidecars })` is the supported SSR path for strict
no-inline hydration when the Face already produced the hydration data during the
HTML render. The option accepts the same storage and signing controls as the
low-level sidecar store:

- `htmlStore`
- `signingSecret`
- optional `ttlSeconds`, `keyPrefix`, `dataUrlPrefix`, `scope`, and `now`
- optional `requestVariant` for explicit stable tenant/session binding

When an SSR Face returns `csp.inlineScripts === false` with inline/Vite
hydration, FaceTheory writes the exact render-time hydration payload once,
replaces the document hydration marker with an external
`rel="facetheory-hydration"` link, and serves that JSON through a
framework-owned resource route. The default data URL prefix is
`/_facetheory/ssr-data`. That prefix must route to the same Lambda/FaceApp
handler that returned the HTML.

The default sidecar variant ignores arbitrary cookies. This keeps strict SSR
hydration available when browser Cookie `Path` scoping or sibling-domain cookie
tossing makes the HTML request and `/_facetheory/ssr-data/...` request carry
different cookie sets. If a deployment needs tenant/session binding beyond the
signed, expiring token, provide `requestVariant` and allowlist only request
fields that the page request and sidecar request both reproduce; do not hash the
entire cookie bag by default.

```ts
import {
  buildStrictCspHeader,
  createFaceApp,
  viteAssetsForEntry,
  viteHydrationForEntry,
  type HtmlStore,
} from "@theory-cloud/facetheory";

declare const htmlStore: HtmlStore;
declare const manifest: Record<string, unknown>;

const app = createFaceApp({
  faces: [
    {
      route: "/account",
      mode: "ssr",
      load: async () => loadAccountData(),
      render: (_ctx, data) => {
        const { headTags } = viteAssetsForEntry(
          manifest,
          "src/entry-client.ts",
          { includeAssets: true },
        );

        return {
          csp: {
            inlineScripts: false,
            inlineStyles: false,
            rawHead: false,
          },
          headers: {
            "content-security-policy": buildStrictCspHeader(),
          },
          headTags,
          hydration: viteHydrationForEntry(
            manifest,
            "src/entry-client.ts",
            data,
          ),
          html: renderAccountHtml(data),
        };
      },
    },
  ],
  ssrHydrationSidecars: {
    htmlStore,
    signingSecret: process.env.FACETHEORY_SSR_HYDRATION_SECRET!,
  },
});
```

Framework-owned SSR sidecars are not a second render. A sidecar request reads the
stored payload associated with the original HTML response; it must not call the
Face `load()` or `render()` again. Caller-managed external hydration remains
available: when a Face already returns `hydration.type === "external"`,
FaceTheory preserves the caller's `dataUrl` and does not write a framework SSR
sidecar for that route.

Reserved-prefix behavior:

- The framework registers exact, single-token, and catch-all resource routes for
  the configured sidecar prefix.
- Framework-owned sidecar routes are registered before caller `resources`.
- Duplicate or same-precedence ambiguous resource patterns fail closed during app
  construction.
- Sidecar reads accept `GET` and return `application/json; charset=utf-8` with
  `cache-control: no-store`; invalid methods, malformed tokens, expired tokens,
  missing objects, wrong variants, and tampered bodies return a generic
  no-store failure response.
- Wrong-variant rejection still applies for explicit `requestVariant` callbacks;
  only the default no longer hashes every cookie.

### Store caller-managed SSR hydration sidecars

`createSsrHydrationSidecarStore({ htmlStore, signingSecret, ... })` is the
low-level server primitive behind the framework-owned path. Use it directly only
when the host intentionally owns the sidecar route or storage contract and can
still guarantee that the JSON is the same payload used for the HTML render.
Existing inline hydration and caller-managed external hydration URLs remain
valid.

The store writes the exact server-render hydration payload to the configured `HtmlStore` as `application/json; charset=utf-8` with `cache-control: no-store`, using the same FaceTheory-safe JSON escaping as document/resource helpers for `<`, `>`, `&`, U+2028, and U+2029. Top-level non-serializable payloads (`undefined`, functions, symbols) are rejected before storage.

```ts
import {
  createSsrHydrationSidecarStore,
  externalHydrationForEntry,
  type HtmlStore,
} from "@theory-cloud/facetheory";

const sidecars = createSsrHydrationSidecarStore({
  htmlStore,
  signingSecret: process.env.FACETHEORY_SSR_HYDRATION_SECRET!,
  dataUrlPrefix: "/app-ssr-data",
  ttlSeconds: 60,
});

const sidecar = await sidecars.write({
  data: hydrationData,
  variant: {
    path: ctx.request.path,
    query: ctx.request.query,
    // Use stable derived partitions, not raw Authorization/Cookie/header values.
    identityPartition: userPartitionHash,
  },
});

const hydration = externalHydrationForEntry(
  manifest,
  "src/entry-client.ts",
  hydrationData,
  {
    dataUrl: sidecar.dataUrl,
  },
);
```

Security behavior:

- Tokens are HMAC-signed, scoped, expiring, and include `nbf`/`exp` checks; malformed, tampered, expired, future/not-yet-valid, wrong-variant, missing, and body-mismatched reads fail closed with `SsrHydrationSidecarError`.
- Token claims and stored metadata contain only object keys, timestamps, and HMAC-derived scope/variant/body digests. They do not contain the signing secret or raw auth/cookie/header values.
- Variant binding is caller-supplied but hashed before storage. Pass stable derived dimensions such as route path, sorted query values, locale, tenant partition, or an already-derived user/session partition hash; do not pass raw bearer tokens, cookies, API keys, or other auth secrets.
- `DEFAULT_SSR_HYDRATION_SIDECAR_TTL_SECONDS` is `60`. Use short lifetimes because SSR hydration sidecars are intended to be fetched immediately by the page that received the matching HTML.

### Expose Lambda Function URL handling directly

```ts
import {
  createFaceApp,
  createLambdaUrlStreamingHandler,
} from "@theory-cloud/facetheory";

const app = createFaceApp({ faces });
export const handler = createLambdaUrlStreamingHandler({ app });
```

Runtime note:

- `createLambdaUrlStreamingHandler()` expects Lambda's `awslambda.streamifyResponse` global unless you pass the optional `awslambda` adapter explicitly
- Local tests can call `handleLambdaUrlEvent(app, event)` without the Lambda global

### Use AppTheory as the AWS entrypoint

```ts
import {
  createApp,
  createLambdaFunctionURLStreamingHandler,
} from "@theory-cloud/apptheory";
import { createFaceApp } from "@theory-cloud/facetheory";
import { createAppTheoryFaceHandler } from "@theory-cloud/facetheory/apptheory";

const app = createApp();
const faceApp = createFaceApp({ faces });
const faceHandler = createAppTheoryFaceHandler({ app: faceApp });

app.get("/", faceHandler);
app.get("/{proxy+}", faceHandler);

export const handler = createLambdaFunctionURLStreamingHandler(app);
```

## Framework Adapter Summary

Each adapter keeps the same `FaceModule` contract while translating framework-specific rendering details into a shared runtime output.

For all adapter integration hooks, FaceTheory runs `createState()` once per request, `wrapTree()` before the framework
render, the framework render itself, `contribute()` after render, `finalize()` after FaceTheory assembles head/style tags,
and strict-CSP enforcement last. `contribute()` runs after render so request-local style registries populated by the
framework tree are complete before FaceTheory emits `<head>`.

React:

- `createReactFace()` for buffered SSR
- `createReactStreamFace()` for streaming SSR
- `renderReactStream(..., { styleStrategy: 'all-ready' | 'shell' })`
- Integrations compose through `createState`, `wrapTree`, `contribute`, and `finalize`
- Keep request-local mutable data inside `createState`; static integration instances can then be reused safely across renders
- Strict no-inline CSP (`csp.inlineScripts === false`) rejects React shell streaming. Use the default `all-ready` style strategy so FaceTheory can validate the complete document before bytes flush.
- Strict no-inline styles (`csp.inlineStyles === false`) reject adapter-emitted inline styles, including Emotion/AntD extraction output. Use external CSS/asset delivery for routes that must run under a no-inline policy.

Vue:

- `createVueFace()` wraps a `VNode` render function into a `FaceModule`
- `renderVue()` supports integration hooks plus `wrapApp`, and all of those hooks can share one request-local integration state object

Svelte:

- `createSvelteFace()` wraps a `SvelteRenderInput`
- `renderSvelte()` supports legacy `Component.render()` and Svelte 5 server rendering
- `renderSvelte()` passes the same request-local integration state through `wrapTree`, `contribute`, and `finalize`
- Packaged Svelte libraries should import their CSS from the client entry and use `viteAssetsForEntry()` + `viteHydrationForEntry()` to keep SSR asset tags and hydration aligned
- Strict no-inline CSP rejects raw Svelte SSR head output and inline CSS fallback output. Keep strict Svelte pages on structured FaceTheory `headTags`, external CSS from the client entry, and external hydration data.

## ISR Storage And Cache APIs

Blocking ISR separates HTML object storage from metadata and lease coordination. Keep both sides configured explicitly in production.

HTML storage:

- `InMemoryHtmlStore`
- `S3HtmlStore`
- `createAwsSdkS3HtmlStoreClient({ s3 })`

Metadata and lease storage:

- `InMemoryIsrMetaStore`
- `createTableTheoryIsrMetaStore({ config })`
- `TableTheoryIsrMetaStoreAdapter`

Relevant helpers:

- `defaultIsrCacheKey(input)`
- `tenantKeyFromTrustedHeader(headerName?)`
- `blockingIsrCacheControl(input)`
- `isFresh(record, nowMs)`

Custom metadata stores and clocks:

- ISR drives one clock. `FaceIsrOptions.now` is read for freshness, for `TryAcquireIsrLeaseInput.nowMs` when the lease is acquired, and for `CommitIsrGenerationInput.nowMs` when the generation is committed. A store that refuses a commit whose lease window has already closed must compare against `CommitIsrGenerationInput.nowMs` rather than reading a clock of its own, so a lease acquired on the ISR clock is closed on that same clock. `InMemoryIsrMetaStore` and `createTableTheoryIsrMetaStore` both satisfy this; an app that leaves `now` unset reads the wall clock everywhere and is unaffected.

Default ISR partitioning:

- `defaultIsrCacheKey(input)` includes sorted route params, sorted query-string keys/values, and hashed request-identity partitions for cookies and common auth headers (`Authorization`, `Proxy-Authorization`, `X-API-Key`, `X-Amz-Security-Token`). Raw cookie and auth values are not written to cache keys.
- The default tenant resolver intentionally ignores request tenant headers and uses `default`. For authenticated tenant boundaries, supply `tenantKey` explicitly (for example `tenantKeyFromTrustedHeader('x-tenant-id')` after trusted middleware strips client-supplied copies).
- If a request includes a known tenant boundary header (`x-tenant-id` or `x-facetheory-tenant`), ISR fails closed unless an explicit, trusted `tenantKey` is configured. A custom `cacheKey` alone does not exempt a tenant-scoped route: when both are configured, FaceTheory composes a privacy-preserving digest of the trusted tenant with the consumer's logical key, and refuses before cache lookup, lease acquisition, or HTML writes when the trusted `tenantKey` is missing (or resolves empty) on a tenant-scoped custom-key route. Remove tenant-like headers for tenant-invariant ISR, provide a trusted `tenantKey`, or keep the route on SSR.
- If HTML varies by other request headers or identity inputs, supply an explicit `tenantKey` (with a custom `cacheKey` when a richer logical partition is needed) or keep that route on SSR.
- ISR responses fail closed to `cache-control: private, no-store` — on every emission path and on the stored `HtmlStore` object — when the request carries an auth-variant signal (any default auth-vary header or any request cookie) or when the deployment configures an explicit custom `cacheKey` (which fails closed for all requests, including anonymous ones). `IsrCacheHeaderInput` is unchanged, and `FaceIsrOptions.cacheControl` still shapes only unguarded responses; it cannot widen a guarded request. `varyCookies` scopes the default key digest only and does not exempt a cookie-bearing request from the guard. Bespoke auth headers outside the default auth-vary set require an explicit `cacheKey` to be protected.
- For tenant-scoped rotation workflows, keep the route on SSR unless the owner can pair rotation with cache identity or
  invalidation. The usual ISR shape is to include a trusted rotation/version dimension in a custom `cacheKey`, paired with
  an explicit trusted `tenantKey`, so newly rotated material does not reuse old cached HTML; direct metadata/object
  invalidation remains a host-owned TableTheory/S3 operation rather than a generic FaceTheory browser-rendering primitive.

Important deployment note:

- `S3HtmlStore.keyPrefix` is a physical S3 prefix
- `htmlPointerPrefix` in `FaceIsrOptions` is a logical prefix embedded in stored pointers
- Do not set both to the same non-empty value unless you intentionally want duplicated path segments

## Vite Dev Server

`@theory-cloud/facetheory/dev` publishes the local SSR loop, and two of its defaults
are contract rather than implementation detail:

- **Bind**: `listen()` and the `--host` CLI option default to
  `DEFAULT_DEV_SERVER_HOST` (`127.0.0.1`), so the server is loopback-only unless a
  host is passed explicitly. `--port` defaults to `5173`.
- **Request body**: ingestion is capped at `DEV_MAX_REQUEST_BODY_BYTES` (1 MiB). A
  larger body — declared or streamed — is refused with `413 Payload Too Large` and
  `connection: close`, and the rest of the stream is drained rather than buffered.

`DEV_CLI_HELP` is the `facetheory-dev --help` text, exported beside those constants
so the published guidance cannot describe a default the server does not have. The
development server is a development loop only: it is not a production server and it
does not replace the built-asset deployment path.

## Vite And Hydration Helpers

Use these helpers when a Vite SSR build needs deterministic asset tags and a matching hydration bootstrap module.

| Helper                                                      | Purpose                                                                             |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `viteAssetsForEntry(manifest, entry, options)`              | Produces deterministic `modulepreload`, `stylesheet`, and optional asset hint tags. |
| `viteHydrationForEntry(manifest, entry, data, options)`     | Produces a `FaceHydration` payload using the manifest bootstrap module.             |
| `externalHydrationForEntry(manifest, entry, data, options)` | Produces a same-origin external hydration contract for strict no-inline CSP routes. |
| `viteDynamicImportPolicy()`                                 | Returns the current dynamic import policy, which is `ignore`.                       |

Current behavior:

- `dynamicImports` from Vite manifests are intentionally ignored
- `includeAssets: true` adds preload or prefetch hints for manifest asset files

## Strict CSP Rendering

FaceTheory supports two CSP-compatible rendering styles:

- **Nonce-compatible CSP** keeps FaceTheory-owned inline hydration scripts and inline style tags available, but adds a
  per-request `nonce` through `FaceRequest.cspNonce`. Use this only for per-request SSR HTML where the CSP header can
  carry the same nonce as the document.
- **Strict no-inline CSP** sets `FaceRenderResult.csp` to `{ inlineScripts: false, inlineStyles: false, rawHead: false }`
  and requires all executable code, CSS, and hydration data to be external and same-origin. This is the required shape
  for cached SSG/ISR HTML when a nonce would not be stable across requests.

Core strict-CSP exports:

- `DEFAULT_STRICT_CSP_STREAMING_BODY_LIMIT_BYTES` is the default maximum raw body size FaceTheory will collect from a
  strict no-inline streaming render result before whole-document validation. The default is 5 MiB.
- `FaceCspPolicy` is the route-level render policy surface. `inlineScripts:false` rejects inline script elements
  (a `script` with no `src`; a `src` element's body is the fallback a browser never runs), inline hydration JSON,
  inline event-handler attributes, and cross-origin bootstrap/data URLs. `inlineStyles:false`
  rejects inline style tags and `style` attributes. `rawHead:false` rejects caller-owned raw head HTML.
- `jsonLd(data)` returns a safe `application/ld+json` head tag. Under `inlineScripts:false`, this is the only
  nonce-carried inline script body FaceTheory permits: the rendered tag must stay in `<head>`, carry the matching
  request nonce, and use the JSON-LD MIME type. It does not allow generic inline scripts or inline hydration JSON.
- `buildStrictCspHeader({ cspNonce?, directives? })` returns FaceTheory's same-origin CSP header baseline. Header
  attachment is explicit through `FaceRenderResult.headers`; FaceTheory validates output but does not silently add
  response headers. `directives` appends individual source-expression tokens to existing directives or adds new
  directives such as `report-to`; the helper rejects invalid directive names, semicolon/whitespace injection shapes,
  `'unsafe-inline'`, and `'unsafe-eval'`.
- `validateStrictCspDocument(html, { policy })` is the body-level validator used by the runtime before returning strict
  buffered HTML. It catches raw body output that structured head validation cannot see.
- `externalHydrationForEntry(manifest, entry, data, { dataUrl, ...options })` pairs Vite asset tags with
  caller-managed `FaceExternalHydration`. The rendered document emits a `<link rel="facetheory-hydration" ...>` marker
  instead of `__FACETHEORY_DATA__` inline JSON, and the client bootstrap fetches `dataUrl` before hydration. Use this
  when the host owns the sidecar route or object.
- `viteHydrationForEntry(manifest, entry, data, options)` remains the normal adapter-friendly Vite hydration helper for
  SSR. When `createFaceApp({ ssrHydrationSidecars })` is configured, strict SSR can return this inline/Vite hydration
  and let FaceTheory externalize the exact render-time payload under `/_facetheory/ssr-data/...`.

Strict SSR route sketch with framework-owned sidecars:

```ts
import {
  buildStrictCspHeader,
  createFaceApp,
  InMemoryHtmlStore,
  viteAssetsForEntry,
  viteHydrationForEntry,
} from "@theory-cloud/facetheory";

const strictCsp = {
  inlineScripts: false,
  inlineStyles: false,
  rawHead: false,
} as const;

const app = createFaceApp({
  faces: [
    {
      route: "/account",
      mode: "ssr",
      load: async () => loadAccountData(),
      render: async (_ctx, data) => {
        const { headTags } = viteAssetsForEntry(
          manifest,
          "src/entry-client.ts",
          { includeAssets: true },
        );

        return {
          csp: strictCsp,
          headers: {
            "content-security-policy": buildStrictCspHeader(),
          },
          headTags,
          hydration: viteHydrationForEntry(
            manifest,
            "src/entry-client.ts",
            data,
          ),
          html: renderAccountHtml(data),
        };
      },
    },
  ],
  ssrHydrationSidecars: {
    // Local example store; use a durable HtmlStore for deployment.
    htmlStore: new InMemoryHtmlStore(),
    signingSecret: process.env.FACETHEORY_SSR_HYDRATION_SECRET!,
  },
});
```

Strict streaming limit:

- Strict no-inline streaming responses are buffered before validation because bytes must not flush before the final
  document is known to satisfy the route policy.
- During that buffer step, FaceTheory counts raw `Uint8Array` bytes as each chunk arrives and fails closed with a
  deterministic `413 Payload Too Large` response when `strictCsp.maxStreamingBodyBytes` is exceeded.
- The failed response does not validate or return a truncated partial document. Non-strict streaming responses are not
  collected by this limit and still preflight only the first render chunk before returning an `AsyncIterable`.

```ts
import {
  DEFAULT_STRICT_CSP_STREAMING_BODY_LIMIT_BYTES,
  createFaceApp,
} from "@theory-cloud/facetheory";

const app = createFaceApp({
  faces,
  strictCsp: {
    // Optional: tune if a strict streaming route has a larger validated body budget.
    maxStreamingBodyBytes: DEFAULT_STRICT_CSP_STREAMING_BODY_LIMIT_BYTES,
  },
});
```

Adapter notes:

- React strict no-inline routes cannot use shell streaming because bytes would flush before whole-document validation.
  Use `styleStrategy: "all-ready"` and avoid inline CSS-in-JS extraction on routes with `inlineStyles:false`. React
  strict SSR can use framework-owned SSR sidecars without changing the public `createReactFace()` shape.
- Vue strict no-inline routes must use external hydration data and external stylesheet assets. Vue strict SSR can use
  framework-owned SSR sidecars without changing the public `createVueFace()` shape.
- Svelte strict no-inline routes are supported through `renderSvelte()` / `createSvelteFace()` when they use
  external hydration data, including framework-owned SSR sidecars and without changing the public `createSvelteFace()`
  shape. They must avoid `<svelte:head>` raw SSR output and Svelte component `<style>` fallback output. Import CSS from
  the Vite client entry, emit head through FaceTheory's structured `headTags`, and use the strict-CSP Svelte example as
  the reference browser-hydration shape.

Hydration sidecar ownership by mode:

- **SSG** build output writes static strict hydration JSON under `/_facetheory/data/*`; route that prefix to S3 with the
  generated HTML.
- **ISR** externalizes strict hydration through the ISR cache path and stores sidecar data with the HTML/cache metadata
  pair so stale HTML and stale data stay paired.
- **SSR** framework-owned sidecars use `createFaceApp({ ssrHydrationSidecars })` and default to
  `/_facetheory/ssr-data/*`; route that prefix to the same Lambda/FaceApp handler as the HTML request.
- **Caller-managed external sidecars** use `externalHydrationForEntry(...)` with a host-owned same-origin `dataUrl`.
  The host is responsible for serving the exact payload used to render the HTML and for keeping its routing distinct
  from FaceTheory-owned prefixes.

Client navigation:

- `startFaceNavigation()` parses the next FaceTheory document, loads external hydration JSON before DOM mutation, then
  invokes `hydrateFaceNavigation(context)` when the bootstrap module exports it.
- Navigation rejects cross-origin documents, cross-origin bootstrap modules, and cross-origin external hydration URLs
  before mutating the current document.
- A route that still uses legacy inline hydration remains compatible in non-strict mode, but a strict no-inline route
  must use external hydration, either caller-managed or framework-owned by SSR/SSG/ISR.

## OAC Mutating Form Helpers

AppTheorySsrSite deployments that use Lambda Function URL OAC keep the SSR origin protected with `AWS_IAM`. Native browser form POSTs cannot add the `x-amz-content-sha256` header that CloudFront must sign for mutating Lambda URL requests, so FaceTheory provides an opt-in browser helper for same-origin URL-encoded forms.

Import OAC helpers from the dedicated subpath:

```ts
import { startAwsOacFormTransport } from "@theory-cloud/facetheory/oac-form";
```

OAC exports:

- `AWS_OAC_FORM_MARKER_ATTRIBUTE` is the default opt-in marker, `data-facetheory-oac-form`.
- `AWS_OAC_CONTENT_SHA256_HEADER` is the required `x-amz-content-sha256` header name.
- `collectAwsOacFormFields(form, { submitter })` reads native successful form controls through `FormData`, preserving duplicate names and submitter ordering. Non-string entries such as files throw instead of being stringified.
- `createAwsOacUrlEncodedFormBody(fields)` creates the exact UTF-8 `application/x-www-form-urlencoded` body bytes.
- `createAwsOacUrlEncodedFormPayload(form, options)` returns the encoded body, content type, fields, and lowercase SHA256 hex digest over those bytes.
- `sha256HexForAwsOacPayload(body, digest?)` exposes the Web Crypto digest path with a test-injectable digest.
- `startAwsOacFormTransport(options)` intercepts only forms carrying the marker, resolves action/method/encoding from the form and submitter, enforces same-origin actions, preserves constraint validation, and sends the encoded body through `fetch` with `credentials: "same-origin"`, `redirect: "error"`, `content-type`, and `x-amz-content-sha256`.
- `onNavigate(context)` lets a host coordinate successful form outcomes with `startFaceNavigation()` or another caller-owned navigation layer. If the hook returns anything other than `false`, FaceTheory treats the outcome as handled; for CSP-protected HTML responses, that hook is the caller-owned boundary where the host must choose a full browser navigation or another CSP-safe handling path.

Example client bootstrap:

```ts
import { startAwsOacFormTransport } from "@theory-cloud/facetheory/oac-form";

const oacForms = startAwsOacFormTransport();

// Optional during teardown in a long-lived client shell.
oacForms.stop();
```

Form markup stays explicit:

```html
<form action="/agents/new" method="post" data-facetheory-oac-form>
  <input name="agentName" required />
  <button name="intent" value="create">Create agent</button>
</form>
```

The helper intentionally leaves unmarked, `GET`, and `dialog` forms on native browser behavior. It is marker-scoped, not
path-scoped: it does not monkeypatch `fetch`, and it does not know which same-origin CloudFront behaviors route to the
OAC-protected SSR Lambda. In a distribution that also has bearer-auth Function URL origins, do not mark non-OAC forms
such as `/api/*`, `/auth/*`, `/.well-known/*`, or `/attestations/*`; any marked same-origin mutating form is handled by
the OAC transport regardless of action path. `PUT`, `PATCH`, and `DELETE` require explicit `allowedMethods` opt-in so
the helper, not the browser, owns the actual fetch method and body bytes. Marked mutating forms must resolve to
`application/x-www-form-urlencoded`: submitter `formenctype` overrides form `enctype`, and `multipart/form-data`,
`text/plain`, or any other unsupported marked encoding fails closed through `onError` before a request is sent.
Browser-generated multipart file uploads are out of scope for this URL-encoded transport.

Default navigation policy after a successful fetch is deliberately full-document instead of partial DOM patching:

- HTTP redirects fail closed at the fetch boundary so a preserving 307/308 cannot replay the signed body to another origin; hosts that want post-submit navigation should return a direct response and then choose a safe same-origin browser navigation in `onResponse` or `onNavigate`
- non-redirect HTML responses, including server-rendered validation/error pages, replace the current document through `document.open()` / `document.write()` / `document.close()` and update history to the response URL when needed, unless the response carries `Content-Security-Policy` or `Content-Security-Policy-Report-Only`
- CSP-protected HTML responses fail closed for fetched document replacement and explicit `navigationPolicy: "spa"` because fetch cannot install response CSP headers as the active document policy during `document.write()` replacement or SPA DOM mutation; use `navigationPolicy: "full-page"` or handle the response with `onNavigate` / `onResponse` when the host intentionally owns that boundary
- non-HTML non-OK responses throw to `onError`
- `onResponse` remains a full override for hosts that want to own response handling themselves

## Browser Hydration Loader

`@theory-cloud/facetheory/client` is the browser-safe subpath for reading the
exact hydration data that FaceTheory emitted for the current document. Use it
from client bootstrap code when a route may render either inline hydration
(`__FACETHEORY_DATA__`) or strict-CSP external hydration
(`<link rel="facetheory-hydration" ...>`), whether the URL is a static SSG
sidecar under `/_facetheory/data/*`, an SSR runtime sidecar under
`/_facetheory/ssr-data/*`, an ISR pointer-derived URL, or a caller-managed
same-origin data URL.

Core helpers:

- `loadFaceHydrationData({ document?, allowedOrigin?, baseUrl?, fetcher?, requestInit? })` returns inline hydration first when `__FACETHEORY_DATA__` is present; otherwise it fetches the external hydration URL and returns the parsed JSON payload. It returns `null` when the document has no FaceTheory hydration marker, and also when the sidecar is gone (`404`/`410`, meaning the ISR generation that wrote the pointer was superseded — the `stale-if-error` window): the page keeps rendering from its own generation's HTML and does not hydrate, instead of throwing. Every other failure (a `5xx`, a non-JSON body, a cross-origin redirect) still throws. `fetchExternalFaceHydrationData` keeps the refusal for callers that want it, throwing `FaceHydrationDataUnavailableError` with its `status`.
- `fetchExternalFaceHydrationData(dataUrl, options)` is the lower-level external sidecar fetcher used when the caller already has a data URL. It resolves relative URLs against the document/base URL, requires an `http:` or `https:` URL on the allowed origin, sends `Accept: application/json`, and parses the JSON response.
- `readFaceInlineHydrationData(document?)` and `readFaceExternalHydrationDataUrl(document?)` expose the marker readers for callers that need to inspect the document before choosing their own bootstrap path.
- `resolveSameOriginFaceHydrationUrl(dataUrl, options)` validates and resolves a hydration URL without fetching it.

Security behavior:

- Inline hydration wins when both inline and external markers exist, so the client starts from the data serialized into the HTML and does not fetch a second payload.
- External hydration is same-origin only. Cross-origin URLs, redirected cross-origin responses, malformed URLs, `data:` / `javascript:` / other non-http schemes, invalid fetch response objects, non-JSON responses, and invalid JSON all fail closed.
- The helpers throw sanitized errors and do not log or include hydration payload contents in error messages. Use synthetic values in tests and docs rather than production-like payloads.

Example client bootstrap:

```ts
import { loadFaceHydrationData } from "@theory-cloud/facetheory/client";

const hydration = await loadFaceHydrationData({
  allowedOrigin: window.location.origin,
});

if (hydration !== null) {
  hydrateApp(hydration);
}
```

## Client Navigation

FaceTheory now exposes browser-side helpers for SPA-style navigation between `FaceModule` routes without a full document reload.

Core helpers:

- `readFaceHydrationData(document?)` reads the `__FACETHEORY_DATA__` payload from the current document
- `parseFaceNavigationSnapshot(html, options)` converts a rendered FaceTheory document into a structured navigation snapshot; pass `contentSecurityPolicy` (the destination response's header value, or `null` when it declared none) and the parse screens the snapshot and records the verdict on it
- `snapshotFaceDocument(document, options)` takes the same `contentSecurityPolicy` option for a document the caller already parsed
- `faceNavigationCspMarkupShape(html)` reports `'parsed-serialized'` or `'fetched-bytes'` for markup, by looking for a character reference an HTML serializer never writes; the destination CSP screen compares parsed values, so this is how a caller can tell which input it is holding
- `fetchFaceNavigationSnapshot(url, options)` fetches and parses the next route as HTML, rejects redirected cross-origin responses when an `allowedOrigin` is supplied, and validates the document against the destination response's `Content-Security-Policy` before returning — it does this by handing that header to the same parse, so it is one screening path rather than a second one
- `applyFaceNavigationSnapshot(snapshot, options)` syncs document attrs, non-executable head tags, and either the configured view container or the full body; it refuses a snapshot that carries no destination-policy verdict (`cspScreening`) unless the caller declares one with `options.contentSecurityPolicy`, and it re-screens the content it is about to write against that policy
- `loadFaceNavigationModule(snapshot, options)` invokes an exported `hydrateFaceNavigation(...)` hook when present, or reloads the bootstrap module when the hook is absent, but rejects cross-origin bootstrap modules
- `startFaceNavigation(options)` intercepts same-origin links, rejects cross-origin programmatic navigations, fetches the next FaceTheory document, applies it, and triggers hydration

Recommended host pattern:

- wrap route content in a stable shell with a view container such as `data-facetheory-view`
- export `hydrateFaceNavigation(context)` from the client bootstrap module when you need persistent app state across navigations
- rely on the default module reload only as a compatibility fallback for existing entry modules that hydrate by top-level side effect
- keep SPA navigation same-origin; redirects to another origin and remote hydration modules fail closed
- an injection requires a destination-policy verdict. `snapshot.cspScreening` is `'screened'` when the destination declared a policy that was read and cleared, `'no-destination-policy'` when it declared none (a verdict, not a skip), and absent when nobody looked — and `applyFaceNavigationSnapshot` refuses the absent case, naming the two compositions that record one: parsing with `contentSecurityPolicy`, or declaring it at the sink. This is a breaking change for a caller that parsed a response without a policy and injected it: pass the header you already hold, or `null` when the destination declares none
- `applyFaceNavigationSnapshot` re-screens against the policy the snapshot carries immediately before it writes, so a snapshot mutated after the fetch screen is refused rather than injected; the screen is a pure reading of the same strings, so a screened snapshot passes again unchanged
- a destination response that declares a `Content-Security-Policy` is enforced before injection: inline event handlers, `javascript:`/`vbscript:` URLs, `iframe srcdoc`, inline styles or style elements, and inline `<script>` elements (no `src`, executable `type` or none, no nonce value the destination policy grants) are refused instead of injected; external scripts and non-executable data blocks such as JSON-LD or import maps stay allowed. The screen compares the values a parser produces, so an attribute value that still carries a character reference (`href="javascript&#58;…"`) is refused: the reference is resolved before the comparison — exactly once, at the input boundary, the way a browser resolves it, so a chained reference is not walked up one decode at a time — and a reference the bounded decoder cannot resolve is a contract error naming the parse-then-screen path. Input that is not markup (a `Document`, a `Response`, an array) is the same contract error rather than a pass. Fetch cannot install response CSP headers on the active document, so the default controller reports the refusal through `onError`; fall back to a full navigation (`window.location.assign(url)`) there if the destination legitimately needs that content. A destination that complies with its own policy, including FaceTheory's strict-CSP output, navigates unchanged.

## Navigation Pending

`startNavigationPending` (and the control-plane bootstrap module) surfaces a fixed-position status pill while an accepted same-origin link click or form submission is navigating, and marks the navigation source while the pending state is live. Pending state clears on `pageshow`, `pagehide`, and `visibilitychange`.

Observe-only marking policy:

- navigation sources are marked only with the framework-namespaced `data-facetheory-navigation-pending` attribute and `facetheory-navigation-pending-*` classes
- FaceTheory never writes shared ARIA state such as `aria-busy` onto application-owned elements; the accessible signal is the framework-owned `role="status"` / `aria-live="polite"` pill
- application handlers keep full submit authority; FaceTheory never calls `preventDefault()` or mutates `action`/`method`

Form submissions are classified after application submit handlers have run, mirroring the anchor click classification:

- a `preventDefault()`'d submit (AJAX) never surfaces pending state, so application-handled submits cannot leave a stuck pill or marks when no navigation follows
- `<form method="dialog">` submits (including a submitter `formmethod="dialog"` override) and submits whose effective target (the form `target` or the submitter `formtarget`) is anything other than `_self` never surface pending state, because they do not navigate this document, mirroring how the anchor classifier treats non-`_self` targets
- a submit that still navigates surfaces the pending pill and marks even if application handlers call `stopPropagation()`
- add `data-facetheory-no-pending` to a `<form>` to opt out of pending UI entirely, matching the `data-facetheory-reload` affordance anchors use to opt out of FaceTheory navigation handling
- a submit whose navigation is blocked outside FaceTheory's visibility, for example by a Content-Security-Policy `form-action` directive, clears on the next `pageshow`, `pagehide`, or `visibilitychange` lifecycle event

## Document Shell Attrs

`FaceRenderResult` can set document-level attrs directly:

```ts
return {
  lang: "ar",
  htmlAttrs: { dir: "rtl", "data-theme": "midnight" },
  bodyAttrs: { class: "app-shell", "data-density": "compact" },
  html: '<div id="root">...</div>',
};
```

Semantics:

- `lang` writes the emitted `<html lang="...">` value
- `htmlAttrs` and `bodyAttrs` are escaped and serialized like head attrs
- attrs are emitted in sorted key order for deterministic output
- explicit `lang` overrides `htmlAttrs.lang`
- if neither surface sets `lang`, FaceTheory still emits `lang="en"`
- buffered and streaming document paths use the same merge rules

## Observability Hooks

Observability is optional, but the hook surface is part of the public runtime contract for request timing and correlation.

`createFaceApp({ observability })` supports:

- `observability.log(record)` for `facetheory.request.completed`
- `observability.metric(record)` for request and render timing metrics
- `observability.now()` to override the clock used for durations
- `observability.onError(err, ctx)` for converted failures, including `ctx.phase === "control-plane-section-validation"`
  when a strict control-plane section fragment is rejected before FaceTheory returns a deterministic 500 response

Face contract gaps are construction errors, not observability events: `createFaceApp()` throws when an ISR Face omits
`revalidateSeconds` or when a parameterized SSG Face omits `generateStaticParams()`.

Upgrade note: v4 no longer exports `FaceContractWarningCode` or `FaceContractWarningLogRecord` and no longer emits
`facetheory.app.contract.warning`. Keep log sinks typed against `FaceAppLogRecord` (or a wider local sink type) and remove
the old warning-record case; invalid Face contracts fail during `createFaceApp()` before any request log can be emitted.

React streaming also exposes `onReadiness` for `shell` and `all-ready` timing events.

## Repository CLI Surface

The repository-local CLI is the supported way to exercise SSG from this workspace. Published package consumers should use `buildSsgSite()` directly unless a separate CLI is introduced later.

The package does not publish `ssg-cli.ts` as a package export. In this repository, use:

```bash
cd ts
npm run ssg -- --entry ./examples/ssg-basic/faces.ts --out ./tmp-ssg
```

Supported flags:

- `--entry <module>`
- `--out <dir>`
- `--trailing-slash always|never`
- `--allow-network`
- `--emit-hydration-data`

`buildSsgSite()` uses the same contract programmatically.

Security note:

- `generateStaticParams()` values must stay inside the declared route tree. Dot-segments such as `.` and `..` are rejected so SSG output cannot escape `outDir`.
- A clean build refuses an unsafe `outDir`/`--out` before deleting anything: an empty value, the filesystem root, the home directory, the process working directory, an ancestor of the working directory, a Git checkout root, a directory that contains the home directory or the process working directory, a directory that contains a Git checkout, a symlink, or an existing non-directory path rejects with `SsgUnsafeOutDirError`. A `HOME` that resolves to an empty value, and a `.git` entry that cannot be inspected, reject the same way rather than being treated as absent. See [Unsafe SSG output directories](./modes/ssg.md#unsafe-output-directories).

## Deployment-Facing Environment Conventions

These variables come from the reference AWS stacks and describe the expected runtime wiring around assets and ISR storage. They are conventions for the documented deployment shape, not mandatory inputs for every local app.

The recommended CloudFront and CDK examples use these runtime conventions:

| Variable                        | Purpose                                    |
| ------------------------------- | ------------------------------------------ |
| `APPTHEORY_ASSETS_BUCKET`       | S3 bucket containing static assets         |
| `APPTHEORY_ASSETS_PREFIX`       | Asset prefix under that bucket             |
| `APPTHEORY_ASSETS_MANIFEST_KEY` | Vite manifest object key                   |
| `FACETHEORY_ISR_BUCKET`         | S3 bucket used for ISR HTML objects        |
| `FACETHEORY_ISR_PREFIX`         | S3 prefix for ISR HTML objects             |
| `APPTHEORY_CACHE_TABLE_NAME`    | AppTheory-wired cache metadata table alias |
| `FACETHEORY_CACHE_TABLE_NAME`   | FaceTheory cache metadata table alias      |
| `CACHE_TABLE_NAME`              | Compatibility alias for metadata table     |
| `CACHE_TABLE`                   | Compatibility alias for metadata table     |

These are deployment conventions from the reference stacks, not required inputs for every local runtime.

## Related Docs

Use the surrounding docs set for task-oriented setup, verification, and deployment guidance.

- [Getting Started](./getting-started.md)
- [Core Patterns](./core-patterns.md)
- [Testing Guide](./testing-guide.md)
- [CDK And AWS Notes](./cdk/README.md)
