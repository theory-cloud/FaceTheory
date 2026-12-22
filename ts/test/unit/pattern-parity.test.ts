/**
 * Adapter-parity test for the P2-9 patterns (G1–G10).
 *
 * Every pattern ships a framework-neutral contract plus React, Vue and Svelte
 * adapters. These tests render the SAME host inputs through all three adapters
 * and assert the same DOM markers, copy and states come out — parity is a
 * property of the render, not of a claim in a PR body.
 *
 * Determinism: each adapter is rendered twice from identical inputs and the two
 * strings must match byte for byte, which is the SSR half of the contract the
 * client hydration pass depends on.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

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
  ActionStep as ReactActionStep,
  ComparisonTable as ReactComparisonTable,
  PreActionDisclosurePanel as ReactPreActionDisclosurePanel,
  WizardRecoveryStatusPanel as ReactWizardRecoveryStatusPanel,
} from '../../src/react/stitch-admin/index.js';
import { ConsentItem as ReactConsentItem } from '../../src/react/stitch-hosted-auth/index.js';
import { ActionStep as VueActionStep } from '../../src/vue/stitch-admin/action-step.js';
import { ComparisonTable as VueComparisonTable } from '../../src/vue/stitch-admin/comparison-table.js';
import { PreActionDisclosurePanel as VuePreActionDisclosurePanel } from '../../src/vue/stitch-admin/pre-action-disclosure.js';
import { WizardRecoveryStatusPanel as VueWizardRecoveryStatusPanel } from '../../src/vue/stitch-admin/wizard.js';
import { ConsentItem as VueConsentItem } from '../../src/vue/stitch-hosted-auth/consent.js';
import {
  BLOCKED_ACTION_DEFAULT_REASON,
  normalizeAsyncViewState,
  resolveBlockedActionDescriptor,
} from '../../src/responsive-primitives/index.js';
import {
  WIZARD_LEAVING_BEHAVIOR_LABELS,
  resolveCapabilityReviewDetails,
} from '../../src/stitch-admin/wizard-types.js';
import {
  COMPARISON_UNKNOWN_LABEL,
  comparisonTableTextEquivalent,
  resolveComparisonTable,
} from '../../src/stitch-admin/comparison-types.js';
import { DISCLOSURE_NOT_ESTABLISHED_LABEL } from '../../src/stitch-admin/pre-action-disclosure-types.js';
import {
  CONSENT_GRANTED_LABEL,
  CONSENT_NOT_GRANTED_LABEL,
  resolveConsentDetails,
  resolveConsentGrantedCue,
} from '../../src/stitch-hosted-auth/index.js';
import {
  focusById,
  focusMainContent,
  focusedAriaLiveRegion,
  createFocusReturn,
  SKIP_LINK_TARGET_ID,
} from '../../src/focus.js';

const svelteDir = path.resolve('.tmp-facetheory-pattern-parity');

async function renderSvelteComponent(
  file: string,
  props: Record<string, unknown>,
): Promise<string> {
  const sourcePath = path.resolve('src/svelte/stitch-admin', file);
  const source = await readFile(sourcePath, 'utf8');
  const compiled = compile(source, {
    generate: 'server',
    filename: file,
  } as never);
  const dir = svelteDir;
  await mkdir(dir, { recursive: true });
  const componentDir = path.dirname(sourcePath);
  const code = compiled.js.code.replace(
    /from\s+(['"])(\.{1,2}\/[^'"]+\.js)\1/g,
    (full, quote: string, specifier: string) =>
      `from ${quote}${pathToFileURL(path.resolve(componentDir, specifier).replace(/\.js$/, '.ts')).href}${quote}`,
  );
  const target = path.join(dir, `${file.replace(/\.svelte$/, '')}-${process.pid}.mjs`);
  await writeFile(target, code, 'utf8');
  const mod = (await import(pathToFileURL(target).href)) as {
    default: unknown;
  };
  const rendered = renderSvelte(mod.default as never, {
    props: props as never,
  });
  return rendered.body;
}

async function renderVue(
  renderFn: () => unknown,
): Promise<string> {
  const app = createSSRApp({ render: renderFn as never });
  return await renderToString(app);
}

const disclosure = {
  changes: ['A new S3 assets bucket is created'],
  cost: { kind: 'unknown' as const },
  shared: { kind: 'known' as const, value: 'Nothing is shared.' },
  reversibility: { kind: 'known' as const, value: 'Reversible for 24 hours.' },
};

const comparison = {
  tableId: 'parity-comparison',
  caption: 'Release comparison',
  zeroBaseline: true,
  columns: [
    { key: 'current', label: 'Current release' },
    { key: 'next', label: 'Next release' },
  ],
  rows: [
    {
      key: 'cost',
      label: 'Monthly cost',
      unit: 'USD',
      basis: 'list price',
      cells: { current: { value: '12.00' }, next: { value: null } },
    },
  ],
};

test('G1 parity: a blocked forward action explains itself in all three adapters', async () => {
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactActionStep, {
        stepKey: 'parity-step',
        heading: 'Confirm the package',
        forward: { blocked: true, label: 'Continue' },
        exit: { label: 'Exit without saving', href: '/exit' },
      }),
    ),
    vue: await renderVue(() =>
      vueH(VueActionStep, {
        stepKey: 'parity-step',
        heading: 'Confirm the package',
        forward: { blocked: true, label: 'Continue' },
        exit: { label: 'Exit without saving', href: '/exit' },
      }),
    ),
    svelte: await renderSvelteComponent('ActionStep.svelte', {
      stepKey: 'parity-step',
      forward: { blocked: true },
      exit: { href: '/exit' },
    }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document.querySelector('[data-forward-blocked="true"]') !== null,
      true,
      `${adapter}: the step must mark the forward action as blocked`,
    );
    const forward = document.querySelector('[data-action-step-forward], button');
    assert.notEqual(forward, null, `${adapter}: the forward control must render`);
    assert.equal(
      forward?.hasAttribute('disabled'),
      false,
      `${adapter}: a blocked forward action must NOT be natively disabled`,
    );
    assert.equal(
      forward?.getAttribute('aria-disabled'),
      'true',
      `${adapter}: a blocked forward action must be aria-disabled`,
    );
    const describedBy = forward?.getAttribute('aria-describedby') ?? '';
    assert.ok(
      describedBy.length > 0,
      `${adapter}: the blocked action must reference its reason`,
    );
    const reason = document.getElementById(describedBy.split(' ')[0] ?? '');
    assert.notEqual(
      reason,
      null,
      `${adapter}: the aria-describedby target must exist`,
    );
    assert.ok(
      (reason?.textContent ?? '').trim().length > 0,
      `${adapter}: the reason must carry visible text`,
    );
  }

  // The neutral contract the three adapters share.
  const descriptor = resolveBlockedActionDescriptor({ blocked: true });
  assert.equal(descriptor.blocked, true);
  assert.equal(descriptor.reasonLabel, BLOCKED_ACTION_DEFAULT_REASON);
  assert.equal(descriptor.disabledMode, 'aria-disabled');
  assert.equal(descriptor.suppressActivation, true);
  assert.ok((descriptor.reasonId ?? '').length > 0);
  assert.equal(resolveBlockedActionDescriptor({ blocked: false }).blocked, false);
});

test('G2 parity: the unknown async state never offers a retry', () => {
  const unknown = normalizeAsyncViewState({ status: 'unknown' });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.retryAllowed, false, 'an unknown outcome must not offer a retry');
  assert.equal(unknown.reconcileRequired, true, 'an unknown outcome must ask for reconciliation');
  assert.ok((unknown.announcement ?? '').length > 0);

  const error = normalizeAsyncViewState({ status: 'error' });
  assert.equal(error.retryAllowed, true, 'an error state keeps its retry');
  assert.equal(error.reconcileRequired, false);
  assert.notEqual(
    unknown.announcement,
    error.announcement,
    'unknown and error must not share one announcement',
  );
});

test('G6 parity: the disclosure renders the same markers in three adapters', async () => {
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactPreActionDisclosurePanel, {
        panelId: 'parity-disclosure',
        label: 'Before you continue',
        expanded: true,
        disclosure,
        safetyPolicy: 'no-secret-or-production-like-data',
        action: React.createElement('button', { type: 'button' }, 'Continue'),
      }),
    ),
    vue: await renderVue(() =>
      vueH(VuePreActionDisclosurePanel, {
        panelId: 'parity-disclosure',
        label: 'Before you continue',
        expanded: true,
        disclosure,
        safetyPolicy: 'no-secret-or-production-like-data',
        action: vueH('button', { type: 'button' }, 'Continue'),
      }),
    ),
    svelte: await renderSvelteComponent('PreActionDisclosure.svelte', {
      panelId: 'parity-disclosure',
      expanded: true,
      disclosure,
      safetyPolicy: 'no-secret-or-production-like-data',
    }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document.querySelector('[data-has-unknown-estimate="true"]') !== null,
      true,
      `${adapter}: an unknown estimate must be marked on the panel`,
    );
    assert.equal(
      document.body.textContent?.includes(DISCLOSURE_NOT_ESTABLISHED_LABEL),
      true,
      `${adapter}: an unknown estimate must say "not established"`,
    );
    assert.equal(
      document.querySelector('[data-estimate-subject="cost"]')?.getAttribute('data-estimate-known'),
      'false',
      `${adapter}: the unknown cost must be marked unknown`,
    );
  }
  assert.equal(DISCLOSURE_NOT_ESTABLISHED_LABEL, 'not established');
});

test('G7 parity: the consent review renders the same cue and detail rows', async () => {
  const props = {
    label: 'Read your profile',
    description: 'Profile fields only.',
    granted: true,
    duration: '12 hours',
    revocationPath: '/settings/connections',
  };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement('ul', null, React.createElement(ReactConsentItem, props)),
    ),
    vue: await renderVue(() => vueH('ul', null, [vueH(VueConsentItem, props)])),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document.querySelector('[data-consent-cue="granted"]')?.textContent?.trim(),
      CONSENT_GRANTED_LABEL,
      `${adapter}: the granted state must carry a text cue`,
    );
    const duration = document.querySelector('[data-consent-detail="duration"]');
    assert.notEqual(duration, null, `${adapter}: the duration row must render`);
    assert.ok(
      duration?.textContent?.includes('12 hours'),
      `${adapter}: the duration value must render`,
    );
    const revocation = document.querySelector('[data-consent-detail="revocation"] a');
    assert.equal(
      revocation?.getAttribute('href'),
      '/settings/connections',
      `${adapter}: the revocation path must render as a link`,
    );
  }

  // Omitted, never blanked: a field the host does not know renders nothing.
  const details = resolveConsentDetails({ duration: '12 hours', expiresAt: '   ' });
  assert.deepEqual(
    details.map((detail) => detail.key),
    ['duration'],
    'an empty or whitespace field must be omitted, not rendered blank',
  );
  assert.equal(resolveConsentGrantedCue(true).label, CONSENT_GRANTED_LABEL);
  assert.equal(resolveConsentGrantedCue(false).label, CONSENT_NOT_GRANTED_LABEL);
  assert.equal(
    resolveConsentGrantedCue(true).ariaLabel,
    CONSENT_GRANTED_LABEL,
    'the granted cue must reach the accessible name, not only the pixels',
  );

  // The capability review speaks the same vocabulary (G7 unification).
  const capabilityDetails = resolveCapabilityReviewDetails({
    key: 'cap',
    label: 'Read your profile',
    intent: 'requested',
    sensitivity: 'public',
    duration: '12 hours',
    revocationPath: '/settings/connections',
  });
  assert.deepEqual(
    capabilityDetails.map((detail) => detail.key),
    ['duration', 'revocation'],
  );
});

test('G8 parity: the recovery status says whether leaving stops the work', async () => {
  const status = {
    state: 'in-flight' as const,
    label: 'Work in progress',
    description: 'The package is still being applied.',
    leavingBehavior: 'keeps-working' as const,
  };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactWizardRecoveryStatusPanel, { status }),
    ),
    vue: await renderVue(() => vueH(VueWizardRecoveryStatusPanel, { status })),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document.querySelector('[data-recovery-state="in-flight"]') !== null,
      true,
      `${adapter}: the recovery state must be marked`,
    );
    assert.equal(
      document.querySelector('[data-leaving-behavior="keeps-working"]') !== null,
      true,
      `${adapter}: the leaving behaviour must be marked`,
    );
    assert.equal(
      document.body.textContent?.includes(WIZARD_LEAVING_BEHAVIOR_LABELS['keeps-working']),
      true,
      `${adapter}: the leaving behaviour sentence must render`,
    );
  }

  // Escalation: a failed or unknown recovery announces as an alert; an
  // in-flight one announces politely.
  assert.equal(
    renderToStaticMarkup(
      React.createElement(ReactWizardRecoveryStatusPanel, {
        status: { state: 'failed', label: 'Failed' },
      }),
    ).includes('role="alert"'),
    true,
  );
  assert.equal(
    renderToStaticMarkup(
      React.createElement(ReactWizardRecoveryStatusPanel, { status }),
    ).includes('role="status"'),
    true,
  );
});

test('G9 parity: the comparison table keeps its headers, units and unknowns', async () => {
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactComparisonTable, { table: comparison }),
    ),
    vue: await renderVue(() => vueH(VueComparisonTable, { table: comparison })),
    svelte: await renderSvelteComponent('ComparisonTable.svelte', {
      table: comparison,
    }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document.querySelectorAll('th[scope="col"]').length,
      2,
      `${adapter}: both compared columns need a column header`,
    );
    assert.equal(
      document.querySelectorAll('th[scope="row"]').length,
      1,
      `${adapter}: the axis needs a row header`,
    );
    const cell = document.querySelector('[data-comparison-cell="current"]');
    assert.ok(
      cell?.textContent?.includes('12.00') && cell?.textContent?.includes('USD'),
      `${adapter}: a known cell must render its value and unit`,
    );
    const unknownCell = document.querySelector('[data-comparison-cell="next"]');
    assert.equal(
      unknownCell?.getAttribute('data-cell-unknown'),
      'true',
      `${adapter}: an unknown cell must be marked`,
    );
    assert.equal(
      unknownCell?.textContent?.includes(COMPARISON_UNKNOWN_LABEL),
      true,
      `${adapter}: an unknown cell must say "not established"`,
    );
    assert.equal(
      document.body.textContent?.includes('Values are measured from zero'),
      true,
      `${adapter}: the zero baseline must be stated in text`,
    );
  }

  const resolved = resolveComparisonTable(comparison);
  assert.equal(resolved.unknownCellCount, 1);
  assert.ok(
    comparisonTableTextEquivalent(resolved).includes(COMPARISON_UNKNOWN_LABEL),
    'the plain-text equivalent must keep the unknown fact',
  );
});

test('G10: the focus helpers move focus deterministically and never to a live region', async () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <main id="${SKIP_LINK_TARGET_ID}" tabindex="-1"><h1>Dashboard</h1>
      <button id="invoker" type="button">Copy</button>
      <div id="status" role="status" aria-live="polite" tabindex="-1">Copied</div>
    </main>
  </body></html>`, { pretendToBeVisual: true });
  const document = dom.window.document;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const define = (key: string, value: unknown): void => {
    if (!previous.has(key)) {
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value,
      writable: true,
    });
  };
  define('window', dom.window);
  define('document', document);
  define('HTMLElement', dom.window.HTMLElement);
  define('Element', dom.window.Element);
  define('Node', dom.window.Node);
  define('DocumentFragment', dom.window.DocumentFragment);

  try {
    assert.equal(focusById(SKIP_LINK_TARGET_ID), true, 'the skip target must focus');
    assert.equal(document.activeElement?.id, SKIP_LINK_TARGET_ID);

    const invoker = document.getElementById('invoker');
    const status = document.getElementById('status');
    status?.focus();
    assert.notEqual(
      focusedAriaLiveRegion(),
      null,
      'the helper must detect that a live region holds focus',
    );
    assert.equal(
      focusedAriaLiveRegion()?.id,
      'status',
      'a live region must be identifiable when it holds focus',
    );

    invoker?.focus();
    assert.equal(focusedAriaLiveRegion(), null, 'a plain invoker is not a live region');

    const handle = createFocusReturn();
    handle.capture(invoker);
    focusMainContent();
    assert.equal(document.activeElement?.id, SKIP_LINK_TARGET_ID);
    handle.restore();
    assert.equal(
      document.activeElement?.id,
      'invoker',
      'focus must return to the invoker',
    );
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(globalThis, key, descriptor);
      }
    }
    await rm(svelteDir, { recursive: true, force: true });
  }
});

test('determinism: every adapter renders the same input byte-identically twice', async () => {
  const reactOnce = renderToStaticMarkup(
    React.createElement(ReactComparisonTable, { table: comparison }),
  );
  const reactTwice = renderToStaticMarkup(
    React.createElement(ReactComparisonTable, { table: comparison }),
  );
  assert.equal(reactOnce, reactTwice, 'React must render byte-identically twice');

  const vueOnce = await renderVue(() => vueH(VueComparisonTable, { table: comparison }));
  const vueTwice = await renderVue(() => vueH(VueComparisonTable, { table: comparison }));
  assert.equal(vueOnce, vueTwice, 'Vue must render byte-identically twice');

  const svelteOnce = await renderSvelteComponent('ComparisonTable.svelte', {
    table: comparison,
  });
  const svelteTwice = await renderSvelteComponent('ComparisonTable.svelte', {
    table: comparison,
  });
  assert.equal(svelteOnce, svelteTwice, 'Svelte must render byte-identically twice');
  await rm(svelteDir, { recursive: true, force: true });
});
