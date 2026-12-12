---
title: SPA navigation
---

SPA is FaceTheory's client-side navigation runtime. A server-rendered shell ships first (via SSR, SSG, or ISR), then `startFaceNavigation` hydrates and takes over routing on the client.

> SPA is **not** a `FaceMode` value. `FaceMode` only accepts `'ssr' | 'ssg' | 'isr'`. A Face that needs SPA behavior is delivered through one of the three server-rendered modes and the client opts into client-side routing by calling `startFaceNavigation()` from a bootstrap module.

## Client bootstrap

```typescript
import { startFaceNavigation } from '@theory-cloud/facetheory';

const controller = startFaceNavigation({
  // Optional override; omit to use the default '[data-facetheory-view]'.
  viewSelector: '[data-facetheory-view]',
});

// Programmatic navigation:
await controller.navigate('/about');

// Stop client-side routing (the browser falls back to full page loads):
controller.stop();
```

The `FaceNavigationController` returned by `startFaceNavigation` exposes `navigate(url)` and `stop()`. Hydration data from the initial render is loaded automatically through the same `loadFaceHydrationData()` path used for inline, SSG, ISR, framework-owned SSR, and caller-managed external hydration.

## Same-origin snapshot fetch

`startFaceNavigation` fetches the next page's HTML and hydration data from the same origin, parses it, and applies the new view in place. Helpers exposed for advanced use:

- `fetchFaceNavigationSnapshot(url)` — fetch raw HTML + hydration JSON.
- `parseFaceNavigationSnapshot(html)` — parse the response.
- `applyFaceNavigationSnapshot(snapshot)` — swap the rendered view in the DOM.
- `loadFaceNavigationModule(snapshot)` — load the matching client bootstrap.

These compose into the default controller behavior; most consumers do not need to call them directly.

## Stable view container

The SPA runtime requires a stable view container in your shell so it can replace the inner HTML on navigation. See [Core Patterns → Use `startFaceNavigation()` with a stable view container](../core-patterns.md#pattern-use-startfacenavigation-with-a-stable-view-container).

## When to choose SPA navigation

Pick SPA navigation when:

- The application is interaction-heavy after the initial paint.
- Subsequent route changes can be expressed as data swaps rather than full re-renders.
- You still want the deterministic SSR / SSG / ISR shell that FaceTheory provides for the first paint.

Avoid SPA navigation when:

- The site is primarily document-style content where full page loads are fine.
- You can't keep client-side and server-side render output deterministic.

## Destination Content-Security-Policy

`fetchFaceNavigationSnapshot` reads the destination response's
`Content-Security-Policy` and validates the parsed snapshot against it before
returning a snapshot. SPA navigation injects the destination's HTML into the
active document, and `fetch` cannot install the destination's CSP headers, so
content the destination policy would have blocked must not be revived under the
shell's policy. The screen runs on the serialized content that
`applyFaceNavigationSnapshot` injects, not on the fetched bytes: the destination
parse decodes character references first, so an attribute such as
`href="javascript&#58;alert(1)"` is classified as the executable `javascript:`
URL it becomes. The helper refuses a document that carries, under a policy that
blocks them:

- inline event handler attributes (`onclick` and friends)
- `javascript:` / `vbscript:` URLs in `href`, `src`, `action`, `formaction`,
  `poster`, `background`, `data`, or `xlink:href`
- script-capable `data:` documents (`text/html`, `image/svg+xml`, XHTML/XML, or
  JavaScript media types) in navigable or document-embedding attributes;
  ordinary image `data:` URLs such as inline PNG or SVG icons stay allowed
- `iframe srcdoc` documents
- inline `style` attributes or `<style>` elements
- inline `<script>` elements — an element with no `src` whose `type` is a
  JavaScript media type, `module`, or absent. The type is read the way a browser
  reads it: the parsed value, its MIME essence before the first `;`, and ASCII
  whitespace stripped. U+00A0 is not whitespace to a MIME parser, so
  `type="text/javascript\u00A0"` is a data block no engine runs and is not refused,
  while `type="text/javascript"` and `type="text/javascript "` are. A data block (`application/ld+json`,
  `application/json`, `importmap`, `text/template`, or any non-executable type) and
  an external `src` script are not inline active content and stay allowed, and an
  inline script stays allowed when it carries a nonce the destination policy names
  — the value the policy grants, matched case-sensitively, not merely a `nonce`
  attribute. A policy naming `'nonce-AAA'` therefore admits `nonce="AAA"` and
  refuses `nonce="BBB"`. Both of those content kinds are inert at the injection
  sink (`innerHTML` never executes a `script`, and head synchronization imports
  only inert JSON data blocks), so the screen is enforcing the destination policy
  on content a caller could otherwise reuse unfiltered.

A destination that complies with its own policy — including FaceTheory's
strict-CSP output — passes unchanged, and the derived policy is available on
`snapshot.csp` (with the destination's `script-src` nonce values in
`snapshot.csp.scriptNonceSources`, spelled exactly as the policy spells them
because a nonce is matched case-sensitively). The policy is read the way a browser
reads it: `script-src-attr` governs inline event handlers (falling back to
`script-src`, then `default-src`), and only a single-quoted `'unsafe-inline'`
keyword permits inline content, so a bare token, a host source such as
`unsafe-inline.example.com`, or `'unsafe-inline'` alongside a nonce, hash, or
`'strict-dynamic'` still blocks.

### Markup shape: parsed, not fetched

The screen compares attribute values the way a *parser* leaves them, so the input
shape is part of its contract rather than an assumption. Serialized parsed markup —
what `parseFaceNavigationSnapshot` produces — carries only the character references
an HTML serializer writes (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&nbsp;`); a reference a
serializer never writes (`&#58;`, `&colon;`) can only survive where no parser has
resolved it, which means the input is a response body.

That shape is readable: `faceNavigationCspMarkupShape(html)` reports
`'parsed-serialized'` or `'fetched-bytes'`. The screen uses it per attribute value, so
a caller that hands it a response body is not silently mis-screened:

- A value carrying a reference the decoder resolves (`&#58;`, `&#x3A;`, `&sol;`, …) is
  decoded first, and the decoded value is what the URL, `type`, and nonce comparisons
  see. `href="javascript&#58;alert(1)"` is therefore refused on this path for the same
  reason the parsed path refuses it. The decode happens **exactly once**, at this
  boundary, because once is what a browser performs: the comparisons downstream read
  the value it produced and never decode it again. A second pass is not a browser
  reading, and it moves values in both directions — `nonce="ab&#38;#99;d"` is `ab&#99;d`
  after one pass and `abcd` only after two (so a second decode admits inline script
  under a nonce the policy granted to another value), while
  `type="text&#38;#47;javascript"` is the inert `text&#47;javascript` after one pass and
  the executable `text/javascript` only after two (so a second decode refuses a data
  block a browser runs nothing in).
- A value carrying a reference this decoder cannot resolve (`&colon;`, which is not a
  reference a compared value can contain) is refused with a contract error naming the
  parse-then-screen path, instead of passing a value no comparison has read.
- Input that is not a markup string at all — a `Document`, a `Response`, an array —
  is a contract error, not an admission. Stringifying one of those produces text with
  no start tags, which would otherwise read as "nothing to refuse".

The ordinary parsed journey is unchanged, and is the intended path: `fetch` parses
the response before the screen sees it, and the destination's own complied-with policy
passes untouched.

### The parsed-snapshot trust boundary

Screening needs the destination's policy, and only the caller that read the
destination response holds it. A snapshot on its own therefore cannot be screened
after the fact, and `parseFaceNavigationSnapshot` does not pretend otherwise: it
records a **verdict** — `snapshot.cspScreening` — and an injection requires one.

- `'screened'` — the destination declared a `Content-Security-Policy`, it was read,
  the content cleared it, and the derived policy travels on `snapshot.csp`.
- `'no-destination-policy'` — the destination declared none, so nothing constrains
  what it serves. This is a verdict, not a skip: the caller looked and found nothing
  to enforce.
- absent — nobody looked. `applyFaceNavigationSnapshot` refuses the snapshot with an
  error that names both compositions which record a verdict, so the framework's own
  fetch path is not the only way to be screened.

There are two ways to record one, and both take the header value as read (or `null`
when the destination declares no policy):

```typescript
// Parse-time: the parse screens and records the verdict on the snapshot.
const snapshot = parseFaceNavigationSnapshot(html, {
  contentSecurityPolicy: response.headers.get('content-security-policy'),
});

// Sink-time: declare it where the content is injected instead.
applyFaceNavigationSnapshot(snapshot, {
  contentSecurityPolicy: response.headers.get('content-security-policy'),
});
```

`snapshotFaceDocument(document, { contentSecurityPolicy })` takes the same option for
a document the caller has already parsed, and `fetchFaceNavigationSnapshot` is
unchanged in use: it hands the response header to that parse, so the fetch
composition and a self-fetching caller are one screening path rather than two.

**This is a breaking change** for a caller that parsed a response itself, carried no
policy, and injected the snapshot: it now refuses instead of injecting unscreened
content. Pass the header you already hold — or `null`, when the destination really
declares none.

The sink also re-screens against the policy the snapshot carries immediately before
it writes. A snapshot is a plain mutable object, so screening when it was produced and
injecting later is a time-of-check/time-of-use gap; the sink is where the markup
actually reaches the document. The screen is a pure reading of the same strings, so a
screened snapshot passes again unchanged and one mutated into a violation after the
screen is refused. The refusal happens before the first DOM mutation, so a refused
injection leaves the document as it was.

The default controller reports a refusal through `onError`; use that hook to fall
back to a full page load (`window.location.assign(url)`) when the destination
legitimately needs content its own policy blocks. Report-only headers never
block and are ignored.

## Related docs

- [Browser hydration loader (`@theory-cloud/facetheory/client`)](../api-reference.md#browser-hydration-loader)
- [Client navigation API](../api-reference.md#client-navigation)
- [Document shell attrs](../api-reference.md#document-shell-attrs)
