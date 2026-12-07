// repro_FT-5 — an unconfigured ISR tenant must be a deliberate client error,
// not a client-triggerable 500.
//
// A request that carries a tenant-boundary header (x-tenant-id,
// x-facetheory-tenant) against an ISR Face with no trusted tenantKey used to
// throw a plain Error out of the ISR runtime, which the app error boundary
// answered with 500. Anyone could therefore force server errors on a healthy
// deployment. The boundary is a request-contract problem: 400, with the same
// safe body the framework uses for other client errors, while the trusted-header
// stripping contract stays the documented edge responsibility.

import assert from 'node:assert/strict';
import test from 'node:test';

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { handler as isrBlockingHandler } from '../../examples/isr-blocking/handler.js';

function event(headers: Record<string, string>, requestId: string) {
  return {
    rawPath: '/news/home',
    headers,
    requestContext: {
      http: { method: 'GET', path: '/news/home' },
      requestId,
    },
  };
}

test('repro_FT-5: an unconfigured x-tenant-id is refused with 400, not 500', async () => {
  const response = await isrBlockingHandler(
    event({ 'x-tenant-id': 'tenant-unconfigured' }, 'ft5-tenant-header'),
  );

  assert.equal(response.statusCode, 400);
  const body = response.body ?? '';
  assert.ok(body.includes('Bad Request'), body);
  assert.equal(body.includes('Internal Server Error'), false);
});

test('repro_FT-5: an unconfigured x-facetheory-tenant is refused with 400', async () => {
  const response = await isrBlockingHandler(
    event(
      { 'x-facetheory-tenant': 'tenant-unconfigured' },
      'ft5-tenant-alias-header',
    ),
  );

  assert.equal(response.statusCode, 400);
  assert.ok((response.body ?? '').includes('Bad Request'));
});

test('repro_FT-5: the refusal does not poison or populate the cache', async () => {
  const refused = await isrBlockingHandler(
    event({ 'x-tenant-id': 'tenant-unconfigured' }, 'ft5-refused'),
  );
  assert.equal(refused.statusCode, 400);

  const healthy = await isrBlockingHandler(event({}, 'ft5-healthy'));
  assert.equal(healthy.statusCode, 200);
  assert.equal(healthy.headers?.['x-facetheory-isr'], 'miss');
  assert.ok((healthy.body ?? '').includes('<h1>home</h1>'));
});

test('repro_FT-5: the trusted-header stripping contract stays documented', async () => {
  const readme = await readFile(
    path.resolve('examples/isr-blocking/README.md'),
    'utf8',
  );

  assert.match(readme, /x-tenant-id/);
  assert.match(readme, /strip/i);
  assert.match(readme, /400/);
});
