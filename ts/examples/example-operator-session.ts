// Example-only operator session verification.
//
// WHAT THIS IS: the reference curriculum for a gated surface. FaceTheory never
// owns authentication, so the examples must show the shape a host uses: resolve
// a credential, decide the principal, and let the framework render whatever the
// host decided. This module is that host, in miniature, and nothing more.
//
// WHAT THIS IS NOT: an identity provider, a login flow, or a secret store.
// Credential *issuance* is deliberately outside the examples - a real host mints
// sessions from its own IdP (for Theory Cloud that is Autheory) and the example
// only ever verifies a credential the caller already holds.
//
// The signing key below is a public, in-tree constant. It is watermarked rather
// than removed because the example must be runnable from a clean checkout with
// no operator-supplied configuration and no ambient environment variables: a
// deployment env knob here would be exactly the anti-pattern this milestone
// removes. Anyone with this repository can mint an "operator" session for these
// examples, which is why this module lives under `ts/examples/`, is not exported
// from the package, and is not reachable from any production build or serve
// path.

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { CookieMap, FaceRequest } from '@theory-cloud/facetheory';

/** Cookie name the examples read. A host integration would use its own. */
export const EXAMPLE_OPERATOR_SESSION_COOKIE =
  'facetheory_example_operator_session';

/**
 * EXAMPLE ONLY - NOT A SECRET. Public by construction: it is committed, and the
 * scan curriculum says so out loud so nobody mistakes the example for a
 * hardened deployment. A real host verifies credentials it did not sign.
 */
export const EXAMPLE_ONLY_OPERATOR_SESSION_KEY =
  'facetheory-example-only-operator-session-key-not-a-secret-do-not-reuse';

/** Example roles: an operator may read the staff plane, a viewer may not. */
export type ExampleOperatorRole = 'operator' | 'viewer';

export interface ExampleOperatorSession {
  readonly subject: string;
  readonly role: ExampleOperatorRole;
  readonly tenant: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export type ExampleOperatorSessionRefusalReason =
  | 'missing-session'
  | 'malformed-session'
  | 'tampered-session'
  | 'expired-session';

export type ExampleOperatorSessionResult =
  | { readonly ok: true; readonly session: ExampleOperatorSession }
  | {
      readonly ok: false;
      readonly reason: ExampleOperatorSessionRefusalReason;
      readonly status: 401;
    };

export interface MintExampleOperatorSessionInput {
  subject: string;
  role: ExampleOperatorRole;
  tenant?: string;
  now?: number;
  ttlSeconds?: number;
}

export interface MintedExampleOperatorSession {
  session: ExampleOperatorSession;
  token: string;
  cookieHeader: string;
}

const TOKEN_VERSION = 1;
const DEFAULT_TENANT = 'example-tenant';
const DEFAULT_TTL_SECONDS = 3600;
const TOKEN_CONTEXT = 'facetheory:examples:operator-session:v1';

interface SessionClaims {
  v: typeof TOKEN_VERSION;
  sub: string;
  role: ExampleOperatorRole;
  tenant: string;
  iat: number;
  exp: number;
}

export function mintExampleOperatorSession(
  input: MintExampleOperatorSessionInput,
): MintedExampleOperatorSession {
  const nowMs = Math.trunc(input.now ?? Date.now());
  const ttlSeconds = Math.trunc(input.ttlSeconds ?? DEFAULT_TTL_SECONDS);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new TypeError('example operator session needs a valid timestamp');
  }
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new TypeError('example operator session ttlSeconds must be positive');
  }
  if (input.role !== 'operator' && input.role !== 'viewer') {
    throw new TypeError('example operator session role must be operator or viewer');
  }

  const subject = input.subject.trim();
  if (!subject) {
    throw new TypeError('example operator session subject must not be empty');
  }
  const tenant = (input.tenant ?? DEFAULT_TENANT).trim();
  if (!tenant) {
    throw new TypeError('example operator session tenant must not be empty');
  }

  const claims: SessionClaims = {
    v: TOKEN_VERSION,
    sub: subject,
    role: input.role,
    tenant,
    iat: nowMs,
    exp: nowMs + ttlSeconds * 1000,
  };
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url',
  );
  const token = `${payload}.${signPayload(payload)}`;

  return {
    session: {
      subject: claims.sub,
      role: claims.role,
      tenant: claims.tenant,
      issuedAtMs: claims.iat,
      expiresAtMs: claims.exp,
    },
    token,
    cookieHeader: `${EXAMPLE_OPERATOR_SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttlSeconds}`,
  };
}

export function acceptExampleOperatorSession(
  request: Pick<FaceRequest, 'cookies'> | { cookies?: CookieMap | undefined },
  options: { now?: number } = {},
): ExampleOperatorSessionResult {
  const raw = firstCookie(
    request.cookies,
    EXAMPLE_OPERATOR_SESSION_COOKIE,
  );
  if (raw === undefined) {
    return { ok: false, reason: 'missing-session', status: 401 };
  }

  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'malformed-session', status: 401 };
  }
  const [payload, signature] = parts as [string, string];
  if (!constantTimeEqual(signature, signPayload(payload))) {
    return { ok: false, reason: 'tampered-session', status: 401 };
  }

  const claims = parseClaims(payload);
  if (claims === null) {
    return { ok: false, reason: 'malformed-session', status: 401 };
  }

  const nowMs = Math.trunc(options.now ?? Date.now());
  if (claims.exp <= nowMs) {
    return { ok: false, reason: 'expired-session', status: 401 };
  }

  return {
    ok: true,
    session: {
      subject: claims.sub,
      role: claims.role,
      tenant: claims.tenant,
      issuedAtMs: claims.iat,
      expiresAtMs: claims.exp,
    },
  };
}

/** Cookie map form used by tests and by an authorized-request helper. */
export function exampleOperatorSessionCookies(
  token: string,
): CookieMap {
  return { [EXAMPLE_OPERATOR_SESSION_COOKIE]: token };
}

function signPayload(payload: string): string {
  return createHmac('sha256', EXAMPLE_ONLY_OPERATOR_SESSION_KEY)
    .update(TOKEN_CONTEXT)
    .update('\0')
    .update(payload)
    .digest('base64url');
}

function parseClaims(payload: string): SessionClaims | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Partial<SessionClaims>;
  if (
    candidate.v !== TOKEN_VERSION ||
    typeof candidate.sub !== 'string' ||
    candidate.sub.length === 0 ||
    (candidate.role !== 'operator' && candidate.role !== 'viewer') ||
    typeof candidate.tenant !== 'string' ||
    candidate.tenant.length === 0 ||
    !Number.isSafeInteger(candidate.iat) ||
    !Number.isSafeInteger(candidate.exp)
  ) {
    return null;
  }
  return candidate as SessionClaims;
}

function firstCookie(
  cookies: CookieMap | undefined,
  name: string,
): string | undefined {
  const value = cookies?.[name];
  if (typeof value !== 'string') return undefined;
  return value.length === 0 ? undefined : value;
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}
