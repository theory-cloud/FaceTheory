// repro_THE-3800 (nonce values) — the SPA navigation screen and the nonce a
// destination policy names.
//
// The residual: the screen asked only whether an inline `script` carried a `nonce`
// attribute, and whether the destination policy named any nonce source at all. A
// destination policy granting `'nonce-AAA'` therefore admitted an element carrying
// `nonce="BBB"` — inline script the destination's own policy blocks. The screen is
// the barrier this defeats: it is what refuses fetched content the destination
// forbade before the snapshot is handed on.
//
// The fix intersects the element's actual nonce value with the values the deciding
// directive names, so a value the policy does not grant is refused, a value it
// grants is allowed, and the intersection across multiple policies still holds.
//
// The controls pin the direction the fix could break: `'unsafe-inline'` and bare
// host sources are read exactly as before, a policy that names no nonce grants
// nothing, and case sensitivity is real — a nonce is base64, and a folded
// comparison would both admit a value the policy never named and refuse one it
// did.

import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  cspInlinePolicyFromHeader,
  validateFaceNavigationCspDocument,
} from '../../src/navigation-csp.js';
import { fetchFaceNavigationSnapshot } from '../../src/spa.js';

function navigationDocument(body: string, head = ''): string {
  return `<!doctype html><html><head><title>Next</title>${head}</head><body><main data-facetheory-view>${body}</main></body></html>`;
}

/** Screens `body` against a destination policy header. Throws on a refusal. */
function screen(body: string, header: string, head = ''): void {
  const policy = cspInlinePolicyFromHeader(header);
  assert.notEqual(policy, null, `expected a policy for: ${header}`);
  validateFaceNavigationCspDocument(navigationDocument(body, head), policy!);
}

function refused(body: string, header: string): void {
  assert.throws(
    () => screen(body, header),
    /refused to inject/,
    `expected the screen to refuse ${body} under ${header}`,
  );
}

test('repro_THE-3800: the screen matches the nonce value, not its presence', () => {
  const policy = "default-src 'self'; script-src 'nonce-AAA'; style-src 'self'";

  // The failing-first record: the destination grants `AAA`, so this element is
  // inline script it blocks, and the screen passed it before the fix.
  refused('<script nonce="BBB">window.__hy = 1;</script>', policy);
  // An absent nonce was refused before and stays refused.
  refused('<script>window.__hy = 1;</script>', policy);
  // The granted value passes: the destination ran this script or blocked it
  // itself, so the screen cannot attribute a violation to the page it served.
  screen('<script nonce="AAA">window.__hy = 1;</script>', policy);
  // A value that differs only in case is a different value.
  refused('<script nonce="aaa">window.__hy = 1;</script>', policy);
  // A prefix or a suffix of the granted value is a different value too.
  refused('<script nonce="AAAx">window.__hy = 1;</script>', policy);
  refused('<script nonce="AA">window.__hy = 1;</script>', policy);
  // The value survives a real parse, so the head path is screened on the same
  // terms as the body path.
  assert.throws(
    () => screen('', policy, '<script nonce="BBB">window.__hy = 1;</script>'),
    /refused to inject/,
  );
  screen('', policy, '<script nonce="AAA">window.__hy = 1;</script>');
});

test('repro_THE-3800: the granted values are intersected across policies', () => {
  // Every policy in a header that restricts inline scripts has to name the value.
  screen(
    '<script nonce="AAA">x()</script>',
    "script-src 'nonce-AAA', script-src 'nonce-AAA'",
  );
  refused('<script nonce="AAA">x()</script>', "script-src 'nonce-AAA', script-src 'nonce-BBB'");
  refused('<script nonce="BBB">x()</script>', "script-src 'nonce-AAA', script-src 'nonce-BBB'");
  // A policy that restricts inline scripts without naming a nonce empties the
  // intersection, so no value satisfies the screen.
  refused('<script nonce="AAA">x()</script>', "script-src 'nonce-AAA', script-src 'self'");
  refused('<script nonce="AAA">x()</script>', "script-src 'nonce-AAA', default-src 'self'");
});

test('repro_THE-3800: several granted values on one directive are all matched', () => {
  const policy = "script-src 'nonce-AAA' 'nonce-BBB' 'nonce-CCC'";
  screen('<script nonce="AAA">x()</script>', policy);
  screen('<script nonce="BBB">x()</script>', policy);
  screen('<script nonce="CCC">x()</script>', policy);
  refused('<script nonce="DDD">x()</script>', policy);
  // The deciding directive's values only: a `default-src` nonce is not consulted
  // once `script-src` is present.
  refused(
    '<script nonce="ZZZ">x()</script>',
    "default-src 'nonce-ZZZ'; script-src 'nonce-AAA'",
  );
});

test('repro_THE-3800: the derived nonce values keep the policy case', () => {
  // Base64 padding is allowed at the end and nowhere else, exactly as the CSP
  // grammar spells a nonce value.
  assert.deepEqual(
    cspInlinePolicyFromHeader("script-src 'nonce-AbC-_+/='")?.scriptNonceSources,
    ['AbC-_+/='],
  );
  // A bare token, a double-quoted token, and an empty value are not nonce sources.
  assert.deepEqual(
    cspInlinePolicyFromHeader('script-src nonce-AAA')?.scriptNonceSources,
    [],
  );
  assert.deepEqual(
    cspInlinePolicyFromHeader('script-src "nonce-AAA"')?.scriptNonceSources,
    [],
  );
  assert.deepEqual(cspInlinePolicyFromHeader("script-src 'nonce-'")?.scriptNonceSources, []);
  // A value outside the base64-value grammar is not a nonce source a browser
  // honors, so a wildcard spelling grants nothing.
  assert.deepEqual(cspInlinePolicyFromHeader("script-src 'nonce-AAA*'")?.scriptNonceSources, []);
});

test('repro_THE-3800: a wildcard spelling does not widen what is granted', () => {
  const wildcard = "script-src 'nonce-AAA*'";
  refused('<script nonce="AAA123">x()</script>', wildcard);
  refused('<script nonce="AAA*">x()</script>', wildcard);
  refused('<script nonce="AAA">x()</script>', wildcard);
  // The screen still refuses everything inline, because an invalid nonce source
  // grants nothing.
  assert.equal(cspInlinePolicyFromHeader(wildcard)?.inlineScriptsAllowed, false);
});

test('repro_THE-3800: the policy readings the screen already had are unchanged', () => {
  // No header: an absent policy restricts nothing.
  assert.equal(cspInlinePolicyFromHeader(null), null);
  // A nonce-free policy refuses a script that merely carries one.
  refused('<script nonce="AAA">x()</script>', "script-src 'self'");
  // `'unsafe-inline'` alone permits inline scripts, so the screen does not run.
  screen('<script>x()</script>', "script-src 'self' 'unsafe-inline'");
  // `'unsafe-inline'` beside a nonce is ignored, and the nonce still has to match.
  refused('<script>x()</script>', "script-src 'unsafe-inline' 'nonce-AAA'");
  screen('<script nonce="AAA">x()</script>', "script-src 'unsafe-inline' 'nonce-AAA'");
  // A data block is not executable content, so no nonce is needed.
  screen('<script type="application/ld+json">{"a":1}</script>', "script-src 'none'");
  screen('<script type="text/template"><p>row</p></script>', "script-src 'none'");
  // An external script is not inline.
  screen('<script src="/assets/app.js"></script>', "script-src 'none'");
});

test('repro_THE-3800: the end-to-end navigation path refuses a mismatched nonce', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });
  const fetcherFor = (body: string, csp: string) => async () =>
    new Response(navigationDocument(body), {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': csp,
      },
    });

  try {
    const mismatch = 'default-src \'self\'; script-src \'nonce-AAA\'';
    await assert.rejects(
      () =>
        fetchFaceNavigationSnapshot('http://localhost/next', {
          allowedOrigin: 'http://localhost',
          parser: new dom.window.DOMParser(),
          fetcher: fetcherFor('<script nonce="BBB">window.__hy = 1;</script>', mismatch),
          loadExternalHydration: false,
        }),
      /refused to inject an inline script element/,
    );

    const snapshot = await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: fetcherFor('<script nonce="AAA">window.__hy = 1;</script>', mismatch),
      loadExternalHydration: false,
    });
    assert.deepEqual(snapshot.csp?.scriptNonceSources, ['AAA']);
  } finally {
    dom.window.close();
  }
});
