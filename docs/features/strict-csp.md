---
title: Strict CSP
---

Routes that need a no-inline Content Security Policy can opt into FaceTheory's strict CSP path: no inline scripts, no inline styles, no raw head HTML, with hydration data moved to a same-origin sidecar instead of an inline `__FACETHEORY_DATA__` block.

## Opting in

Set `FaceRenderResult.csp` to disable the inline channels:

```typescript
return {
  html: '<h1>Hello</h1>',
  csp: {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  },
  hydration: externalHydrationForEntry(
    manifest,
    'src/entry-client.ts',
    data,
    { dataUrl: '/hydration/hello.json' },
  ),
};
```

When `csp.inlineScripts === false`, FaceTheory refuses to emit inline `<script>` bodies. Hydration must be external already or be externalized through a configured framework-owned path (SSR hydration sidecars, SSG build sidecars, or ISR sidecars); otherwise inline or Vite hydration fails closed.

## Building the CSP header

```typescript
import { buildStrictCspHeader, createCspNonce } from '@theory-cloud/facetheory';

const nonce = createCspNonce();
const cspHeader = buildStrictCspHeader({ cspNonce: nonce });
```

`buildStrictCspHeader` emits the canonical strict directive set:

```
default-src 'self'
base-uri 'self'
object-src 'none'
frame-ancestors 'none'
script-src 'self'
style-src 'self'
img-src 'self' data:
font-src 'self'
connect-src 'self'
form-action 'self'
```

Nonces are unique per response and consistent within a response so that `<script nonce>` attributes match the `Content-Security-Policy` header.

Hosts can extend the canonical directives without abandoning the strict helper:

```typescript
const cspHeader = buildStrictCspHeader({
  directives: {
    'connect-src': ['https://api.example.com', 'wss://events.example.com'],
    'img-src': 'https://img.example.com',
    'report-to': 'facetheory-csp',
  },
});
```

Extension values are appended to existing directives when the directive is part
of the baseline (`connect-src`, `img-src`, and so on). New directives such as
`report-to` are appended after the baseline in deterministic name order. Values
are individual CSP tokens; pass multiple values as an array instead of a
space-separated string.

The strict builder remains fail-closed. It rejects directive injection shapes
(invalid names, semicolons, or whitespace inside a single value), and it refuses
`'unsafe-inline'` and `'unsafe-eval'` with actionable errors. Use external assets
or FaceTheory-owned request nonces; do not weaken the strict CSP baseline.

JSON-LD structured data uses the head helper path:

```typescript
import { jsonLd } from '@theory-cloud/facetheory';

return {
  csp: { inlineScripts: false, inlineStyles: false, rawHead: false },
  headTags: [
    jsonLd({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Strict page',
    }),
  ],
  html: '<main>Strict page</main>',
};
```

`createFaceApp()` carries the request nonce into head emission. The JSON-LD tag
must remain in `<head>`, use `type="application/ld+json"`, and carry the
matching nonce. This allowance does not apply to inline hydration data or generic
inline scripts.

## Document validation

For defense in depth, FaceTheory can validate the rendered document against the policy before emitting it:

```typescript
import {
  validateStrictCspDocument,
  requiresStrictCspDocumentValidation,
} from '@theory-cloud/facetheory';

if (requiresStrictCspDocumentValidation(policy)) {
  validateStrictCspDocument(html, { policy });
}
```

The validator throws on inline `<script>` elements, inline `style` attributes, and raw head HTML that the policy forbids.

An inline script element is a `script` with no `src`. A `script` with a `src`
attribute never runs its body — the body is the fallback a document supplies in
case the external asset never loads — so `<script src="/assets/app.js">fallback</script>`
is accepted, and only the `src`-less element is refused. The nonce-carried head
JSON-LD allowance above is unchanged.

The scan reads the document the way a browser tokenizer does, so it only reports
a start tag where a browser creates an element. Markup-shaped text inside an HTML
comment, a bogus comment (which is what a `<![CDATA[` section is in HTML content),
a raw-text element body (`script`, `style`, `textarea`, `title`, `iframe`,
`noembed`, `noframes`, `xmp`, `plaintext`), or a nonce-carried head JSON-LD body
is inert and is not reported. Each of those regions ends where a browser ends it —
`-->` or `--!>` for a comment (and at once for the abrupt `<!-->` and `<!--->`
forms), the first `>` for a bogus comment, and the first parser-accepted end tag
for a raw-text body — so active content after the real close is still refused.

The same scan tracks the content mode an open `svg` or `math` element puts the
tokenizer in, because the raw-text rule is an HTML-content rule. An SVG `<title>`
is not an HTML title: its children are HTML content, so
`<svg><title><a onclick="alert(1)">` creates an HTML anchor with a live handler
and is refused, while `<svg><title>Revenue</title>` is ordinary markup and is
accepted. `desc`, `foreignObject`, and `annotation-xml` with an HTML encoding
(`text/html` or `application/xhtml+xml`, compared ASCII case-insensitively and
exactly — `encoding=" text/html "` is not an HTML encoding) are integration
points on the same terms, and MathML `mi`/`mn`/`mo`/`ms`/`mtext` parse their
children as HTML. A `mglyph` or `malignmark` start tag is the one exception: it
stays a MathML element, so the elements below it are foreign content again and a
`style` or `title` there carries markup rather than raw text. An HTML breakout
element such as `div` leaves foreign content, and `<![CDATA[…]]>` is a real CDATA
section there — text, not markup — where in HTML content it stays a bogus comment
that ends at its first `>`.

## Sidecar hydration

Strict CSP requires hydration data, when present, to be external. Use one of:

- **Framework-owned same-origin sidecars** — configure `createFaceApp({ ssrHydrationSidecars })` and return normal `viteHydrationForEntry()` data from the SSR Face. FaceTheory writes the exact render-time payload once before emitting a same-origin `/_facetheory/ssr-data/...` link.
- **Caller-managed external sidecars** — use `externalHydrationForEntry()` when the host owns the same-origin JSON URL.

See [SSR hydration sidecars](ssr-hydration-sidecars.md) for the full path.

## Examples in the repo

- `ts/examples/vite-strict-csp-svelte/` — strict CSP delivery with Svelte + Vite

## Related docs

- [Deterministic head emission](head.md)
- [SSR hydration sidecars](ssr-hydration-sidecars.md)
- [Core Patterns → Render strict no-inline CSP pages with external hydration](../core-patterns.md#pattern-render-strict-no-inline-csp-pages-with-external-hydration)
