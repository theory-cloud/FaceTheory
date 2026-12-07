// repro_FT-2 — the control-plane preset must not serve the staff plane to
// anonymous callers.
//
// The preset is the curriculum for gated control-plane sections, so its gate is
// the lesson: a request without an accepted operator session is refused, an
// authenticated-but-unauthorized principal is refused differently, and an
// accepted operator session still reads the sections. The positive and negative
// journeys are asserted together so a future "always authorize" shortcut fails.

import assert from 'node:assert/strict';
import test from 'node:test';

import type { FaceBody } from '../../src/types.js';
import { createControlPlanePresetApp } from '../../examples/control-plane-preset/render.js';
import { mintExampleOperatorSession } from '../../examples/example-operator-session.js';

const SECTION_AGENTS = '/_facetheory/control-plane/sections/root-0/agents';
const SECTION_OPERATIONS =
  '/_facetheory/control-plane/sections/root-0/operations';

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

async function anonymousSection(): Promise<{
  status: number;
  body: string;
}> {
  const app = createControlPlanePresetApp('relaxed', 'client-fill');
  const response = await app.handle({ method: 'GET', path: SECTION_AGENTS });
  return { status: response.status, body: await collect(response.body) };
}

test('repro_FT-2: an anonymous caller is refused the staff shell', async () => {
  const app = createControlPlanePresetApp('relaxed', 'client-fill');
  const response = await app.handle({ method: 'GET', path: '/' });

  assert.equal(response.status, 401);
  const body = await collect(response.body);
  assert.ok(!body.includes('bounded agents loaded'), body);
  assert.ok(!body.includes('Recent operations'), body);
  assert.ok(body.includes('Unauthorized'), body);
  assert.equal(response.headers['www-authenticate']?.[0], 'ExampleOperatorSession');
});

test('repro_FT-2: an anonymous caller cannot read a staff section', async () => {
  const anonymous = await anonymousSection();

  assert.equal(anonymous.status, 401);
  assert.ok(!anonymous.body.includes('bounded agents loaded'), anonymous.body);
  assert.ok(anonymous.body.includes('Unauthorized'), anonymous.body);
});

test('repro_FT-2: an authenticated viewer still cannot read the staff plane', async () => {
  const app = createControlPlanePresetApp('relaxed', 'client-fill');
  const response = await app.handle({
    method: 'GET',
    path: '/',
    cookies: { facetheory_example_operator_session: viewer.token },
  });

  assert.equal(response.status, 403);
  const body = await collect(response.body);
  assert.ok(!body.includes('bounded agents loaded'), body);
  assert.ok(body.includes('Forbidden'), body);
});

test('repro_FT-2: an accepted operator session keeps the intended journey', async () => {
  const app = createControlPlanePresetApp('relaxed', 'client-fill');
  const page = await app.handle({
    method: 'GET',
    path: '/',
    cookies: { facetheory_example_operator_session: operator.token },
  });

  assert.equal(page.status, 200);
  const body = await collect(page.body);
  assert.ok(body.includes('Theory Cloud control-plane preset'), body);
  assert.ok(!body.includes('bounded agents loaded'), body);

  const agents = await app.handle({
    method: 'GET',
    path: SECTION_AGENTS,
    cookies: { facetheory_example_operator_session: operator.token },
  });
  assert.equal(agents.status, 200);
  assert.ok((await collect(agents.body)).includes('bounded agents loaded'));

  const operations = await app.handle({
    method: 'GET',
    path: SECTION_OPERATIONS,
    cookies: { facetheory_example_operator_session: operator.token },
  });
  assert.equal(operations.status, 200);
  assert.ok((await collect(operations.body)).includes('<li>deploy</li>'));
});

test('repro_FT-2: a tampered session cookie is refused', async () => {
  const app = createControlPlanePresetApp('relaxed', 'client-fill');
  const tampered = `${operator.token.slice(0, -2)}xx`;
  const response = await app.handle({
    method: 'GET',
    path: '/',
    cookies: { facetheory_example_operator_session: tampered },
  });

  assert.equal(response.status, 401);
  assert.ok(!(await collect(response.body)).includes('bounded agents loaded'));
});
