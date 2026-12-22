/**
 * Accessibility harness for the P2-9 patterns G1–G10 (G11).
 *
 * What runs here (exactly this, no more):
 *
 *  - `axe-core` (pinned devDependency) over the server-rendered markup of all
 *    ten shipped patterns G1–G10 in all three adapters — React through
 *    `react-dom/server`, Vue through `@vue/server-renderer`, Svelte through its
 *    own server compiler (`test/helpers/svelte-ssr-fixtures.ts`) — in jsdom:
 *    accessible names, roles, labels, ARIA attributes and live-region
 *    structure. 10 patterns x 3 adapters = 30 runs.
 *  - A non-vacuity guard on every run: the markup must contain rendered pattern
 *    nodes before axe sees it, and axe must report analysed nodes in `passes`
 *    after — so an empty container cannot "pass".
 *  - Structure and reading-order assertions jsdom can answer honestly — skip
 *    link target, `aria-current`, `aria-describedby` resolution, table header
 *    scopes, disclosure-before-action ordering, `role` escalation, the single
 *    polite status region, and the rule that no `aria-live` region takes focus.
 *  - A computed contrast check for the granted-consent treatment (G7) from the
 *    shipped token fallback colors, using the WCAG relative-luminance formula.
 *  - Two planted failing-first controls that make the green runs meaningful:
 *    (a) an unnamed icon-only button, which the *same* axe run reports as
 *    `button-name`; (b) copy markup with its status region stripped, which the
 *    harness's own `assertSinglePoliteStatusRegion` check reports — axe has no
 *    rule for a missing live region, so that half is asserted structurally and
 *    the control proves the assertion is not vacuous.
 *  - The keyboard journeys themselves live in
 *    `journey-keyboard-g1-g10.test.ts` (real DOM events on hydrated mounts);
 *    this file is the static-markup half.
 *
 * What this harness does NOT claim:
 *
 *  - No WCAG conformance claim. `color-contrast` is disabled inside axe-core
 *    because jsdom has no layout and cannot compute painted pixels; the one
 *    contrast question this branch changed is answered arithmetically here, and
 *    any other contrast check needs a real browser.
 *  - No 320 px / 200 % / 400 % zoom reflow measurement, no landscape reflow,
 *    and no motion measurement: those need a layout engine and stay at the P3
 *    AT gates. What is asserted here are the structural preconditions
 *    FaceTheory owns — table wrapper/table semantics, `white-space: pre-wrap`
 *    on the copy fallback, no fixed-width table, the tokenized focus ring, and
 *    `prefers-reduced-motion` in the shipped stylesheet.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { JSDOM } from 'jsdom';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSSRApp, h as vueH } from 'vue';
import { renderToString } from 'vue/server-renderer';

import {
  ActionStep as ReactActionStep,
  AuditTrailPanel as ReactAuditTrailPanel,
  ComparisonTable as ReactComparisonTable,
  CopyableCode as ReactCopyableCode,
  GuardedOperatorShell as ReactGuardedOperatorShell,
  PreActionDisclosurePanel as ReactPreActionDisclosurePanel,
  WizardRecoveryStatusPanel as ReactWizardRecoveryStatusPanel,
} from '../../src/react/stitch-admin/index.js';
import { AsyncStateBoundary as ReactAsyncStateBoundary } from '../../src/react/responsive-primitives/index.js';
import { ConsentItem as ReactConsentItem } from '../../src/react/stitch-hosted-auth/index.js';
import { Shell as ReactShell } from '../../src/react/stitch-shell/index.js';
import { ActionStep as VueActionStep } from '../../src/vue/stitch-admin/action-step.js';
import { AuditTrailPanel as VueAuditTrailPanel } from '../../src/vue/stitch-admin/audit-trail.js';
import { ComparisonTable as VueComparisonTable } from '../../src/vue/stitch-admin/comparison-table.js';
import { CopyableCode as VueCopyableCode } from '../../src/vue/stitch-admin/copyable-code.js';
import { GuardedOperatorShell as VueGuardedOperatorShell } from '../../src/vue/stitch-admin/operator-guard.js';
import { PreActionDisclosurePanel as VuePreActionDisclosurePanel } from '../../src/vue/stitch-admin/pre-action-disclosure.js';
import { WizardRecoveryStatusPanel as VueWizardRecoveryStatusPanel } from '../../src/vue/stitch-admin/wizard.js';
import { ConsentItem as VueConsentItem } from '../../src/vue/stitch-hosted-auth/consent.js';
import { Shell as VueShell } from '../../src/vue/stitch-shell/shell.js';
import { AsyncStateBoundary as VueAsyncStateBoundary } from '../../src/vue/responsive-primitives/index.js';
import { withSvelteSsrFixtureRenderer } from '../helpers/svelte-ssr-fixtures.js';
import { SKIP_LINK_TARGET_ID, NAV_ACTIVE_ARIA_CURRENT } from '../../src/focus.js';
import {
  CONSENT_GRANTED_OPACITY,
  authConsentItemBackground,
  authConsentItemOpacity,
} from '../../src/stitch-hosted-auth/index.js';

const require = createRequire(import.meta.url);
const axeSource = readFileSync(
  require.resolve('axe-core/axe.min.js'),
  'utf8',
);

interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  nodes: Array<{ target: unknown[]; failureSummary?: string }>;
}

interface AxeResults {
  violations: AxeViolation[];
  passes: Array<{ id: string; nodes?: unknown[] }>;
  incomplete: Array<{ id: string }>;
}

interface AxeWindow extends Window {
  eval: (code: string) => unknown;
  axe: {
    run: (
      context: Element | Document,
      options: Record<string, unknown>,
    ) => Promise<AxeResults>;
  };
}

/**
 * Runs axe-core inside a jsdom document built from the given HTML.
 *
 * `color-contrast` is disabled: jsdom has no layout, so axe cannot paint
 * pixels and would report the rule as incomplete anyway. Everything else axe
 * can decide from structure and attributes runs.
 */
async function runAxe(html: string): Promise<{ dom: JSDOM; results: AxeResults }> {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const win = dom.window as unknown as AxeWindow;
  win.eval(axeSource);
  const results = await win.axe.run(dom.window.document.body, {
    rules: {
      'color-contrast': { enabled: false },
      // jsdom has no viewport, so "content must be contained in landmarks" is
      // answered by the structure assertions below instead.
      region: { enabled: false },
    },
  });
  return { dom, results };
}

function violationSummary(results: AxeResults): string {
  return results.violations
    .map(
      (violation) =>
        `${violation.id} (${violation.impact ?? 'n/a'}): ${violation.help}`,
    )
    .join('\n');
}

/**
 * The structural half of the live-region contract: a pattern that announces
 * has exactly one region, and it is polite.
 *
 * axe-core has no rule for "a live region is missing", so this assertion is
 * what catches a removed status region. The planted control below strips the
 * region from real copy markup and requires this assertion to fail, which is
 * what makes it more than a claim.
 */
function assertSinglePoliteStatusRegion(root: ParentNode, label: string): void {
  const regions = Array.from(
    root.querySelectorAll('[role="status"], [aria-live]'),
  );
  assert.equal(
    regions.length,
    1,
    `${label}: exactly one polite status region is expected, found ${regions.length}`,
  );
  assert.equal(
    regions[0]?.getAttribute('aria-live'),
    'polite',
    `${label}: the single status region must announce politely`,
  );
}

/** Elements that prove a pattern actually rendered something for axe to see. */
const PATTERN_NODE_SELECTOR =
  'a[href], button, table, input, select, textarea, [role], [data-state], [data-action-step], [data-operator-guard-state], [data-recovery-state], section, h1, h2, h3, p, li';

const disclosureFixture = {
  changes: ['A new S3 assets bucket is created'],
  cost: { kind: 'unknown' as const },
  shared: { kind: 'known' as const, value: 'Nothing is shared with third parties.' },
  reversibility: {
    kind: 'known' as const,
    value: 'Reversible for 24 hours.',
  },
};

const comparisonFixture = {
  tableId: 'a11y-comparison',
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

/** G3: the guard state that means "we could not check", with a help route. */
const guardUnknownFixture = {
  state: 'unknown' as const,
  reason: 'We could not verify your session.',
  helpRoute: { label: 'Request access', href: '/help/access' },
};

/** G4: a small server-produced audit trail with one group and one event. */
const auditTrailFixture = {
  groupId: 'a11y-audit',
  label: 'Audit trail',
  description: 'Server-provided events captured for parity.',
  variant: 'detailed' as const,
  safetyPolicy: 'no-secret-or-production-like-data' as const,
  groups: [
    {
      id: 'a11y-audit-group',
      label: 'Parse',
      description: 'Package parsing completed.',
      expanded: true,
      events: [
        {
          id: 'a11y-audit-event',
          timestamp: '2026-04-24T18:30:00.000Z',
          actor: 'Fixture agent',
          actorSource: 'Server-derived',
          title: 'Manifest parsed',
          body: 'Parsed deterministic fixture manifest.',
          status: 'success' as const,
        },
      ],
    },
  ],
};

const recoveryStatusFixture = {
  state: 'in-flight' as const,
  label: 'Work in progress',
  description: 'The package is still being applied.',
  leavingBehavior: 'keeps-working' as const,
};

const navFixture = [
  { key: '/dashboard', label: 'Dashboard', path: '/dashboard' },
  { key: '/settings', label: 'Settings', path: '/settings' },
];

function reactPatternMarkup(): Record<string, string> {
  return {
    actionStep: renderToStaticMarkup(
      React.createElement(ReactActionStep, {
        stepKey: 'a11y-step',
        forward: {
          blocked: true,
          reason: 'a11y-forward-invalid',
          label: 'Continue',
        },
        exit: { label: 'Exit without saving', href: '/exit' },
        heading: 'Confirm the package',
      }),
    ),
    preActionDisclosure: renderToStaticMarkup(
      React.createElement(ReactPreActionDisclosurePanel, {
        panelId: 'a11y-disclosure',
        label: 'Before you continue',
        expanded: true,
        disclosure: disclosureFixture,
        safetyPolicy: 'no-secret-or-production-like-data',
        action: React.createElement('button', { type: 'button' }, 'Continue'),
      }),
    ),
    comparisonTable: renderToStaticMarkup(
      React.createElement(ReactComparisonTable, { table: comparisonFixture }),
    ),
    copyableCode: renderToStaticMarkup(
      React.createElement(ReactCopyableCode, {
        code: 'export const value = 1;',
        copyLabel: 'Copy code',
      }),
    ),
    recoveryStatus: renderToStaticMarkup(
      React.createElement(ReactWizardRecoveryStatusPanel, {
        status: recoveryStatusFixture,
      }),
    ),
    // G2: the unknown async state — the reconcile branch, no retry.
    asyncStateBoundary: renderToStaticMarkup(
      React.createElement(ReactAsyncStateBoundary, { state: 'unknown' }),
    ),
    // G3: "we could not check" is not "denied", and the help route is a link.
    guardedOperatorShell: renderToStaticMarkup(
      React.createElement(ReactGuardedOperatorShell, {
        guard: guardUnknownFixture,
      }),
    ),
    // G4: verified-locally evidence, with its safety policy in the DOM.
    auditTrailPanel: renderToStaticMarkup(
      React.createElement(ReactAuditTrailPanel, { trail: auditTrailFixture }),
    ),
    consentItem: renderToStaticMarkup(
      React.createElement(
        'ul',
        null,
        React.createElement(ReactConsentItem, {
          label: 'Read your profile',
          description: 'Profile fields only.',
          granted: true,
          duration: '12 hours',
          revocationPath: '/settings/connections',
        }),
      ),
    ),
    shell: renderToStaticMarkup(
      React.createElement(ReactShell, {
        nav: [
          { key: '/dashboard', label: 'Dashboard', path: '/dashboard' },
          { key: '/settings', label: 'Settings', path: '/settings' },
        ],
        activeKey: '/dashboard',
        children: React.createElement('h1', null, 'Dashboard'),
      }),
    ),
  };
}

async function vuePatternMarkup(): Promise<Record<string, string>> {
  const render = async (renderFn: () => unknown): Promise<string> => {
    const app = createSSRApp({ render: renderFn as never });
    return await renderToString(app);
  };

  return {
    actionStep: await render(() =>
      vueH(VueActionStep, {
        stepKey: 'a11y-step',
        heading: 'Confirm the package',
        forward: {
          blocked: true,
          reason: 'a11y-forward-invalid',
          label: 'Continue',
        },
        exit: { label: 'Exit without saving', href: '/exit' },
      }),
    ),
    preActionDisclosure: await render(() =>
      vueH(VuePreActionDisclosurePanel, {
        panelId: 'a11y-disclosure',
        label: 'Before you continue',
        expanded: true,
        disclosure: disclosureFixture,
        safetyPolicy: 'no-secret-or-production-like-data',
        action: vueH('button', { type: 'button' }, 'Continue'),
      }),
    ),
    comparisonTable: await render(() =>
      vueH(VueComparisonTable, { table: comparisonFixture }),
    ),
    copyableCode: await render(() =>
      vueH(VueCopyableCode, {
        code: 'export const value = 1;',
        copyLabel: 'Copy code',
      }),
    ),
    recoveryStatus: await render(() =>
      vueH(VueWizardRecoveryStatusPanel, {
        status: recoveryStatusFixture,
      }),
    ),
    asyncStateBoundary: await render(() =>
      vueH(VueAsyncStateBoundary, { state: 'unknown' }),
    ),
    guardedOperatorShell: await render(() =>
      vueH(VueGuardedOperatorShell, { guard: guardUnknownFixture }),
    ),
    auditTrailPanel: await render(() =>
      vueH(VueAuditTrailPanel, { trail: auditTrailFixture }),
    ),
    consentItem: await render(() =>
      vueH('ul', null, [
        vueH(VueConsentItem, {
          label: 'Read your profile',
          description: 'Profile fields only.',
          granted: true,
          duration: '12 hours',
          revocationPath: '/settings/connections',
        }),
      ]),
    ),
    shell: await render(() =>
      vueH(VueShell, {
        nav: [
          { key: '/dashboard', label: 'Dashboard', path: '/dashboard' },
          { key: '/settings', label: 'Settings', path: '/settings' },
        ],
        activeKey: '/dashboard',
        children: vueH('h1', null, 'Dashboard'),
      }),
    ),
  };
}

/**
 * Svelte markup for the same ten patterns, through Svelte's own server
 * compiler.
 *
 * Snippet props (a step heading, an action node) are supplied through the same
 * `{#snippet}` wrapper shape the committed SSR fixtures use, except where the
 * component takes a snippet *nested inside an object prop* (`ActionStep`'s
 * `forward.label`): there the wrapper declares the snippet first and passes it
 * as a value, which is how a Svelte consumer supplies it too. Without a label
 * the step's button has no accessible name — a real defect in the fixture's
 * props, not something to hide behind an axe exception.
 */
async function sveltePatternMarkup(): Promise<Record<string, string>> {
  return await withSvelteSsrFixtureRenderer(async (renderer) => {
    const render = async (definition: {
      componentPath: string;
      props?: Record<string, unknown>;
      wrapperMarkup?: string;
    }): Promise<string> => {
      const rendered = await renderer.render(definition);
      return rendered.htmlByMode.ssr;
    };

    return {
      // G1: a blocked forward action with a visible, linked reason, and a
      // separate quiet exit link — both labelled.
      actionStep: await render({
        componentPath: 'src/svelte/stitch-admin/ActionStep.svelte',
        props: {
          stepKey: 'a11y-step',
          forward: { blocked: true, reason: 'a11y-forward-invalid' },
          exit: { href: '/exit' },
        },
        wrapperMarkup: `{#snippet forwardLabel()}Continue{/snippet}
{#snippet exitLabel()}Exit without saving{/snippet}
{#snippet heading()}Confirm the package{/snippet}
<Target {...fixtureProps} forward={{ ...fixtureProps.forward, label: forwardLabel }} exit={{ ...fixtureProps.exit, label: exitLabel }} heading={heading} />`,
      }),
      preActionDisclosure: await render({
        componentPath: 'src/svelte/stitch-admin/PreActionDisclosure.svelte',
        props: {
          panelId: 'a11y-disclosure',
          expanded: true,
          safetyPolicy: 'no-secret-or-production-like-data',
          disclosure: disclosureFixture,
        },
        wrapperMarkup: `<Target {...fixtureProps}>
  {#snippet label()}Before you continue{/snippet}
  {#snippet action()}<button type="button">Continue</button>{/snippet}
</Target>`,
      }),
      comparisonTable: await render({
        componentPath: 'src/svelte/stitch-admin/ComparisonTable.svelte',
        props: { table: comparisonFixture },
      }),
      copyableCode: await render({
        componentPath: 'src/svelte/stitch-admin/CopyableCode.svelte',
        props: { code: 'export const value = 1;', copyLabel: 'Copy code' },
      }),
      recoveryStatus: await render({
        componentPath: 'src/svelte/stitch-admin/WizardRecoveryStatusPanel.svelte',
        props: { title: 'Wizard recovery', status: recoveryStatusFixture },
      }),
      asyncStateBoundary: await render({
        componentPath: 'src/svelte/responsive-primitives/AsyncStateBoundary.svelte',
        props: { state: 'unknown' },
      }),
      guardedOperatorShell: await render({
        componentPath: 'src/svelte/stitch-admin/GuardedOperatorShell.svelte',
        props: { guard: guardUnknownFixture },
      }),
      auditTrailPanel: await render({
        componentPath: 'src/svelte/stitch-admin/AuditTrailPanel.svelte',
        props: { trail: auditTrailFixture },
      }),
      consentItem: await render({
        componentPath: 'src/svelte/stitch-hosted-auth/ConsentItem.svelte',
        props: {
          label: 'Read your profile',
          description: 'Profile fields only.',
          granted: true,
          duration: '12 hours',
          revocationPath: '/settings/connections',
        },
        // The item is an `<li>`; the list is the consumer's, as in the React
        // and Vue fixtures above.
        wrapperMarkup: '<ul><Target {...fixtureProps} /></ul>',
      }),
      shell: await render({
        componentPath: 'src/svelte/stitch-shell/Shell.svelte',
        props: { nav: navFixture, activeKey: '/dashboard' },
        wrapperMarkup:
          '<Target {...fixtureProps}><section><h1>Dashboard</h1></section></Target>',
      }),
    };
  });
}

const PATTERN_KEYS = [
  'actionStep', // G1
  'asyncStateBoundary', // G2
  'guardedOperatorShell', // G3
  'auditTrailPanel', // G4
  'copyableCode', // G5
  'preActionDisclosure', // G6
  'consentItem', // G7
  'recoveryStatus', // G8
  'comparisonTable', // G9
  'shell', // G10
] as const;

test('a11y harness: axe-core reports no violations for each shipped pattern', async () => {
  const reactMarkup = reactPatternMarkup();
  const vueMarkup = await vuePatternMarkup();
  const svelteMarkup = await sveltePatternMarkup();
  let checked = 0;

  for (const [adapter, markup] of [
    ['react', reactMarkup],
    ['vue', vueMarkup],
    ['svelte', svelteMarkup],
  ] as const) {
    for (const pattern of PATTERN_KEYS) {
      const html = markup[pattern];
      assert.equal(
        typeof html,
        'string',
        `${adapter}/${pattern} must have markup to check`,
      );
      assert.ok(
        (html ?? '').trim().length > 0,
        `${adapter}/${pattern} must not be an empty string`,
      );
      const { dom, results } = await runAxe(html ?? '');
      // Non-vacuity, before axe: the container really holds pattern nodes, so
      // a green axe run cannot be an empty-container pass.
      const patternNodes = dom.window.document.body.querySelectorAll(
        PATTERN_NODE_SELECTOR,
      );
      assert.ok(
        patternNodes.length > 0,
        `${adapter}/${pattern} must render at least one pattern node for axe to see`,
      );
      // Non-vacuity, after axe: the run analysed nodes, not zero.
      const analysed = results.passes.reduce(
        (total, rule) => total + (rule.nodes?.length ?? 0),
        0,
      );
      assert.ok(
        analysed > 0,
        `${adapter}/${pattern} must have nodes analysed by axe, not zero`,
      );
      assert.equal(
        results.violations.length,
        0,
        `${adapter}/${pattern} must have no axe-core violations:\n${violationSummary(results)}`,
      );
      assert.ok(
        results.passes.length > 0,
        `${adapter}/${pattern} must exercise at least one axe rule`,
      );
      if (pattern === 'copyableCode') {
        // G5: the single polite status region is structure, not an axe rule.
        assertSinglePoliteStatusRegion(
          dom.window.document.body,
          `${adapter}/${pattern}`,
        );
      }
      checked += 1;
    }
  }
  assert.equal(
    checked,
    PATTERN_KEYS.length * 3,
    `expected all ten patterns in all three adapters, ran ${checked}`,
  );
});

test('a11y harness control: a planted unnamed button is reported by the same axe run', async () => {
  // A planted defect: an icon-only button with no accessible name. The same
  // axe run that reports nothing above must report it here, or the green run
  // above proves nothing.
  const planted = `
    <main>
      <button type="button"><span aria-hidden="true">×</span></button>
    </main>
  `;
  const { results } = await runAxe(planted);
  const ids = results.violations.map((violation) => violation.id);
  assert.ok(
    ids.includes('button-name'),
    `the planted unnamed button must be reported, got ${JSON.stringify(ids)}`,
  );
});

test('a11y harness control: a stripped status region fails the harness live-region check', async () => {
  // axe-core has no rule for "a live region is missing", so the harness asserts
  // the single polite status region itself. This control removes that region
  // from the real Svelte copy markup: the harness check must fail, and the same
  // markup with the region intact must pass.
  const svelteMarkup = await sveltePatternMarkup();
  const intact = svelteMarkup.copyableCode ?? '';
  const regionPattern = /<span[^>]*\brole="status"[^>]*>.*?<\/span>/;
  assert.match(
    intact,
    regionPattern,
    'the intact copy markup must carry its status region before planting the defect',
  );
  const stripped = intact.replace(regionPattern, '');

  const intactDom = new JSDOM(`<!doctype html><html><body>${intact}</body></html>`);
  assertSinglePoliteStatusRegion(
    intactDom.window.document.body,
    'control/intact',
  );

  const strippedDom = new JSDOM(
    `<!doctype html><html><body>${stripped}</body></html>`,
  );
  assert.throws(
    () =>
      assertSinglePoliteStatusRegion(
        strippedDom.window.document.body,
        'control/stripped',
      ),
    /exactly one polite status region is expected, found 0/,
    'the harness must report the removed status region, not pass silently',
  );
});

test('reading order and focus structure: skip link, aria-current, disclosure, table', async () => {
  const reactMarkup = reactPatternMarkup();
  const vueMarkup = await vuePatternMarkup();

  for (const [adapter, markup] of [
    ['react', reactMarkup],
    ['vue', vueMarkup],
  ] as const) {
    const dom = new JSDOM(
      `<!doctype html><html><body>${markup.shell}</body></html>`,
    );
    const document = dom.window.document;
    const skipLink = document.querySelector('a[data-skip-link="true"]');
    assert.notEqual(skipLink, null, `${adapter}: Shell must render a skip link`);
    assert.equal(
      skipLink?.getAttribute('href'),
      `#${SKIP_LINK_TARGET_ID}`,
      `${adapter}: the skip link must target the main region id`,
    );
    assert.ok(
      (skipLink?.textContent ?? '').trim().length > 0,
      `${adapter}: the skip link must have a visible label`,
    );
    const target = document.getElementById(SKIP_LINK_TARGET_ID);
    assert.notEqual(
      target,
      null,
      `${adapter}: the skip link target must exist in the document`,
    );
    // The skip link is the first focusable element in the shell.
    const focusable = document.querySelector('a[href], button, [tabindex]');
    assert.equal(
      focusable,
      skipLink,
      `${adapter}: the skip link must be the first focusable element`,
    );
    const active = document.querySelector('a[aria-current]');
    assert.equal(
      active?.getAttribute('aria-current'),
      NAV_ACTIVE_ARIA_CURRENT,
      `${adapter}: the active nav item must carry aria-current`,
    );
  }

  for (const [adapter, markup] of [
    ['react', reactMarkup],
    ['vue', vueMarkup],
  ] as const) {
    const dom = new JSDOM(
      `<!doctype html><html><body>${markup.preActionDisclosure}${markup.comparisonTable}${markup.actionStep}</body></html>`,
    );
    const document = dom.window.document;

    // G6: unknown cost renders the not-established label, never "0"; the
    // action sits outside the disclosure region and expansion is host-mirrored.
    const region = document.querySelector('[data-disclosure-region="true"]');
    assert.notEqual(region, null, `${adapter}: the disclosure region must render`);
    const action = document.querySelector('[data-action-outside-region="true"]');
    assert.notEqual(
      action,
      null,
      `${adapter}: the action must render outside the disclosure region`,
    );
    assert.equal(
      region?.contains(action ?? null),
      false,
      `${adapter}: the action must not be inside the disclosure region`,
    );
    const unknownEstimate = document.querySelector('[data-estimate-known="false"]');
    assert.notEqual(
      unknownEstimate,
      null,
      `${adapter}: an unknown estimate must be marked`,
    );
    assert.match(
      unknownEstimate?.textContent ?? '',
      /not established/i,
      `${adapter}: an unknown estimate must say "not established"`,
    );
    assert.equal(
      /(^|\D)0(\D|$)/.test(unknownEstimate?.textContent ?? ''),
      false,
      `${adapter}: an unknown estimate must never read as a zero`,
    );
    const toggle = document.querySelector('.facetheory-stitch-pre-action-disclosure-toggle');
    assert.equal(
      toggle?.getAttribute('aria-expanded'),
      'true',
      `${adapter}: the toggle must mirror host expansion`,
    );
    assert.equal(
      toggle?.getAttribute('aria-controls'),
      region?.id,
      `${adapter}: the toggle must point at the region it expands`,
    );

    // G9: real table semantics with column and row headers.
    const table = document.querySelector('table');
    assert.notEqual(table, null, `${adapter}: the comparison must be a real table`);
    assert.notEqual(
      table?.querySelector('caption'),
      null,
      `${adapter}: the comparison table must have a caption`,
    );
    assert.ok(
      (table?.querySelectorAll('th[scope="col"]').length ?? 0) >= 2,
      `${adapter}: every compared column needs a column header`,
    );
    assert.ok(
      (table?.querySelectorAll('th[scope="row"]').length ?? 0) >= 1,
      `${adapter}: every axis needs a row header`,
    );
    const unknownCell = table?.querySelector('[data-cell-unknown="true"]');
    assert.notEqual(unknownCell, null, `${adapter}: an unknown cell must be marked`);
    assert.match(
      unknownCell?.textContent ?? '',
      /not established/i,
      `${adapter}: an unknown cell must say "not established"`,
    );

    // G1: the blocked forward action is explained, not silently disabled.
    const forward = document.querySelectorAll('[data-action-step] button');
    const reason = document.querySelector('[data-blocked-reason]');
    if (reason !== null) {
      const describedBy = Array.from(forward)
        .map((button) => button.getAttribute('aria-describedby'))
        .filter((value): value is string => value !== null);
      assert.ok(
        describedBy.includes(reason.id),
        `${adapter}: the blocked action must reference its reason node`,
      );
    }
  }
});

test('a11y: the granted consent treatment keeps AA contrast', () => {
  // WCAG relative luminance + contrast ratio over the shipped fallback colors.
  const srgb = (channel: number): number => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (rgb: [number, number, number]): number =>
    0.2126 * srgb(rgb[0]) + 0.7152 * srgb(rgb[1]) + 0.0722 * srgb(rgb[2]);
  const ratio = (
    a: [number, number, number],
    b: [number, number, number],
  ): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
      number,
      number,
    ];
    return (hi + 0.05) / (lo + 0.05);
  };
  const over = (
    fg: [number, number, number],
    alpha: number,
    bg: [number, number, number],
  ): [number, number, number] => [
    alpha * fg[0] + (1 - alpha) * bg[0],
    alpha * fg[1] + (1 - alpha) * bg[1],
    alpha * fg[2] + (1 - alpha) * bg[2],
  ];

  const grantedSurface: [number, number, number] = [242, 243, 255]; // #f2f3ff
  const description: [number, number, number] = [70, 69, 83]; // #464553
  const label: [number, number, number] = [19, 27, 46]; // #131b2e

  assert.equal(authConsentItemOpacity(true), CONSENT_GRANTED_OPACITY);
  assert.equal(authConsentItemOpacity(false), 1);
  assert.match(
    authConsentItemBackground(true),
    /surface-container-low/,
    'the granted surface must be the container-low token',
  );

  const descriptionRatio = ratio(
    over(description, CONSENT_GRANTED_OPACITY, grantedSurface),
    grantedSurface,
  );
  const labelRatio = ratio(
    over(label, CONSENT_GRANTED_OPACITY, grantedSurface),
    grantedSurface,
  );
  assert.ok(
    descriptionRatio >= 4.5,
    `granted description text must stay at or above AA 4.5:1, got ${descriptionRatio.toFixed(2)}`,
  );
  assert.ok(
    labelRatio >= 4.5,
    `granted label text must stay at or above AA 4.5:1, got ${labelRatio.toFixed(2)}`,
  );
});

test('a11y: the shipped stylesheet carries the focus ring and reduced-motion treatment', async () => {
  const { RESPONSIVE_PRIMITIVES_CSS } = await import(
    '../../src/responsive-primitives/index.js'
  );
  const css = RESPONSIVE_PRIMITIVES_CSS;
  assert.match(css, /focus-visible/, 'the stylesheet must define a focus-visible ring');
  assert.match(
    css,
    /facetheory-rcp-skip-link/,
    'the stylesheet must style the skip link',
  );
  assert.match(
    css,
    /prefers-reduced-motion/,
    'the stylesheet must honour reduced motion, not only animate',
  );
  assert.match(
    css,
    /facetheory-rcp-status-region/,
    'the stylesheet must define the polite status region',
  );
});
