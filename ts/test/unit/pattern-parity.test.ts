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
  ActionStep as ReactActionStep,
  AuditTrailPanel as ReactAuditTrailPanel,
  ComparisonTable as ReactComparisonTable,
  CopyableCode as ReactCopyableCode,
  DisclosurePanel as ReactDisclosurePanel,
  GuardedOperatorShell as ReactGuardedOperatorShell,
  PreActionDisclosurePanel as ReactPreActionDisclosurePanel,
  WizardReconciliationPlanPanel as ReactWizardReconciliationPlanPanel,
  WizardRecoveryStatusPanel as ReactWizardRecoveryStatusPanel,
} from '../../src/react/stitch-admin/index.js';
import { AsyncStateBoundary as ReactAsyncStateBoundary } from '../../src/react/responsive-primitives/index.js';
import { ConsentItem as ReactConsentItem } from '../../src/react/stitch-hosted-auth/index.js';
import { ActionStep as VueActionStep } from '../../src/vue/stitch-admin/action-step.js';
import { AuditTrailPanel as VueAuditTrailPanel } from '../../src/vue/stitch-admin/audit-trail.js';
import { CopyableCode as VueCopyableCode } from '../../src/vue/stitch-admin/copyable-code.js';
import { GuardedOperatorShell as VueGuardedOperatorShell } from '../../src/vue/stitch-admin/operator-guard.js';
import { AsyncStateBoundary as VueAsyncStateBoundary } from '../../src/vue/responsive-primitives/index.js';
import { ComparisonTable as VueComparisonTable } from '../../src/vue/stitch-admin/comparison-table.js';
import { DisclosurePanel as VueDisclosurePanel } from '../../src/vue/stitch-admin/audit-trail.js';
import { PreActionDisclosurePanel as VuePreActionDisclosurePanel } from '../../src/vue/stitch-admin/pre-action-disclosure.js';
import { WizardReconciliationPlanPanel as VueWizardReconciliationPlanPanel } from '../../src/vue/stitch-admin/wizard-reconciliation-plan.js';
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
  DISCLOSURE_ESTIMATE_SUBJECTS,
  resolveDisclosureEstimates,
  resolvePreActionDisclosure,
} from '../../src/stitch-admin/pre-action-disclosure-types.js';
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
  directory = 'src/svelte/stitch-admin',
): Promise<string> {
  const sourcePath = path.resolve(directory, file);
  const source = await readFile(sourcePath, 'utf8');
  const componentDir = path.dirname(sourcePath);
  const suffix = `${process.pid}-${file.replace(/\.svelte$/, '')}`;
  const compiled = compile(source, {
    generate: 'server',
    filename: file,
  } as never);
  const dir = svelteDir;
  await mkdir(dir, { recursive: true });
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

  // Sibling `.svelte` imports (e.g. WizardReconciliationPlanPanel →
  // MetadataBadgeGroup) are compiled into the same temp dir so the component
  // renders as a whole rather than failing to resolve under the temp dir.
  const siblings = new Set<string>();
  for (const match of source.matchAll(
    /from\s+['"](\.\/[A-Za-z0-9_-]+\.svelte)['"]/g,
  )) {
    siblings.add(match[1] ?? '');
  }
  for (const sibling of siblings) {
    if (sibling === '') continue;
    const siblingPath = path.resolve(componentDir, sibling);
    const siblingSource = await readFile(siblingPath, 'utf8');
    const siblingCompiled = compile(siblingSource, {
      generate: 'server',
      filename: path.basename(siblingPath),
    } as never);
    await writeFile(
      path.join(dir, path.basename(siblingPath).replace(/\.svelte$/, '.mjs')),
      rewrite(siblingCompiled.js.code),
      'utf8',
    );
  }

  const target = path.join(dir, `${file.replace(/\.svelte$/, '')}-${suffix}.mjs`);
  await writeFile(target, rewrite(compiled.js.code), 'utf8');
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

test('G2 parity: the unknown async state renders the same in three adapters', async () => {
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactAsyncStateBoundary, { state: 'unknown' }),
    ),
    vue: await renderVue(() =>
      vueH(VueAsyncStateBoundary, { state: 'unknown' }),
    ),
    svelte: await renderSvelteComponent(
      'AsyncStateBoundary.svelte',
      { state: 'unknown' },
      'src/svelte/responsive-primitives',
    ),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.notEqual(
      document.querySelector('[data-state="unknown"]'),
      null,
      `${adapter}: the unknown state must be marked in the DOM`,
    );
    assert.equal(
      document.querySelectorAll('button, a[href], [role="button"]').length,
      0,
      `${adapter}: the unknown state must offer no retry affordance`,
    );
    assert.match(
      document.body.textContent ?? '',
      /reconcile before retrying/i,
      `${adapter}: the unknown state asks for reconciliation in words`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
});

test('G3 parity: the unverified guard state and its help link look the same in three adapters', async () => {
  const guard = {
    state: 'unknown' as const,
    reason: 'We could not verify your session.',
    helpRoute: { label: 'Request access', href: '/help/access' },
  };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactGuardedOperatorShell, { guard }),
    ),
    vue: await renderVue(() => vueH(VueGuardedOperatorShell, { guard })),
    svelte: await renderSvelteComponent('GuardedOperatorShell.svelte', {
      guard,
    }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.notEqual(
      document.querySelector('[data-operator-guard-state="unknown"]'),
      null,
      `${adapter}: the guard state must be marked`,
    );
    assert.equal(
      document
        .querySelector('[data-operator-guard-state="unknown"]')
        ?.getAttribute('data-operator-guard-unverified'),
      'true',
      `${adapter}: "we could not check" must not be marked as a denial`,
    );
    const help = Array.from(document.querySelectorAll('a[href]')).find(
      (link) => (link.textContent ?? '').trim() === 'Request access',
    );
    assert.equal(
      help?.getAttribute('href'),
      '/help/access',
      `${adapter}: the help route renders as a link with its safe href`,
    );
    assert.notEqual(
      help,
      undefined,
      `${adapter}: a person who was not verified can still ask for help`,
    );
  }

  // The unsafe-href case is parity too: no adapter may render the anchor.
  const hostile = {
    state: 'unknown' as const,
    helpRoute: { label: 'Request access', href: 'javascript:alert(1)' },
  };
  const hostileMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactGuardedOperatorShell, { guard: hostile }),
    ),
    vue: await renderVue(() => vueH(VueGuardedOperatorShell, { guard: hostile })),
    svelte: await renderSvelteComponent('GuardedOperatorShell.svelte', {
      guard: hostile,
    }),
  };
  for (const [adapter, html] of Object.entries(hostileMarkup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assert.equal(
      dom.window.document.querySelectorAll('a[href^="javascript:"]').length,
      0,
      `${adapter}: an unsafe help href must never become a link`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
});

test('G4 parity: the verified-locally audit trail renders the same evidence in three adapters', async () => {
  const trail = {
    groupId: 'parity-audit',
    label: 'Audit trail',
    description: 'Server-provided events.',
    variant: 'detailed' as const,
    safetyPolicy: 'no-secret-or-production-like-data' as const,
    groups: [
      {
        id: 'parity-audit-group',
        label: 'Parse',
        description: 'Package parsing completed.',
        expanded: true,
        events: [
          {
            id: 'parity-audit-event',
            timestamp: '2026-04-24T18:30:00.000Z',
            actor: 'Fixture agent',
            actorSource: 'Server-derived',
            title: 'Manifest parsed',
            body: 'Parsed deterministic fixture manifest.',
            status: 'success' as const,
            externalLink: { href: '/fixtures/audit/manifest', label: 'Manifest' },
          },
        ],
      },
    ],
  };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactAuditTrailPanel, { trail }),
    ),
    vue: await renderVue(() => vueH(VueAuditTrailPanel, { trail })),
    svelte: await renderSvelteComponent('AuditTrailPanel.svelte', { trail }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document
        .querySelector('[data-safety-policy]')
        ?.getAttribute('data-safety-policy'),
      'no-secret-or-production-like-data',
      `${adapter}: the safety policy is asserted in the DOM, not in prose`,
    );
    const text = document.body.textContent ?? '';
    assert.match(text, /Audit trail/, `${adapter}: the trail is named`);
    assert.match(text, /Parse/, `${adapter}: the group label renders`);
    assert.match(
      text,
      /Manifest parsed/,
      `${adapter}: the event title is the evidence`,
    );
    assert.match(
      text,
      /Fixture agent/,
      `${adapter}: the event names who acted`,
    );
    const link = document.querySelector('a[href="/fixtures/audit/manifest"]');
    assert.notEqual(
      link,
      null,
      `${adapter}: a safe evidence link renders as a link`,
    );
    assert.equal(
      document.querySelectorAll('a[href^="javascript:"]').length,
      0,
      `${adapter}: no evidence href may render as script`,
    );
  }

  // An unsafe evidence link is dropped in every adapter, not escaped into one.
  const hostileTrail = {
    groupId: 'parity-audit',
    label: 'Audit trail',
    description: 'Server-provided events.',
    variant: 'detailed' as const,
    safetyPolicy: 'no-secret-or-production-like-data' as const,
    groups: [
      {
        id: 'parity-audit-group',
        label: 'Parse',
        description: 'Package parsing completed.',
        expanded: true,
        events: [
          {
            id: 'parity-audit-event',
            timestamp: '2026-04-24T18:30:00.000Z',
            actor: 'Fixture agent',
            actorSource: 'Server-derived',
            title: 'Manifest parsed',
            body: 'Parsed deterministic fixture manifest.',
            status: 'success' as const,
            externalLink: { href: 'javascript:alert(1)', label: 'Manifest' },
          },
        ],
      },
    ],
  };
  const hostileMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactAuditTrailPanel, { trail: hostileTrail }),
    ),
    vue: await renderVue(() => vueH(VueAuditTrailPanel, { trail: hostileTrail })),
    svelte: await renderSvelteComponent('AuditTrailPanel.svelte', {
      trail: hostileTrail,
    }),
  };
  for (const [adapter, html] of Object.entries(hostileMarkup)) {
    assert.equal(
      html.includes('javascript:'),
      false,
      `${adapter}: an unsafe evidence href must not survive into markup`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
});

test('G5 parity: the copy primitive renders the same idle contract in three adapters', async () => {
  const props = {
    code: 'export const value = 1;',
    copyLabel: 'Copy code',
    idSeed: 'parity-copy',
  };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactCopyableCode, props),
    ),
    vue: await renderVue(() => vueH(VueCopyableCode, props)),
    svelte: await renderSvelteComponent('CopyableCode.svelte', props),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    const document = dom.window.document;
    assert.equal(
      document
        .querySelector('.facetheory-stitch-copyable-code')
        ?.getAttribute('data-copy-state'),
      'idle',
      `${adapter}: the primitive starts in the idle state`,
    );
    const regions = document.querySelectorAll('[role="status"], [aria-live]');
    assert.equal(
      regions.length,
      1,
      `${adapter}: exactly one polite status region, so nothing is duplicated`,
    );
    assert.equal(
      regions[0]?.getAttribute('aria-live'),
      'polite',
      `${adapter}: the status region is polite`,
    );
    const button = document.querySelector(
      '.facetheory-stitch-copyable-code-button',
    );
    assert.equal(
      button?.getAttribute('aria-label'),
      'Copy code',
      `${adapter}: the button is named`,
    );
    assert.equal(
      button?.getAttribute('aria-describedby'),
      null,
      `${adapter}: nothing is described before an outcome exists`,
    );
    assert.equal(
      document
        .querySelector('.facetheory-stitch-copyable-code-value')
        ?.textContent?.trim(),
      props.code,
      `${adapter}: the visible payload is the raw code`,
    );
    assert.equal(
      document.querySelector('[data-copy-fallback="true"]'),
      null,
      `${adapter}: no fallback is offered before a failure`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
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
    // Svelte's ConsentItem is the `<li>`; the list is the consumer's, so the
    // row is wrapped the way a consumer wraps it.
    svelte: `<ul>${await renderSvelteComponent(
      'ConsentItem.svelte',
      props,
      'src/svelte/stitch-hosted-auth',
    )}</ul>`,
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
    svelte: await renderSvelteComponent('WizardRecoveryStatusPanel.svelte', {
      title: 'Wizard recovery',
      status,
    }),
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

  // Escalation is parity too: a failed or unknown recovery announces as an
  // alert, an in-flight one announces politely, in each adapter.
  const failed = { state: 'failed' as const, label: 'Failed' };
  const escalation = {
    react: {
      failed: renderToStaticMarkup(
        React.createElement(ReactWizardRecoveryStatusPanel, { status: failed }),
      ),
      polite: renderToStaticMarkup(
        React.createElement(ReactWizardRecoveryStatusPanel, { status }),
      ),
    },
    vue: {
      failed: await renderVue(() =>
        vueH(VueWizardRecoveryStatusPanel, { status: failed }),
      ),
      polite: await renderVue(() =>
        vueH(VueWizardRecoveryStatusPanel, { status }),
      ),
    },
    svelte: {
      failed: await renderSvelteComponent('WizardRecoveryStatusPanel.svelte', {
        title: 'Wizard recovery',
        status: failed,
      }),
      polite: await renderSvelteComponent('WizardRecoveryStatusPanel.svelte', {
        title: 'Wizard recovery',
        status,
      }),
    },
  };
  for (const [adapter, rows] of Object.entries(escalation)) {
    assert.equal(
      rows.failed.includes('role="alert"'),
      true,
      `${adapter}: a failed recovery must announce as an alert`,
    );
    assert.equal(
      rows.polite.includes('role="status"'),
      true,
      `${adapter}: an in-flight recovery must announce politely`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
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

/* -------------------------------------------------------------------------- */
/* G6 named panels: DisclosurePanel and WizardReconciliationPlanPanel         */
/* -------------------------------------------------------------------------- */

/**
 * The G6 estimates the round-0 Adversary found missing from the two panels the
 * gap list named: `DisclosurePanel` (`audit-trail-types.ts`) and
 * `WizardReconciliationPlanPanel` (`wizard-reconciliation-plan-types.ts`).
 * Both now carry the same optional `cost` / `shared` / `reversibility` fields
 * the pre-action composite does — the same `DisclosureEstimateSet`, resolved by
 * the same `resolveDisclosureEstimates` — and both are exercised here in all
 * three adapters.
 */
const namedPanelEstimates = {
  cost: { kind: 'unknown' as const },
  shared: {
    kind: 'known' as const,
    value: 'Nothing is shared with third parties.',
  },
  reversibility: {
    kind: 'known' as const,
    value: 'Reversible for 24 hours.',
    detail: 'Undo from the audit trail.',
    href: 'https://docs.example.com/reversible',
  },
};

const namedPanelBase = {
  panelId: 'parity-named-disclosure',
  label: 'Before you continue',
  expanded: true,
  safetyPolicy: 'no-secret-or-production-like-data' as const,
};

const reconciliationPlanTotals = {
  create: 0,
  update: 0,
  satisfied: 0,
  conflict: 0,
  blocked: 0,
  external: 0,
  noop: 0,
};

const reconciliationPlan = {
  rows: [],
  totals: reconciliationPlanTotals,
  safetyPolicy: 'no-secret-or-production-like-data' as const,
};

function assertKnownEstimateBlock(
  document: Document,
  adapter: string,
  surface: 'disclosure-panel' | 'reconciliation-plan',
): void {
  const block = document.querySelector('[data-disclosure-estimates="true"]');
  assert.notEqual(block, null, `${adapter}: the estimates block must render`);
  assert.equal(
    block?.getAttribute('data-estimate-surface'),
    surface,
    `${adapter}: the estimates block must name the surface it renders on`,
  );

  const subjects = Array.from(
    block?.querySelectorAll('[data-estimate-subject]') ?? [],
  ).map((node) => node.getAttribute('data-estimate-subject'));
  assert.deepEqual(
    subjects,
    ['cost', 'shared', 'reversibility'],
    `${adapter}: every supplied estimate must render in the shared subject order`,
  );

  const cost = block?.querySelector('[data-estimate-subject="cost"]');
  assert.equal(
    cost?.getAttribute('data-estimate-known'),
    'false',
    `${adapter}: the unknown cost must be marked unknown`,
  );
  assert.ok(
    cost?.textContent?.includes('not established'),
    `${adapter}: an unknown estimate must say "not established"`,
  );
  assert.equal(
    /(^|\D)0(\D|$)/.test(cost?.textContent ?? ''),
    false,
    `${adapter}: an unknown estimate must never read as a zero`,
  );

  const reversibility = block?.querySelector(
    '[data-estimate-subject="reversibility"]',
  );
  assert.equal(
    reversibility?.getAttribute('data-estimate-known'),
    'true',
    `${adapter}: a known estimate must be marked known`,
  );
  assert.ok(
    reversibility?.textContent?.includes('Reversible for 24 hours.'),
    `${adapter}: a known estimate must render its value`,
  );
  const link = reversibility?.querySelector('[data-estimate-href="true"]');
  assert.equal(
    link?.getAttribute('href'),
    'https://docs.example.com/reversible',
    `${adapter}: a safe estimate link must render as an anchor`,
  );
  assert.equal(
    link?.getAttribute('rel'),
    'noopener noreferrer',
    `${adapter}: an estimate link must carry rel=noopener noreferrer`,
  );
  assert.equal(
    link?.getAttribute('target'),
    '_blank',
    `${adapter}: an estimate link must open outside the current document`,
  );
}

test('G6 named panels: DisclosurePanel renders cost/shared/reversibility in all three adapters', async () => {
  const panel = { ...namedPanelBase, ...namedPanelEstimates };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactDisclosurePanel, { panel }),
    ),
    vue: await renderVue(() => vueH(VueDisclosurePanel, { panel })),
    svelte: await renderSvelteComponent('DisclosurePanel.svelte', { panel }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assertKnownEstimateBlock(dom.window.document, adapter, 'disclosure-panel');
  }
  await rm(svelteDir, { recursive: true, force: true });
});

test('G6 named panels: WizardReconciliationPlanPanel renders the same estimates in all three adapters', async () => {
  const plan = { ...reconciliationPlan, ...namedPanelEstimates };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactWizardReconciliationPlanPanel, { plan }),
    ),
    vue: await renderVue(() => vueH(VueWizardReconciliationPlanPanel, { plan })),
    svelte: await renderSvelteComponent('WizardReconciliationPlanPanel.svelte', {
      plan,
    }),
  };

  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assertKnownEstimateBlock(dom.window.document, adapter, 'reconciliation-plan');
  }

  // A panel-level estimate wins over the envelope, so a host can attach the
  // disclosure without rebuilding the plan object — in every adapter.
  const panelLevel = {
    cost: { kind: 'unknown' as const },
    shared: namedPanelEstimates.shared,
    reversibility: namedPanelEstimates.reversibility,
  };
  const overrideMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactWizardReconciliationPlanPanel, {
        plan: reconciliationPlan,
        ...panelLevel,
      }),
    ),
    vue: await renderVue(() =>
      vueH(VueWizardReconciliationPlanPanel, {
        plan: reconciliationPlan,
        ...panelLevel,
      }),
    ),
    svelte: await renderSvelteComponent('WizardReconciliationPlanPanel.svelte', {
      plan: reconciliationPlan,
      ...panelLevel,
    }),
  };
  for (const [adapter, html] of Object.entries(overrideMarkup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assertKnownEstimateBlock(dom.window.document, adapter, 'reconciliation-plan');
  }
  await rm(svelteDir, { recursive: true, force: true });
});

test('G6 control: omitting the estimate fields renders the pre-G6 panels unchanged', async () => {
  // Backward-compatibility control. A caller written against the pre-G6 panels
  // passes none of the new fields; nothing new may appear in the DOM, and the
  // explicit-undefined form must be byte-identical to the omitted form.
  const explicitUndefinedPanel = {
    ...namedPanelBase,
    cost: undefined,
    shared: undefined,
    reversibility: undefined,
  };
  const disclosureMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactDisclosurePanel, { panel: namedPanelBase }),
    ),
    vue: await renderVue(() => vueH(VueDisclosurePanel, { panel: namedPanelBase })),
    svelte: await renderSvelteComponent('DisclosurePanel.svelte', {
      panel: namedPanelBase,
    }),
  };
  const disclosureExplicitUndefined = {
    react: renderToStaticMarkup(
      React.createElement(ReactDisclosurePanel, {
        panel: explicitUndefinedPanel,
      }),
    ),
    vue: await renderVue(() =>
      vueH(VueDisclosurePanel, { panel: explicitUndefinedPanel }),
    ),
    svelte: await renderSvelteComponent('DisclosurePanel.svelte', {
      panel: explicitUndefinedPanel,
    }),
  };

  const planMarkup = {
    react: renderToStaticMarkup(
      React.createElement(ReactWizardReconciliationPlanPanel, {
        plan: reconciliationPlan,
      }),
    ),
    vue: await renderVue(() =>
      vueH(VueWizardReconciliationPlanPanel, { plan: reconciliationPlan }),
    ),
    svelte: await renderSvelteComponent('WizardReconciliationPlanPanel.svelte', {
      plan: reconciliationPlan,
    }),
  };
  const planExplicitUndefined = {
    react: renderToStaticMarkup(
      React.createElement(ReactWizardReconciliationPlanPanel, {
        plan: reconciliationPlan,
        cost: undefined,
        shared: undefined,
        reversibility: undefined,
      }),
    ),
    vue: await renderVue(() =>
      vueH(VueWizardReconciliationPlanPanel, {
        plan: reconciliationPlan,
        cost: undefined,
        shared: undefined,
        reversibility: undefined,
      }),
    ),
    svelte: await renderSvelteComponent('WizardReconciliationPlanPanel.svelte', {
      plan: reconciliationPlan,
      cost: undefined,
      shared: undefined,
      reversibility: undefined,
    }),
  };

  for (const [adapter, html] of Object.entries(disclosureMarkup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assert.equal(
      dom.window.document.querySelector('[data-disclosure-estimates]'),
      null,
      `${adapter}: DisclosurePanel without estimates must render no estimates block`,
    );
    assert.equal(
      /not established/i.test(dom.window.document.body.textContent ?? ''),
      false,
      `${adapter}: DisclosurePanel without estimates must not claim anything is unknown`,
    );
    assert.equal(
      html,
      disclosureExplicitUndefined[
        adapter as keyof typeof disclosureExplicitUndefined
      ],
      `${adapter}: omitted and explicitly-undefined estimates must render byte-identically`,
    );
  }
  for (const [adapter, html] of Object.entries(planMarkup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assert.equal(
      dom.window.document.querySelector('[data-disclosure-estimates]'),
      null,
      `${adapter}: a plan without estimates must render no estimates block`,
    );
    assert.equal(
      html,
      planExplicitUndefined[adapter as keyof typeof planExplicitUndefined],
      `${adapter}: omitted and explicitly-undefined plan estimates must render byte-identically`,
    );
  }
  // The Svelte SSR fixtures additionally pin the no-estimate Svelte output
  // byte-for-byte against the committed snapshots in
  // `ts/test/fixtures/svelte-ssr/**`, so a regression to that render fails
  // there too. (Svelte emits one hydration anchor comment for the empty
  // estimates block; the snapshots record exactly that and nothing else.)
  await rm(svelteDir, { recursive: true, force: true });
});

test('G6 one source of truth: every surface resolves estimates through the same resolver', () => {
  assert.deepEqual(
    [...DISCLOSURE_ESTIMATE_SUBJECTS],
    ['cost', 'shared', 'reversibility'],
    'the shared subject list is the render order every surface uses',
  );

  const resolved = resolveDisclosureEstimates(namedPanelEstimates);
  assert.deepEqual(
    resolved.map((estimate) => estimate.subject),
    ['cost', 'shared', 'reversibility'],
  );
  assert.equal(resolved[0]?.unknown, true);
  assert.equal(resolved[0]?.value, DISCLOSURE_NOT_ESTABLISHED_LABEL);
  assert.equal(resolved[2]?.href, 'https://docs.example.com/reversible');
  assert.equal(resolved[2]?.hrefLabel, 'Details');

  // The composite delegates to the same resolver rather than formatting a
  // second time.
  const composite = resolvePreActionDisclosure({
    changes: ['A new S3 assets bucket is created'],
    ...namedPanelEstimates,
  });
  assert.deepEqual(
    composite.estimates,
    resolved,
    'the composite must resolve estimates exactly as the named panels do',
  );

  // An empty known value is treated as unknown everywhere, so a blank can never
  // look like a zero.
  const blank = resolveDisclosureEstimates({
    cost: { kind: 'known', value: '   ' },
  });
  assert.equal(blank[0]?.unknown, true);
  assert.equal(blank[0]?.value, DISCLOSURE_NOT_ESTABLISHED_LABEL);

  // An estimate the host did not supply resolves to nothing at all.
  assert.deepEqual(resolveDisclosureEstimates({}), []);
});

test('G6 link safety: an unsafe estimate href never reaches an anchor in any adapter', async () => {
  const panel = {
    ...namedPanelBase,
    cost: {
      kind: 'known' as const,
      value: 'No new charge.',
      href: 'javascript:alert(1)',
    },
  };
  const markup = {
    react: renderToStaticMarkup(
      React.createElement(ReactDisclosurePanel, { panel }),
    ),
    vue: await renderVue(() => vueH(VueDisclosurePanel, { panel })),
    svelte: await renderSvelteComponent('DisclosurePanel.svelte', { panel }),
  };
  for (const [adapter, html] of Object.entries(markup)) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
    assert.equal(
      dom.window.document.querySelector('[data-estimate-href]'),
      null,
      `${adapter}: an unsafe scheme must never render as an anchor`,
    );
    assert.equal(
      html.includes('javascript:'),
      false,
      `${adapter}: the unsafe scheme must not survive into the markup`,
    );
    assert.ok(
      dom.window.document.body.textContent?.includes('No new charge.'),
      `${adapter}: the estimate itself still renders`,
    );
  }
  await rm(svelteDir, { recursive: true, force: true });
});
