// repro_FT-3 — operator-visibility-react must not render an authorized guard
// with zero authentication.
//
// The Face used to inject `guard: { state: 'authorized' }` unconditionally, so
// any anonymous client received guard-state="authorized" markup and the operator
// payload. The guard state is now decided from an accepted example operator
// session, and the operator payload is only loaded for that principal.

import assert from 'node:assert/strict';
import test from 'node:test';

import type { FaceBody } from '../../src/types.js';
import { mintExampleOperatorSession } from '../../examples/example-operator-session.js';
import { createOperatorVisibilityExampleApp } from '../../examples/operator-visibility-react/handler.js';

async function collect(body: FaceBody): Promise<string> {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  for await (const chunk of body) chunks.push(decoder.decode(chunk, { stream: true }));
  chunks.push(decoder.decode());
  return chunks.join('');
}

const operator = mintExampleOperatorSession({
  subject: 'operator_example_001',
  role: 'operator',
});
const viewer = mintExampleOperatorSession({
  subject: 'viewer_example_001',
  role: 'viewer',
});

const PAYLOAD_MARKERS = [
  'guard-state="authorized"',
  'data-operator-guard-state="authorized"',
  'Policy API',
  'Audit stream',
  'corr_example_visibility_001',
  'lag 11s',
];

test('repro_FT-3: an anonymous caller gets no authorized guard and no operator data', async () => {
  const app = createOperatorVisibilityExampleApp();
  const response = await app.handle({ method: 'GET', path: '/' });

  assert.equal(response.status, 401);
  assert.equal(response.headers['cache-control']?.[0], 'no-store');
  const body = await collect(response.body);
  assert.ok(
    body.includes('data-operator-guard-state="unauthorized"'),
    body,
  );
  for (const marker of PAYLOAD_MARKERS) {
    assert.ok(!body.includes(marker), `anonymous body leaked ${marker}`);
  }
});

test('repro_FT-3: an authenticated viewer is refused the operator surface', async () => {
  const app = createOperatorVisibilityExampleApp();
  const response = await app.handle({
    method: 'GET',
    path: '/',
    cookies: { facetheory_example_operator_session: viewer.token },
  });

  assert.equal(response.status, 403);
  const body = await collect(response.body);
  for (const marker of PAYLOAD_MARKERS) {
    assert.ok(!body.includes(marker), `viewer body leaked ${marker}`);
  }
});

test('repro_FT-3: a tampered operator session is treated as anonymous', async () => {
  const app = createOperatorVisibilityExampleApp();
  const response = await app.handle({
    method: 'GET',
    path: '/',
    cookies: {
      facetheory_example_operator_session: `${operator.token.slice(0, -2)}xx`,
    },
  });

  assert.equal(response.status, 401);
  assert.ok(
    (await collect(response.body)).includes(
      'data-operator-guard-state="unauthorized"',
    ),
  );
});

test('repro_FT-3: an accepted operator session keeps the intended journey', async () => {
  const app = createOperatorVisibilityExampleApp();
  const response = await app.handle({
    method: 'GET',
    path: '/',
    cookies: { facetheory_example_operator_session: operator.token },
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control']?.[0], 'no-store');
  const body = await collect(response.body);
  assert.ok(body.includes('data-example="operator-visibility-react"'), body);
  assert.ok(body.includes('data-operator-guard-state="authorized"'), body);
  assert.ok(
    body.includes('facetheory-stitch-guarded-operator-shell-authorized'),
    body,
  );
  assert.ok(body.includes('corr_example_visibility_001'), body);
  assert.ok(body.includes('facetheory-stitch-health-row'), body);
});
