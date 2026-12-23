/**
 * One safe-href policy, three adapters: the Stitch admin metadata links.
 *
 * Closes ADV-FT703-R1-F1. PR #703 unified the navigable-href policy in
 * `src/safe-href.ts` and routed React and Vue badge/metadata links through
 * `safeMetadataHref`, but three Svelte components kept a private
 * `sanitizeHref` copy that decided on the raw string. A value like
 * `&#106;avascript:alert(1)` looked relative to a URL parser, so the Svelte
 * adapter rendered a navigable anchor for a value the shared policy refuses —
 * and that React and Vue render as an inert `<span>`.
 *
 * What is asserted here, for every Stitch admin surface that turns a
 * host-supplied value into an anchor:
 *
 *   - `MetadataBadge` (`href`), `MetadataBadgeGroup` (provenance `href`),
 *     `WizardAuthorityContextStripPanel` (item `href`) and both link paths of
 *     `WizardReconciliationPlanPanel` (the estimate `href` resolved by the
 *     neutral `resolveDisclosureEstimates`, and the row provenance `href`);
 *   - **the three adapters agree value for value** — same anchor presence, same
 *     rendered `href`, same `rel`, same `target`. A refused value renders no
 *     anchor in any adapter; an admitted value renders the identical anchor in
 *     all three (ADV-FT707-R0-F1 added `target` to that agreement, so an
 *     adapter that opened an admitted link in a new tab while its peers stayed
 *     in-page is drift this test now sees);
 *   - the admitted set is the shared policy's set: `http:`, `https:` and
 *     relative/hash/query targets, with `mailto:` and `tel:` refused in every
 *     adapter (so the fix cannot quietly widen one surface).
 *
 * Proof boundary: this is the render-side decision. jsdom does not navigate, so
 * nothing here claims what a browser does after a click — the claim is that a
 * refused value never reaches an `href` attribute in any of the three adapters,
 * and that the three adapters cannot disagree about which values those are.
 * Framework comment anchors (`<!--[-->`) differ between Vue/Svelte SSR output
 * and React's, which is normal framework serialization and not link drift: the
 * comparison is made on parsed `a[href]` elements, not on raw HTML.
 */
import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { JSDOM } from 'jsdom';
import { compile } from 'svelte/compiler';
import { render as renderSvelte } from 'svelte/server';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSSRApp, h as vueH } from 'vue';
import { renderToString } from 'vue/server-renderer';

import { safeMetadataHref } from '../../src/stitch-admin/safe-url.js';
import type { OperatorVisibilityMetadata } from '../../src/stitch-admin/operator-visibility-types.js';
import type { WizardAuthorityContextStrip } from '../../src/stitch-admin/wizard-authority-context-strip-types.js';
import type {
  WizardReconciliationPlan,
  WizardReconciliationPlanRow,
} from '../../src/stitch-admin/wizard-reconciliation-plan-types.js';
import {
  MetadataBadge as ReactMetadataBadge,
  MetadataBadgeGroup as ReactMetadataBadgeGroup,
  WizardAuthorityContextStripPanel as ReactAuthorityStripPanel,
  WizardReconciliationPlanPanel as ReactReconciliationPlanPanel,
} from '../../src/react/stitch-admin/index.js';
import {
  MetadataBadge as VueMetadataBadge,
  MetadataBadgeGroup as VueMetadataBadgeGroup,
} from '../../src/vue/stitch-admin/operator-notices.js';
import { WizardAuthorityContextStripPanel as VueAuthorityStripPanel } from '../../src/vue/stitch-admin/wizard-authority-context-strip.js';
import { WizardReconciliationPlanPanel as VueReconciliationPlanPanel } from '../../src/vue/stitch-admin/wizard-reconciliation-plan.js';

const svelteDir = path.resolve('.tmp-facetheory-4110-metadata-href');

after(async () => {
  await rm(svelteDir, { recursive: true, force: true });
});

/**
 * Compiles a Svelte component once per file and returns its renderer.
 *
 * The sibling loop matters: `WizardReconciliationPlanPanel.svelte` embeds
 * `MetadataBadgeGroup.svelte`, and both import core modules as `.js` specifiers
 * that resolve to real `.ts` sources one or two directories up. Compiling once
 * and rendering many keeps the hostile-value battery cheap.
 */
const svelteRenderers = new Map<
  string,
  (props: Record<string, unknown>) => string
>();

async function svelteRenderer(
  file: string,
  directory = 'src/svelte/stitch-admin',
): Promise<(props: Record<string, unknown>) => string> {
  const key = `${directory}/${file}`;
  const cached = svelteRenderers.get(key);
  if (cached !== undefined) return cached;

  const sourcePath = path.resolve(directory, file);
  const source = await readFile(sourcePath, 'utf8');
  const componentDir = path.dirname(sourcePath);
  const suffix = `${process.pid}-${file.replace(/\.svelte$/, '')}`;
  const compiled = compile(source, {
    generate: 'server',
    filename: file,
  } as never);
  await mkdir(svelteDir, { recursive: true });

  const rewrite = (code: string): string =>
    code
      .replace(/(['"])(\.\/[A-Za-z0-9_-]+)\.svelte\1/g, '$1$2.mjs$1')
      .replace(
        /from\s+(['"])(\.{1,4}\/[^'"]+\.js)\1/g,
        (full, quote: string, specifier: string) => {
          const tsPath = path
            .resolve(componentDir, specifier)
            .replace(/\.js$/, '.ts');
          return existsSync(tsPath)
            ? `from ${quote}${pathToFileURL(tsPath).href}${quote}`
            : (full as string);
        },
      );

  for (const match of source.matchAll(
    /from\s+['"](\.\/[A-Za-z0-9_-]+\.svelte)['"]/g,
  )) {
    const sibling = match[1];
    if (sibling === undefined) continue;
    const siblingPath = path.resolve(componentDir, sibling);
    const siblingSource = await readFile(siblingPath, 'utf8');
    const siblingCompiled = compile(siblingSource, {
      generate: 'server',
      filename: path.basename(siblingPath),
    } as never);
    await writeFile(
      path.join(
        svelteDir,
        path.basename(siblingPath).replace(/\.svelte$/, '.mjs'),
      ),
      rewrite(siblingCompiled.js.code),
      'utf8',
    );
  }

  const target = path.join(
    svelteDir,
    `${file.replace(/\.svelte$/, '')}-${suffix}.mjs`,
  );
  await writeFile(target, rewrite(compiled.js.code), 'utf8');
  const mod = (await import(pathToFileURL(target).href)) as { default: unknown };
  const renderer = (props: Record<string, unknown>): string =>
    renderSvelte(mod.default as never, { props: props as never }).body;
  svelteRenderers.set(key, renderer);
  return renderer;
}

async function renderVue(renderFn: () => unknown): Promise<string> {
  const app = createSSRApp({ render: renderFn as never });
  return await renderToString(app);
}

type AdapterMarkup = { react: string; vue: string; svelte: string };

/** One parsed anchor, as the browser would see it after attribute decoding. */
type Anchor = {
  href: string | null;
  rel: string | null;
  target: string | null;
};

function anchorsIn(html: string): Anchor[] {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
  return Array.from(dom.window.document.querySelectorAll('a')).map((anchor) => ({
    href: anchor.getAttribute('href'),
    rel: anchor.getAttribute('rel'),
    // `target` decides where an admitted link opens, so it is part of the
    // adapter agreement: an adapter that opened the same href in a new tab
    // while its peers stayed in-page would be link drift the comparison could
    // not see (ADV-FT707-R0-F1).
    target: anchor.getAttribute('target'),
  }));
}

/** A surface that turns one host-supplied value into (at most) one anchor. */
type HrefSurface = {
  name: string;
  /** The `rel` an admitted value must carry, or null when none is set. */
  expectedRel: string | null;
  /** The `target` an admitted value must carry, or null when none is set. */
  expectedTarget: string | null;
  render(href: string): Promise<AdapterMarkup>;
};

const SAFETY_POLICY = 'no-secret-or-production-like-data' as const;

function provenanceMetadata(href: string): OperatorVisibilityMetadata {
  return { provenance: { source: 'Factory import', href } };
}

const PLAN_TOTALS = {
  create: 0,
  update: 0,
  satisfied: 0,
  conflict: 0,
  blocked: 0,
  external: 0,
  noop: 0,
} as const;

function plainRow(): WizardReconciliationPlanRow {
  return { key: 'row-plain', label: 'Create binding', kind: 'create' };
}

function reconciliationPlan(
  rows: WizardReconciliationPlanRow[],
  estimates: Partial<WizardReconciliationPlan> = {},
): WizardReconciliationPlan {
  return {
    rows,
    totals: { ...PLAN_TOTALS },
    safetyPolicy: SAFETY_POLICY,
    ...estimates,
  };
}

function authorityStrip(href: string): WizardAuthorityContextStrip {
  return {
    safetyPolicy: SAFETY_POLICY,
    items: [
      {
        key: 'source',
        label: 'Source',
        value: 'Factory import',
        href,
      },
    ],
  };
}

/**
 * Every surface that renders a host-supplied href as an anchor, in all three
 * adapters. Each renders exactly one link so the comparison is unambiguous.
 */
const SURFACES: readonly HrefSurface[] = [
  {
    name: 'MetadataBadge href',
    expectedRel: null,
    expectedTarget: null,
    render: async (href) => ({
      react: renderToStaticMarkup(
        React.createElement(ReactMetadataBadge, { label: 'Source', href }),
      ),
      vue: await renderVue(() =>
        vueH(VueMetadataBadge, { label: 'Source', href }),
      ),
      svelte: (await svelteRenderer('MetadataBadge.svelte'))({
        label: 'Source',
        href,
      }),
    }),
  },
  {
    name: 'MetadataBadgeGroup provenance href',
    expectedRel: null,
    expectedTarget: null,
    render: async (href) => {
      const metadata = provenanceMetadata(href);
      return {
        react: renderToStaticMarkup(
          React.createElement(ReactMetadataBadgeGroup, { metadata }),
        ),
        vue: await renderVue(() => vueH(VueMetadataBadgeGroup, { metadata })),
        svelte: (await svelteRenderer('MetadataBadgeGroup.svelte'))({
          metadata,
        }),
      };
    },
  },
  {
    name: 'WizardAuthorityContextStripPanel item href',
    expectedRel: null,
    expectedTarget: null,
    render: async (href) => {
      const strip = authorityStrip(href);
      return {
        react: renderToStaticMarkup(
          React.createElement(ReactAuthorityStripPanel, { strip }),
        ),
        vue: await renderVue(() => vueH(VueAuthorityStripPanel, { strip })),
        svelte: (await svelteRenderer('WizardAuthorityContextStripPanel.svelte'))(
          { strip },
        ),
      };
    },
  },
  {
    name: 'WizardReconciliationPlanPanel estimate href',
    expectedRel: 'noopener noreferrer',
    expectedTarget: '_blank',
    render: async (href) => {
      const plan = reconciliationPlan([plainRow()], {
        cost: { kind: 'known', value: 'No new hosting charge', href },
      });
      return {
        react: renderToStaticMarkup(
          React.createElement(ReactReconciliationPlanPanel, { plan }),
        ),
        vue: await renderVue(() =>
          vueH(VueReconciliationPlanPanel, { plan }),
        ),
        svelte: (await svelteRenderer('WizardReconciliationPlanPanel.svelte'))({
          plan,
        }),
      };
    },
  },
  {
    name: 'WizardReconciliationPlanPanel row provenance href',
    expectedRel: null,
    expectedTarget: null,
    render: async (href) => {
      const plan = reconciliationPlan([
        { ...plainRow(), metadata: provenanceMetadata(href) },
      ]);
      return {
        react: renderToStaticMarkup(
          React.createElement(ReactReconciliationPlanPanel, { plan }),
        ),
        vue: await renderVue(() =>
          vueH(VueReconciliationPlanPanel, { plan }),
        ),
        svelte: (await svelteRenderer('WizardReconciliationPlanPanel.svelte'))({
          plan,
        }),
      };
    },
  },
];

/**
 * Values a browser would read as a script (or otherwise non-HTTP) URL, however
 * they are spelled on the wire. Mirrors the battery in `safe-href-policy.test.ts`
 * so the policy decision and the per-adapter rendering are checked against the
 * same inputs.
 */
const REFUSED_HREFS: ReadonlyArray<[label: string, value: string]> = [
  ['plain javascript', 'javascript:alert(1)'],
  ['uppercase scheme', 'JaVaScRiPt:alert(1)'],
  ['leading space', ' javascript:alert(1)'],
  ['leading tab', '\tjavascript:alert(1)'],
  ['embedded tab in scheme', 'java\tscript:alert(1)'],
  ['embedded newline in scheme', 'java\nscript:alert(1)'],
  ['carriage return', 'java\rscript:alert(1)'],
  ['leading NUL', '\u0000javascript:alert(1)'],
  ['decimal entity in scheme', '&#106;avascript:alert(1)'],
  ['decimal entity, no semicolon', '&#106avascript:alert(1)'],
  ['hex entity in scheme', '&#x6a;avascript:alert(1)'],
  ['hex entity uppercase X', '&#X6A;avascript:alert(1)'],
  ['padded hex entity', '&#x00006a;avascript:alert(1)'],
  ['named colon entity', 'javascript&colon;alert(1)'],
  ['named Tab entity', '&Tab;javascript:alert(1)'],
  ['named NewLine entity', 'java&NewLine;script:alert(1)'],
  ['entity-encoded colon after the scheme', 'javascript&#58;alert(1)'],
  ['hex entity colon after the scheme', 'javascript&#x3a;alert(1)'],
  ['data url', 'data:text/html,<b>x</b>'],
  ['entity-joined data url', '&#100;ata:text/html,<b>x</b>'],
  ['vbscript', 'vbscript:msgbox(1)'],
  ['entity-joined vbscript', '&#118;bscript:msgbox(1)'],
  ['only invisible characters', '\u0000\t\n '],
  ['empty', ''],
  ['mailto is not an admitted scheme', 'mailto:ops@example.test'],
  ['tel is not an admitted scheme', 'tel:+15551234567'],
  ['file is not an admitted scheme', 'file:///etc/passwd'],
];

/** Values the shared policy admits, and that must stay admitted everywhere. */
const ADMITTED_HREFS: readonly string[] = [
  'https://example.test/path?q=1',
  'http://example.test',
  '/agents/123',
  '#section',
  '/search?q=1&page=2',
  '/search?q=1&amp;page=2',
  'relative/path',
  '?query=1',
  'https://example.test/docs',
];

test('metadata-href parity: the battery agrees with the shared policy', () => {
  for (const [label, value] of REFUSED_HREFS) {
    assert.equal(
      safeMetadataHref(value),
      undefined,
      `${label}: ${JSON.stringify(value)} must be refused by the shared policy`,
    );
  }
  for (const value of ADMITTED_HREFS) {
    assert.equal(
      safeMetadataHref(value),
      value,
      `${value}: an admitted value must survive the shared policy unchanged`,
    );
    const resolved = new URL(value, 'https://facetheory.invalid');
    assert.equal(
      resolved.protocol === 'http:' || resolved.protocol === 'https:',
      true,
      `${value}: an admitted value must resolve to http(s)`,
    );
  }
});

test('metadata-href parity: a refused value renders no anchor in any adapter', async () => {
  for (const surface of SURFACES) {
    for (const [label, value] of REFUSED_HREFS) {
      const markup = await surface.render(value);
      const anchors = {
        react: anchorsIn(markup.react),
        vue: anchorsIn(markup.vue),
        svelte: anchorsIn(markup.svelte),
      };
      assert.deepEqual(
        anchors.svelte,
        anchors.react,
        `${surface.name} / ${label} (${JSON.stringify(value)}): Svelte must agree with React — ` +
          `react=${JSON.stringify(anchors.react)} svelte=${JSON.stringify(anchors.svelte)}`,
      );
      assert.deepEqual(
        anchors.vue,
        anchors.react,
        `${surface.name} / ${label}: Vue must agree with React`,
      );
      assert.deepEqual(
        anchors.react,
        [],
        `${surface.name} / ${label} (${JSON.stringify(value)}): no adapter may render an anchor`,
      );
    }
  }
});

test('metadata-href parity: an admitted value renders the same anchor in every adapter', async () => {
  for (const surface of SURFACES) {
    for (const value of ADMITTED_HREFS) {
      const markup = await surface.render(value);
      const expected: Anchor[] = [
        {
          href: value,
          rel: surface.expectedRel,
          target: surface.expectedTarget,
        },
      ];
      const anchors = {
        react: anchorsIn(markup.react),
        vue: anchorsIn(markup.vue),
        svelte: anchorsIn(markup.svelte),
      };
      for (const [adapter, actual] of Object.entries(anchors)) {
        assert.deepEqual(
          actual,
          expected,
          `${surface.name} / ${adapter} (${JSON.stringify(value)}): the admitted value must render its exact href`,
        );
      }
    }
  }
});
