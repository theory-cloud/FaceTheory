// repro_ADV-666-01 — the example keys bind a sidecar to a session; they do not
// resist forgery.
//
// The strict-CSP examples ship watermarked public constants. The review finding
// was a wording defect: the example transport described the sidecar/session pair
// as if a public key could distinguish a forged pair from an issued one. It
// cannot, and the same cookie/token minting this test performs is what any
// reader of the source can do.
//
// This is the failing-first record for the *claim*, so it pins both halves:
//
//   1. replay binding holds — a sidecar written for one session is refused with
//      `wrong-variant` for another session, which is the property the examples
//      are allowed to claim; and
//   2. forgery resistance does not hold — a session cookie signed with the
//      public example constant is accepted as a session, so the constant cannot
//      be presented as a secret. The docs and the example module now say exactly
//      this, and `ts/examples/example-hydration-session.ts` names the boundary a
//      deployment has to supply.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createHmac, randomUUID } from 'node:crypto';

import {
  InMemoryHtmlStore,
  SsrHydrationSidecarError,
  createSsrHydrationSidecarStore,
} from '@theory-cloud/facetheory';

import {
  EXAMPLE_HYDRATION_SESSION_COOKIE,
  EXAMPLE_HYDRATION_SESSION_TTL_SECONDS,
  EXAMPLE_ONLY_HYDRATION_SESSION_KEY,
  EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET,
  establishExampleHydrationSession,
  exampleHydrationVariant,
} from '../../examples/example-hydration-session.js';

const SESSION_CONTEXT = 'facetheory:examples:hydration-session:v1';

/** Mints a session cookie exactly the way the example module does. */
function forgeSessionCookie(nowMs: number): string {
  const claims = `${randomUUID()}.${nowMs}.${nowMs + EXAMPLE_HYDRATION_SESSION_TTL_SECONDS * 1000}`;
  const payload = Buffer.from(claims, 'utf8').toString('base64url');
  const signature = createHmac('sha256', EXAMPLE_ONLY_HYDRATION_SESSION_KEY)
    .update(SESSION_CONTEXT)
    .update('\0')
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

test('repro_ADV-666-01: the example signing constants are public, watermarked values', () => {
  // If either constant ever became a real secret, the examples would stop
  // running from a clean checkout, and the wording this finding corrected would
  // silently become true. Pin the honest shape instead.
  assert.equal(
    EXAMPLE_ONLY_HYDRATION_SESSION_KEY,
    'facetheory-example-only-hydration-session-key-not-a-secret-do-not-reuse',
  );
  assert.equal(
    EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET,
    'facetheory-example-only-strict-csp-sidecar-signing-key-not-a-secret-do-not-reuse',
  );
  assert.match(EXAMPLE_ONLY_HYDRATION_SESSION_KEY, /not-a-secret/);
  assert.match(EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET, /not-a-secret/);
});

test('repro_ADV-666-01: a session cookie minted from the public key is accepted as a session', () => {
  const nowMs = Date.now();
  const forged = forgeSessionCookie(nowMs);

  const accepted = establishExampleHydrationSession({
    cookies: { [EXAMPLE_HYDRATION_SESSION_COOKIE]: forged },
    now: nowMs,
  });
  assert.equal(accepted.sessionId, forged);
  assert.equal(
    accepted.setCookie,
    null,
    'a forged cookie must be accepted, because the key is public',
  );
  const variant = exampleHydrationVariant({
    cookies: { [EXAMPLE_HYDRATION_SESSION_COOKIE]: forged },
  }) as { hydrationSession?: string | null };
  assert.equal(variant.hydrationSession, forged);

  // Negative control: the signature still refuses a malformed cookie, which is
  // the only property the constant actually adds.
  const malformed = establishExampleHydrationSession({
    cookies: { [EXAMPLE_HYDRATION_SESSION_COOKIE]: forged.slice(0, -4) },
    now: nowMs,
  });
  assert.notEqual(malformed.setCookie, null);
  assert.notEqual(malformed.sessionId, forged);
});

test('repro_ADV-666-01: the sidecar is bound to the session, and the binding is a comparison', async () => {
  const nowMs = Date.now();
  const store = createSsrHydrationSidecarStore({
    htmlStore: new InMemoryHtmlStore(),
    signingSecret: EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET,
    now: () => nowMs,
  });

  const sessionA = forgeSessionCookie(nowMs);
  const sessionB = forgeSessionCookie(nowMs);

  const stored = await store.write({
    data: { plane: 'staff', tenant: 'example' },
    variant: { hydrationSession: sessionA },
  });

  const matching = await store.read({
    token: stored.token,
    variant: { hydrationSession: sessionA },
  });
  assert.deepEqual(matching.data, { plane: 'staff', tenant: 'example' });
  assert.equal(matching.variantHash, stored.variantHash);

  await assert.rejects(
    () => store.read({ token: stored.token, variant: { hydrationSession: sessionB } }),
    (error: unknown) => {
      assert.ok(error instanceof SsrHydrationSidecarError);
      assert.equal(error.reason, 'wrong-variant');
      return true;
    },
  );

  await assert.rejects(
    () => store.read({ token: stored.token, variant: { hydrationSession: null } }),
    (error: unknown) => {
      assert.ok(error instanceof SsrHydrationSidecarError);
      assert.equal(error.reason, 'wrong-variant');
      return true;
    },
  );
});
