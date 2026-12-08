// Example-only hydration session binding for the strict-CSP sidecar examples.
//
// WHAT THIS IS: the transport half of the strict-CSP hydration contract. The
// examples render with `ssrHydrationSidecars`, so the render payload lives at a
// signed same-origin URL instead of an inline script. A signed URL alone is a
// bearer credential: anyone who observes it could replay it from a second
// client. Binding the sidecar to a per-visitor session cookie closes that: the
// token's request variant includes the session, so a replay without the cookie
// is a variant mismatch and the framework answers 404.
//
// WHAT THIS IS NOT: authentication, and not a security boundary. The session
// here identifies a browsing session, not a principal - operator identity is
// `example-operator-session.ts`, and a real deployment establishes this session
// in its own transport middleware (or reuses the session its IdP already set).
//
// The signing keys below are public, in-tree constants. They are watermarked
// rather than removed because the examples must run from a clean checkout with
// no operator-supplied configuration and no environment knob: a deployment env
// knob here is exactly the anti-pattern this milestone removes. A real
// deployment supplies its own secret from its configuration store, which is a
// host responsibility the example states instead of pretending to satisfy.
//
// The property these examples demonstrate, and the only one they carry, is
// REPLAY BINDING: the sidecar token's variant hash is derived from the session
// cookie, so a client that presents the URL without that cookie - or with a
// different one - is a variant mismatch and the framework answers 404. Because
// both example keys are public, this is not FORGERY RESISTANCE: a reader of this
// source can mint a session cookie and the matching sidecar token themselves.
// A public example constant cannot make a forged pair distinguishable from an
// issued one, and claiming otherwise would teach the opposite of the host
// responsibility above. `repro_ADV-666-01` pins both halves of that statement.

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import type {
  CookieMap,
  FaceApp,
  FaceHeaders,
  FaceRequest,
  FaceResponse,
  SsrHydrationSidecarVariantInput,
} from '@theory-cloud/facetheory';

/** Cookie the strict-CSP examples set on the document response. */
export const EXAMPLE_HYDRATION_SESSION_COOKIE =
  'facetheory_example_hydration_session';

/**
 * EXAMPLE ONLY - NOT A SECRET. The session cookie is signed with this public
 * constant. The signature keeps a *malformed* cookie from being read as a
 * session; it does not keep a *forged* one out, because the key is in this file.
 * What the constant demonstrates is the binding between the sidecar URL and the
 * cookie, and a deployment that wants the signature to mean something supplies
 * its own secret.
 */
export const EXAMPLE_ONLY_HYDRATION_SESSION_KEY =
  'facetheory-example-only-hydration-session-key-not-a-secret-do-not-reuse';

/**
 * EXAMPLE ONLY - NOT A SECRET. The strict-CSP sidecar token is signed with this
 * public constant. It replaces the literal each example used to ship, which read
 * like a secret while being just as public; the honest form is a name and a note
 * that says so. Anyone can sign a token with it, so the token proves which
 * variant a sidecar belongs to and nothing about who asked for it. A deployment
 * supplies its own sidecar secret from its configuration store.
 */
export const EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET =
  'facetheory-example-only-strict-csp-sidecar-signing-key-not-a-secret-do-not-reuse';

/** Session lifetime used by the examples. */
export const EXAMPLE_HYDRATION_SESSION_TTL_SECONDS = 900;

const SESSION_CONTEXT = 'facetheory:examples:hydration-session:v1';

export interface EstablishedExampleHydrationSession {
  /** Signed cookie value the sidecar fetch must present. */
  sessionId: string;
  /** Set-Cookie header to emit, or null when the request already had a session. */
  setCookie: string | null;
}

export function establishExampleHydrationSession(input: {
  cookies?: CookieMap | undefined;
  now?: number;
}): EstablishedExampleHydrationSession {
  const nowMs = Math.trunc(input.now ?? Date.now());
  const existing = input.cookies?.[EXAMPLE_HYDRATION_SESSION_COOKIE];
  if (typeof existing === 'string' && verifySessionToken(existing, nowMs)) {
    return { sessionId: existing, setCookie: null };
  }

  const sessionId = signSessionToken(nowMs);
  return {
    sessionId,
    setCookie: `${EXAMPLE_HYDRATION_SESSION_COOKIE}=${sessionId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${EXAMPLE_HYDRATION_SESSION_TTL_SECONDS}`,
  };
}

/**
 * Sidecar request variant shared by the document render and the sidecar fetch.
 *
 * Only the session cookie participates. The framework's default variant ignores
 * cookies entirely so attacker-tossed cookies cannot break hydration; the
 * examples deliberately bind to this one cookie, which the transport sets with
 * `Path=/` before the first render and which the browser therefore repeats on
 * the sidecar fetch.
 */
export function exampleHydrationVariant(request: {
  cookies?: CookieMap | undefined;
}): SsrHydrationSidecarVariantInput {
  const raw = request.cookies?.[EXAMPLE_HYDRATION_SESSION_COOKIE];
  const accepted =
    typeof raw === 'string' && verifySessionToken(raw, Date.now()) ? raw : null;
  return { hydrationSession: accepted };
}

/**
 * Serves a strict-CSP example request the way its transport must: establish (or
 * accept) the per-visitor session, hand the app a request that carries it, and
 * emit the Set-Cookie on the way out.
 */
export async function handleWithExampleHydrationSession(
  app: FaceApp,
  request: FaceRequest,
): Promise<FaceResponse> {
  const incoming = request.cookies ?? cookieFromHeaders(request.headers);
  const established = establishExampleHydrationSession({ cookies: incoming });
  const cookies: CookieMap = {
    ...incoming,
    [EXAMPLE_HYDRATION_SESSION_COOKIE]: established.sessionId,
  };

  const response = await app.handle({ ...request, cookies });
  if (established.setCookie === null) return response;

  const setCookie = established.setCookie;
  const headers: FaceHeaders = { ...response.headers };
  headers['set-cookie'] = [...(headers['set-cookie'] ?? []), setCookie];
  return { ...response, headers, cookies: headers['set-cookie'] };
}

/**
 * A Node transport forwards the `cookie` header, not a parsed map. The examples
 * accept either form so a test can drive the app directly.
 */
function cookieFromHeaders(headers: FaceHeaders | undefined): CookieMap {
  const out: CookieMap = {};
  const raw = headers?.['cookie'] ?? headers?.['Cookie'];
  const values = Array.isArray(raw) ? raw : raw === undefined ? [] : [String(raw)];
  for (const value of values) {
    for (const part of value.split(';')) {
      const separator = part.indexOf('=');
      if (separator <= 0) continue;
      const name = part.slice(0, separator).trim();
      if (!name) continue;
      out[name] = part.slice(separator + 1).trim();
    }
  }
  return out;
}

function signSessionToken(nowMs: number): string {
  const claims = `${randomUUID()}.${nowMs}.${nowMs + EXAMPLE_HYDRATION_SESSION_TTL_SECONDS * 1000}`;
  const payload = Buffer.from(claims, 'utf8').toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verifySessionToken(token: string, nowMs: number): boolean {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [payload, signature] = parts as [string, string];
  if (!constantTimeEqual(signature, sign(payload))) return false;

  const claims = Buffer.from(payload, 'base64url').toString('utf8').split('.');
  if (claims.length !== 3) return false;
  const expiresAt = Number(claims[2]);
  return Number.isSafeInteger(expiresAt) && expiresAt > nowMs;
}

function sign(payload: string): string {
  return createHmac('sha256', EXAMPLE_ONLY_HYDRATION_SESSION_KEY)
    .update(SESSION_CONTEXT)
    .update('\0')
    .update(payload)
    .digest('base64url');
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}
