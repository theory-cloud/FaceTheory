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

Both compared attributes are read as a browser reads them: character references are
resolved before the comparison, so `type="application/ld&#43;json"` and
`nonce="a&#47;b"` are the `application/ld+json` type and the `a/b` nonce, and a
document that spells them that way validates. The comparison itself stays exact.
The `type` must be that spelling — case-insensitively, with no padding and no MIME
parameters, so `type="application/ld+json; charset=utf-8"` is refused even though
a browser treats it as the same inert data block — and the nonce comparison is
case-sensitive and untrimmed. Emit both exactly as the head primitive does.

Two boundaries of that allowance are deliberate and pinned by controls rather than
left implicit.

- **The allowance is `<head>`'s byte range, not a tree position.** A nonce-carried
  `application/ld+json` script between `<head>` and `</head>` is admitted wherever it
  sits in those bytes, so one inside a `<template>` in head is admitted too. That is
  harmless and is kept: the exempted type is a data block in every engine, and a clone
  of template content is still a data block, so the admitted element executes nowhere.
  Google Chrome 159.0.8154.59 headless confirms the shape (the document holds no
  script from the template, `template.content` holds one, its `parentNode` is `null`,
  and importing the content and appending it runs nothing). The bound is the type, and
  it is asserted: an *executable* script inside a template in head is refused, nonce or
  no nonce. Tree-position precision would have to re-implement template, `noscript`,
  and foreign-content parsing in a byte scan to buy an admission that grants nothing.
- **A parameterised inert type is refused.** `application/ld+json; charset=utf-8` is
  inert in a browser and is refused here, because the allowance is the one spelling the
  head primitive emits. Reading `type` as a MIME essence would make the exemption
  depend on parameter parsing, which is a wider allowance than the primitive needs. A
  caller writing the parameter is refused and can drop it.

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

An inline script element is one whose own content is the script. Which attribute
makes a script external depends on the namespace the element is inserted in. An
HTML `script` with a `src` attribute never runs its body — the body is the
fallback a document supplies in case the external asset never loads — so
`<script src="/assets/app.js">fallback</script>` is accepted. An SVG `script` is
external through `href` or `xlink:href`, and `src` is not an SVG script attribute:
`<svg><script href="/assets/sprite.js"></script></svg>` and the self-closed
`<svg><script/></svg>` are accepted, while
`<svg><script src="/assets/sprite.js">alert(1)</script>` runs its body and is
refused. An SVG script's content is markup rather than raw text, so breakout
markup inside an external SVG script is still scanned. The nonce-carried head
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
are integration points on the same terms, and MathML `mi`/`mn`/`mo`/`ms`/`mtext`
parse their children as HTML. The encoding is the value a browser compares, so it
is compared ASCII case-insensitively, exactly, and after character references are
resolved: `encoding="TEXT/HTML"`, `encoding="text&#47;html"`, and
`encoding="text&sol;html"` are all an HTML encoding, while
`encoding=" text/html "` (padding, however it is written) and
`encoding="text/html;charset=utf-8"` are not. A `mglyph` or `malignmark` start tag
is the one exception a text integration point makes: it stays a MathML element, so
the elements below it are foreign content again and a `style` or `title` there
carries markup rather than raw text. An HTML breakout element such as `div` leaves
foreign content, and `<![CDATA[…]]>` is a real CDATA section there — text, not
markup — where in HTML content it stays a bogus comment that ends at its first
`>`.

A `svg` start tag directly inside a MathML `annotation-xml` element is an SVG
element whatever that element's encoding is: the tree-construction dispatcher
hands exactly that tag to the HTML rules. SVG's content model therefore applies
below it, so `<math><annotation-xml encoding="text/plain"><svg><title>` is an SVG
title — an HTML integration point — and an HTML `style` under it is raw text and is
inert. An `svg` start tag inside `math` itself is not that case: it is inserted in
the MathML namespace, its children stay foreign, and a `style` or `title` below it
carries markup.

Three refusals are deliberately wider than a browser's reading. Each is narrow, and
each is pinned by a test:

- **`noscript` bodies.** A parser whose scripting flag is enabled reads a
  `noscript` body as raw text; one whose flag is disabled builds it as markup but
  cannot run a script or a handler. The scan does not observe the flag, so it
  reads the body that a flag-blind scan must: the markup reading. A handler
  attribute, a `style` attribute, or a `style`/`script` element inside a `noscript`
  body is refused, while ordinary `noscript` content — text, links, handler-free
  images, any markup without inline script, handler, or style — is accepted.
- **MathML-namespace `script`.** A `script` the parser inserts in the MathML
  namespace runs in no engine, because MathML Core defines no `script` element.
  The scan refuses it anyway: MathML has no `script` element to emit, so the
  refusal costs no valid document, and accepting it would have to assume that no
  engine ever gives a MathML `script` execution semantics. A `script` inside a
  MathML *text* integration point such as `<math><mtext>` is an HTML element and
  executes, so that form is refused as inline script.
- **`template` bodies.** A template's content is parsed into a detached fragment
  and runs nothing as the document is served, so a handler attribute, a `style`
  attribute, or a `style`/`script` element inside one is inert *there*. It is
  refused anyway, because template content exists to be cloned and a clone is
  connected: the same handler and the same script run as soon as a consumer appends
  a clone of `template.content` to the document. Ordinary template content — text,
  handler-free elements, links, images, form controls, nested templates — is
  accepted.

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
