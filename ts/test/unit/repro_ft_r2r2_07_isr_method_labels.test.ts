// repro_FT-R2R2-07 — ISR bypass telemetry tags a bounded method label.
//
// The residual: `facetheory.isr.cache_bypass` carried the raw request method as a
// metric tag while its `reason` tag was derived from the normalized method, so a
// padded or lower-case method produced a `method` label of its own and a caller
// could mint one metric series per spelling. A method is caller input: the tag is
// now the same bounded label the cache identity normalizes to (`GET`, `HEAD`,
// `POST`, …) and anything else collapses to `OTHER`.
//
// The useful telemetry is preserved in the same test: the reason tag still
// distinguishes a body-bearing `GET` from a method the cache does not represent,
// and the ordinary paths still emit.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createFaceApp } from '../../src/app.js';
import { InMemoryHtmlStore, InMemoryIsrMetaStore } from '../../src/isr.js';
import type { FaceMetricRecord } from '../../src/types.js';

const SANCTIONED_METHOD_LABELS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'TRACE',
  'CONNECT',
  'OTHER',
]);

function createApp(metrics: FaceMetricRecord[]) {
  return createFaceApp({
    faces: [
      {
        route: '/submit',
        mode: 'isr',
        revalidateSeconds: 60,
        render: () => ({ html: '<main>ok</main>' }),
      },
    ],
    observability: {
      metric: (record) => {
        metrics.push(record);
      },
    },
    isr: { htmlStore: new InMemoryHtmlStore(), metaStore: new InMemoryIsrMetaStore() },
  });
}

function bypassMethods(metrics: FaceMetricRecord[]): string[] {
  return metrics
    .filter((entry) => entry.name === 'facetheory.isr.cache_bypass')
    .map((entry) => String(entry.tags?.method ?? ''));
}

test('repro_FT-R2R2-07: every bypass method label is bounded', async () => {
  const metrics: FaceMetricRecord[] = [];
  const app = createApp(metrics);

  // A caller walking spellings of one method: case, padding, and an arbitrary
  // string. Before the fix each spelling was its own `method` tag value.
  const methods = [
    'post',
    'POST',
    'Post',
    ' post ',
    'pOsT\t',
    'BREW',
    'X'.repeat(512),
  ];

  for (const method of methods) {
    const response = await app.handle({ method, path: '/submit' });
    assert.equal(response.status, 200, `${JSON.stringify(method)} must still render`);
  }

  const labels = bypassMethods(metrics);
  assert.equal(labels.length, methods.length, 'every bypass emitted one metric');
  for (const label of labels) {
    assert.ok(
      SANCTIONED_METHOD_LABELS.has(label),
      `bypass method label ${JSON.stringify(label)} must be one of the bounded labels`,
    );
  }

  // The normalization is the cache identity's normalization, so spellings of the
  // same method collapse onto one label.
  assert.deepEqual(labels.slice(0, 5), ['POST', 'POST', 'POST', 'POST', 'POST']);
  assert.deepEqual(labels.slice(5), ['OTHER', 'OTHER']);

  // A padded `GET` is the shareable identity, so it is not a bypass at all: it
  // caches, and the regeneration metric labels it `GET`.
  const cached = await app.handle({ method: 'get\n', path: '/submit' });
  assert.equal(cached.headers['x-facetheory-isr']?.[0], 'miss');
  assert.equal(bypassMethods(metrics).length, methods.length);
});

test('repro_FT-R2R2-07: the reason tag still separates a body from a method', async () => {
  const metrics: FaceMetricRecord[] = [];
  const app = createApp(metrics);

  await app.handle({
    method: ' get ',
    path: '/submit',
    body: new TextEncoder().encode('{"a":1}'),
  });
  await app.handle({ method: 'delete', path: '/submit' });

  const bypasses = metrics.filter((entry) => entry.name === 'facetheory.isr.cache_bypass');
  assert.deepEqual(
    bypasses.map((entry) => ({ method: entry.tags?.method, reason: entry.tags?.reason })),
    [
      // A padded, lower-case `GET` with a body: the method is a label, and the
      // body is what made the request unshareable.
      { method: 'GET', reason: 'request-body' },
      { method: 'DELETE', reason: 'method' },
    ],
  );
});

test('repro_FT-R2R2-07: the other ISR metrics carry the same bounded label', async () => {
  const metrics: FaceMetricRecord[] = [];
  const app = createApp(metrics);

  // A shareable request emits a regeneration metric; its method tag must be the
  // normalized label too, not the caller's spelling.
  const response = await app.handle({ method: ' get ', path: '/submit' });
  assert.equal(response.headers['x-facetheory-isr']?.[0], 'miss');

  const regeneration = metrics.filter((entry) => entry.name === 'facetheory.isr.regeneration_ms');
  assert.equal(regeneration.length, 1);
  assert.equal(regeneration[0]?.tags?.method, 'GET');
  assert.equal(regeneration[0]?.tags?.outcome, 'success');
});
