// repro_THE-3798 — a script element's body when the element has `src`.
//
// The residual: the strict-CSP document validator refused any `script` element
// with a non-empty body, including one that has `src`. A browser ignores a script
// element's body when the element has a `src` attribute — the body is the code a
// document supplies in case the external asset never loads, and no user agent
// runs it — so `<script src="…">fallback</script>` was a legitimate document the
// validator refused.
//
// The parser evidence comes first, because the whole finding rests on it: a
// document parsed by a real HTML parser keeps the fallback text as the element's
// child and still executes nothing. The refused controls below are the code that
// does run, so the fix cannot become "accept a body".
//
// The inert-region reading this depends on (a script body is raw text) and the
// nonce-carried head JSON-LD allowance both stay pinned where repro_FT-R2R2-02 and
// repro_FT-R2R2-01 put them; this file pins the one shape they left refused.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import { validateStrictCspDocument } from '../../src/security.js';

function document(body: string, head = ''): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

interface Policy {
  inlineScripts?: boolean;
  inlineStyles?: boolean;
}

function refuses(html: string, policy: Policy, nonce: string | null = null): void {
  assert.throws(
    () => validateStrictCspDocument(html, { cspNonce: nonce, policy }),
    `expected the strict-CSP validator to refuse: ${html}`,
  );
}

function accepts(html: string, policy: Policy, nonce: string | null = null): void {
  assert.doesNotThrow(
    () => validateStrictCspDocument(html, { cspNonce: nonce, policy }),
    `expected the strict-CSP validator to accept: ${html}`,
  );
}

const strict: Policy = { inlineScripts: false, inlineStyles: false };

test('repro_THE-3798: a parser keeps the src script body as inert text', () => {
  // The finding's premise, read off a real parser rather than assumed: the body
  // survives as the element's child text, and the element runs nothing, because a
  // script with `src` ignores its content.
  const dom = new JSDOM(
    document('<script src="/assets/app.js">window.__fallback = 1;</script>'),
    { runScripts: 'dangerously' },
  );

  try {
    const script = dom.window.document.querySelector('script');
    assert.equal(script?.getAttribute('src'), '/assets/app.js');
    assert.equal(script?.textContent, 'window.__fallback = 1;');
    assert.equal(
      (dom.window as unknown as { __fallback?: number }).__fallback,
      undefined,
      'a script element with src must not run its body',
    );
  } finally {
    dom.window.close();
  }
});

test('repro_THE-3798: a src script with a fallback body is accepted', () => {
  // The failing-first record: each of these documents was refused before the
  // body check learned that a `src` script never runs its content.
  accepts(document('<script src="/assets/app.js">window.__fallback = 1;</script>'), strict);
  accepts(
    document('<script src="/assets/app.js" type="module">window.__fallback = 1;</script>'),
    strict,
  );
  accepts(
    document('<main>app</main>', '<script src="/assets/app.js">window.__fallback = 1;</script>'),
    strict,
  );
  // A fallback body a document spells with markup is still the script's raw text,
  // so nothing in it becomes an element.
  accepts(
    document('<script src="/assets/app.js"><div onclick="alert(1)"></div></script>'),
    { inlineScripts: false, inlineStyles: true },
  );
  // The empty-body form keeps passing, so the allowance is about the body and not
  // about the element.
  accepts(document('<script src="/assets/app.js"></script>'), strict);
  accepts(document('<script src="/assets/app.js"> </script>'), strict);
});

test('repro_THE-3798: the code that does run is still refused', () => {
  // A `src`-less script is an inline script element, whatever its body holds.
  refuses(document('<script>window.inline = 1;</script>'), strict);
  refuses(document('<script type="module">window.inline = 1;</script>'), strict);
  refuses(document('<script type="text/javascript">window.inline = 1;</script>'), strict);
  refuses(document('<script></script>'), strict);
  refuses(document('', '<script>window.inline = 1;</script>'), strict);
  // The body is not what decides it: a src-less script with a whitespace body was
  // refused before this finding and stays refused.
  refuses(document('<script> </script>'), strict);
  // Inline event handlers are active content on any element, body or no body.
  refuses(document('<button onclick="alert(1)">go</button>'), strict);
  // A `src` script whose own attributes are active is still refused.
  refuses(document('<script src="/assets/app.js" onerror="alert(1)"></script>'), strict);
  // A non-executable data block outside the head nonce allowance stays refused
  // where it is src-less, exactly as before.
  refuses(document('<script type="application/ld+json">{"a":1}</script>'), strict);
});

test('repro_THE-3798: the nonce-carried head data-block allowance is unchanged', () => {
  const jsonLd =
    '<script type="application/ld+json" nonce="n1">{"a":"<div onclick=x>"}</script>';
  accepts(document('', jsonLd), strict, 'n1');
  // Without the matching request nonce the head data block is still refused.
  refuses(document('', jsonLd), strict, 'n2');
  refuses(document('', '<script type="application/ld+json">{"a":1}</script>'), strict);
});
