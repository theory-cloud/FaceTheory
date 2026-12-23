/**
 * Navigable-href policy: entity- and control-obfuscated schemes are refused.
 *
 * Closes ADV-FT703-R0-F7. The policy used to decide on the raw string, so a
 * value like `&#106;avascript:alert(1)` looked relative to a URL parser and was
 * accepted — and the browser then decoded it while parsing the attribute and
 * navigated to a script URL. Escaping was never the defence; the browser
 * un-escapes.
 *
 * What is asserted here:
 *
 *  - the one shared policy (`src/safe-href.ts`) refuses every obfuscated scheme
 *    and still accepts the values it always accepted (relative paths, absolute
 *    https, query strings with `&amp;`);
 *  - `safeMetadataHref` (stitch-admin) and `safeNavHref` (stitch-shell) agree
 *    with it value for value — the three surfaces cannot drift apart;
 *  - a hostile value never becomes an anchor in React, Vue or Svelte, while the
 *    safe value in the same field still renders with its exact href.
 *
 * Proof boundary: this is the render-side decision. jsdom does not navigate, so
 * nothing here claims what a browser would do after a click — the claim is that
 * the hostile value never reaches an `href` attribute in the first place.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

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

import {
  decodeHrefCharacterReferences,
  isHttpUrl,
  normalizeHrefForInspection,
  resolveSafeHref,
} from '../../src/safe-href.js';
import { safeMetadataHref } from '../../src/stitch-admin/safe-url.js';
import type { AuditTrail } from '../../src/stitch-admin/audit-trail-types.js';
import type { OperatorGuardStatus } from '../../src/stitch-admin/operator-visibility-types.js';
import { safeNavHref } from '../../src/stitch-shell/safe-nav-href.js';
import {
  AuditTrailPanel as ReactAuditTrailPanel,
  GuardedOperatorShell as ReactGuardedOperatorShell,
} from '../../src/react/stitch-admin/index.js';
import { AuditTrailPanel as VueAuditTrailPanel } from '../../src/vue/stitch-admin/audit-trail.js';
import { GuardedOperatorShell as VueGuardedOperatorShell } from '../../src/vue/stitch-admin/operator-guard.js';

const svelteDir = path.resolve('.tmp-facetheory-safe-href');

async function renderSvelteComponent(
  file: string,
  props: Record<string, unknown>,
  directory = 'src/svelte/stitch-admin',
): Promise<string> {
  const sourcePath = path.resolve(directory, file);
  const source = await readFile(sourcePath, 'utf8');
  const componentDir = path.dirname(sourcePath);
  const suffix = `${process.pid}-${file.replace(/\.svelte$/, '')}`;
  const compiled = compile(source, { generate: 'server', filename: file } as never);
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
      path.join(svelteDir, path.basename(siblingPath).replace(/\.svelte$/, '.mjs')),
      rewrite(siblingCompiled.js.code),
      'utf8',
    );
  }

  const target = path.join(svelteDir, `${file.replace(/\.svelte$/, '')}-${suffix}.mjs`);
  await writeFile(target, rewrite(compiled.js.code), 'utf8');
  const mod = (await import(pathToFileURL(target).href)) as { default: unknown };
  return renderSvelte(mod.default as never, { props: props as never }).body;
}

async function renderVue(renderFn: () => unknown): Promise<string> {
  const app = createSSRApp({ render: renderFn as never });
  return await renderToString(app);
}

/**
 * Values a browser would read as a script (or otherwise non-HTTP) URL, however
 * they are spelled on the wire.
 */
const HOSTILE_HREFS: ReadonlyArray<[label: string, value: string]> = [
  ['plain javascript', 'javascript:alert(1)'],
  ['uppercase scheme', 'JaVaScRiPt:alert(1)'],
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
];

/** Values that must keep working exactly as they did before the hardening. */
const SAFE_HREFS: ReadonlyArray<string> = [
  '/partners',
  '/settings/connections',
  'https://example.com/docs',
  'http://example.com/docs',
  '/search?q=1&page=2',
  '/search?q=1&amp;page=2',
  '#section',
  'relative/path',
  '?query=1',
];

test('safe-href: the shared policy refuses every obfuscated scheme', () => {
  for (const [label, value] of HOSTILE_HREFS) {
    assert.equal(
      resolveSafeHref(value),
      undefined,
      `${label}: ${JSON.stringify(value)} must not become a navigable href`,
    );
    assert.equal(
      safeMetadataHref(value),
      undefined,
      `${label}: the stitch-admin surface must refuse it too`,
    );
    assert.equal(
      safeNavHref(value),
      undefined,
      `${label}: the stitch-shell surface must refuse it too`,
    );
  }
});

test('safe-href: the values that were safe before are still safe, unchanged', () => {
  for (const value of SAFE_HREFS) {
    assert.equal(
      resolveSafeHref(value),
      value,
      `${value}: a safe href must be returned unchanged`,
    );
    assert.equal(safeMetadataHref(value), value);
    assert.equal(safeNavHref(value), value);
  }
});

test('safe-href: the decision is made on the browser reading, in one decode pass', () => {
  assert.equal(
    decodeHrefCharacterReferences('&#106;avascript:alert(1)'),
    'javascript:alert(1)',
  );
  assert.equal(
    decodeHrefCharacterReferences('&#x6a;avascript&colon;alert(1)'),
    'javascript:alert(1)',
  );
  assert.equal(
    decodeHrefCharacterReferences('&Tab;&NewLine;'),
    '\t\n',
    'named references decode the way the HTML parser decodes them',
  );
  assert.equal(
    decodeHrefCharacterReferences('&amp;colon;'),
    '&colon;',
    'one pass: decoding twice would refuse values a browser never reads as a scheme',
  );
  assert.equal(
    normalizeHrefForInspection('\u0000 java\tscript:alert(1)'),
    'javascript:alert(1)',
  );
  assert.equal(isHttpUrl('javascript:alert(1)'), false);
  assert.equal(isHttpUrl('/relative'), true);
});

test('safe-href: no adapter renders an anchor for a hostile value, and the safe one still renders', async () => {
  const trail = (href: string): AuditTrail => ({
    groupId: 'safe-href-audit',
    label: 'Audit trail',
    variant: 'detailed',
    safetyPolicy: 'no-secret-or-production-like-data',
    groups: [
      {
        id: 'safe-href-group',
        label: 'Parse',
        expanded: true,
        events: [
          {
            id: 'safe-href-event',
            timestamp: '2026-04-24T18:30:00.000Z',
            actor: 'Fixture agent',
            actorSource: 'Server-derived',
            title: 'Manifest parsed',
            body: 'Parsed deterministic fixture manifest.',
            status: 'success',
            externalLink: { href, label: 'Manifest' },
          },
        ],
      },
    ],
  });
  const guard = (href: string): OperatorGuardStatus => ({
    state: 'unknown',
    reason: 'We could not verify your session.',
    helpRoute: { label: 'Request access', href },
  });

  const auditHostile = '&#106;avascript:alert(1)';
  const auditMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactAuditTrailPanel, { trail: trail(auditHostile) }),
    ),
    vue: await renderVue(() =>
      vueH(VueAuditTrailPanel, { trail: trail(auditHostile) }),
    ),
    svelte: await renderSvelteComponent('AuditTrailPanel.svelte', {
      trail: trail(auditHostile),
    }),
  };
  for (const [adapter, html] of Object.entries(auditMarkup)) {
    assert.equal(
      html.includes('avascript:alert(1)'),
      false,
      `${adapter}: the entity-encoded audit href must not reach the markup at all`,
    );
  }

  const guardHostile = 'javascript&colon;alert(1)';
  const guardMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactGuardedOperatorShell, {
        guard: guard(guardHostile),
      }),
    ),
    vue: await renderVue(() =>
      vueH(VueGuardedOperatorShell, { guard: guard(guardHostile) }),
    ),
    svelte: await renderSvelteComponent('GuardedOperatorShell.svelte', {
      guard: guard(guardHostile),
    }),
  };
  for (const [adapter, html] of Object.entries(guardMarkup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assert.equal(
      dom.window.document.querySelectorAll('a[href^="javascript:"], a[href*="alert(1)"]')
        .length,
      0,
      `${adapter}: the entity-encoded help href must render no anchor`,
    );
  }

  // Control: the same field with a safe value still renders its anchor, so the
  // refusals above are a decision about the value and not a broken link path.
  const safe = '/fixtures/audit/manifest';
  const safeMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactAuditTrailPanel, { trail: trail(safe) }),
    ),
    vue: await renderVue(() => vueH(VueAuditTrailPanel, { trail: trail(safe) })),
    svelte: await renderSvelteComponent('AuditTrailPanel.svelte', {
      trail: trail(safe),
    }),
  };
  for (const [adapter, html] of Object.entries(safeMarkup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assert.equal(
      dom.window.document.querySelector(`a[href="${safe}"]`) !== null,
      true,
      `${adapter}: the safe href still renders as a link`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
});
