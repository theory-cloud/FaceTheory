# Strict CSP Vite SSR Vue Example

## Demonstrates

This example renders Vue + Vite SSR under FaceTheory's strict no-inline CSP path.
It uses `createVueFace({ mode: 'ssr' })` with a render-function component, external
CSS/assets from the Vite manifest, a same-origin module bootstrap, a framework-owned
SSR hydration sidecar (external JSON), and strict render validation
(`inlineScripts: false`, `inlineStyles: false`, `rawHead: false`) with
`buildStrictCspHeader()`. No inline scripts, inline styles, or raw head output are
emitted.

The hydration sidecar is bound to a per-visitor session. The node server sets a
signed `facetheory_example_hydration_session` cookie before the first render and
passes `requestVariant: exampleHydrationVariant`, so the sidecar token is bound
to the session that rendered the document: a cookieless replay of the same URL,
or one carrying a different session, is a variant mismatch answered with `404`.
That is replay binding, not forgery resistance. The example signing material is
an explicitly watermarked public constant
(`EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET`), so a reader of this source
can mint a session cookie and the matching sidecar token themselves; the
constant is public because the example must run from a clean checkout. A real
deployment supplies its own secret from its configuration store, which is what
turns the same mechanism into a boundary.

The sidecar store defaults to memory. When the stack environment is present
(`FACETHEORY_ISR_BUCKET` and `FACETHEORY_ISR_PREFIX`, plus
`FACETHEORY_CACHE_TABLE_NAME` or `APPTHEORY_CACHE_TABLE_NAME`), the same server
selects `S3HtmlStore`, and the local harness row
`vite-strict-csp-vue#real-storage` asserts the stored sidecar objects on
s3proxy. The SSR sidecar store has no metadata model, so no DynamoDB item is
written; the row asserts the shared ISR table stays empty. See
`docs/examples/local-harness.md`.

## Run

From `ts/`:

```bash
npm run example:vite:vue:strict-csp:build
npm run example:vite:vue:strict-csp:serve
```

Open `http://localhost:4180/`. The server forwards `/_facetheory/ssr-data/...` to
the same FaceTheory app so the sidecar returns no-store JSON from the render-time
payload. The build + strict-CSP render is smoke-tested in CI via
`test/unit/examples-strict-csp-vue.test.ts`.

## Backs

- `docs/features/strict-csp.md` — strict CSP delivery.
- `docs/features/ssr-hydration-sidecars.md` — SSR hydration sidecars.
- `docs/core-patterns.md` — strict no-inline CSP with external hydration.
