// repro_occ_735978c2b7da and repro_occ_b4539d952a2e — the two queued
// adapter-parity scan rows, re-proved against this tree.
//
// Both rows were triaged `SCAN_OPEN_QUEUED` on 2026-12-07 with conditional
// wording ("if the Svelte operator panels bind caller-supplied provenance hrefs
// directly", "if the Vue and Svelte breadcrumb primitives bind the path
// directly"). Neither condition holds: the Svelte provenance sanitizer landed
// 2026-10-18 in `d449246` and the breadcrumb sanitizer in `28b25f4`, both
// ancestors of the packet's recorded base `8f85e77`.
//
// These tests are the repro of each row's stated shape across the adapters the
// row names, so a future change that stops routing a href through the shared
// policy fails by name rather than only in a snapshot.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createFaceApp } from '../../src/app.js';
import {
  createVueFace,
  h,
} from '../../src/vue/index.js';
import {
  Breadcrumb as VueBreadcrumb,
  PageFrame as VuePageFrame,
  type BreadcrumbNode,
} from '../../src/vue/stitch-shell/index.js';
import { withSvelteSsrFixtureRenderer } from '../helpers/svelte-ssr-fixtures.js';

/** Hostile-plus-safe crumb set shared by both adapters. */
const HOSTILE_CRUMBS: BreadcrumbNode[] = [
  { key: 'js', label: 'JsCrumb', path: 'javascript:alert(1)' },
  { key: 'data', label: 'DataCrumb', path: 'data:text/html,<b>x</b>' },
  { key: 'obfuscated', label: 'ObfuscatedCrumb', path: 'java\tscript:alert(1)' },
  { key: 'vbscript', label: 'VbCrumb', path: 'vbscript:msgbox(1)' },
  { key: 'safe', label: 'SafeCrumb', path: '/partners' },
];

async function renderVue(vnode: ReturnType<typeof h>): Promise<string> {
  const app = createFaceApp({
    faces: [createVueFace({ route: '/', mode: 'ssr', render: () => vnode })],
  });
  const response = await app.handle({ method: 'GET', path: '/' });
  assert.equal(response.status, 200);
  return new TextDecoder().decode(response.body as Uint8Array);
}

function assertCrumbsAreInert(body: string, adapter: string): void {
  for (const scheme of ['javascript:', 'data:text/html', 'vbscript:']) {
    assert.equal(
      body.includes(scheme),
      false,
      `${adapter} breadcrumb must not emit a ${scheme} destination`,
    );
  }
  // The label survives as inert text, so the trail is still readable.
  for (const label of ['JsCrumb', 'DataCrumb', 'VbCrumb', 'SafeCrumb']) {
    assert.ok(body.includes(label), `${adapter} breadcrumb must still render ${label}`);
  }
  assert.ok(body.includes('href="/partners"'), `${adapter} keeps the safe crumb navigable`);
}

test('repro_occ_b4539d952a2e: Vue breadcrumb destinations are screened before they render', async () => {
  const body = await renderVue(h(VueBreadcrumb, { items: HOSTILE_CRUMBS }));
  assertCrumbsAreInert(body, 'Vue');
});

test('repro_occ_b4539d952a2e: the Vue page frame screens the trail it derives', async () => {
  const body = await renderVue(
    h(VuePageFrame, { breadcrumbs: HOSTILE_CRUMBS, title: 'Crumbs' }),
  );
  assertCrumbsAreInert(body, 'Vue page frame');
});

test('repro_occ_b4539d952a2e: Svelte breadcrumb destinations are screened before they render', async () => {
  await withSvelteSsrFixtureRenderer(async (renderer) => {
    const rendered = await renderer.render({
      componentPath: 'src/svelte/stitch-shell/Breadcrumb.svelte',
      props: { items: HOSTILE_CRUMBS },
    });
    assertCrumbsAreInert(rendered.htmlByMode.ssr, 'Svelte');
  });
});

test('repro_occ_735978c2b7da: Svelte operator panels screen provenance hrefs', async () => {
  // The rows named HealthStatusPanel, VisibilityMatrix and MetadataBadgeGroup.
  // Each receives provenance metadata and must not emit an executable href,
  // while the provenance source stays visible as inert text.
  const provenance = {
    source: 'release-manifest',
    sourceId: 'rel_20261208',
    href: 'javascript:alert(1)',
    observedAt: '2026-12-08T00:00:00.000Z',
  };

  await withSvelteSsrFixtureRenderer(async (renderer) => {
    const health = await renderer.render({
      componentPath: 'src/svelte/stitch-admin/HealthStatusPanel.svelte',
      props: {
        title: 'Health',
        rows: [
          {
            key: 'api',
            label: 'API',
            status: 'healthy',
            description: 'Reachable',
            detail: 'p95 83ms',
            checkedAt: '2026-12-08T00:00:00.000Z',
            metadata: { provenance },
          },
        ],
      },
    });
    assert.equal(
      health.htmlByMode.ssr.includes('javascript:'),
      false,
      'HealthStatusPanel must not emit an executable provenance href',
    );
    assert.ok(health.htmlByMode.ssr.includes('release-manifest'));

    const matrix = await renderer.render({
      componentPath: 'src/svelte/stitch-admin/VisibilityMatrix.svelte',
      props: {
        dimensions: [{ key: 'checkout', label: 'Checkout' }],
        rows: [
          {
            entity: { key: 'partner-a', label: 'Partner A', metadata: { provenance } },
            cells: [
              {
                entityKey: 'partner-a',
                dimensionKey: 'checkout',
                state: 'visible',
                label: 'Live',
                metadata: { provenance },
              },
            ],
          },
        ],
      },
    });
    assert.equal(
      matrix.htmlByMode.ssr.includes('javascript:'),
      false,
      'VisibilityMatrix must not emit an executable provenance href',
    );

    const badges = await renderer.render({
      componentPath: 'src/svelte/stitch-admin/MetadataBadgeGroup.svelte',
      props: { metadata: { provenance } },
    });
    assert.equal(
      badges.htmlByMode.ssr.includes('javascript:'),
      false,
      'MetadataBadgeGroup must not emit an executable provenance href',
    );
  });
});
