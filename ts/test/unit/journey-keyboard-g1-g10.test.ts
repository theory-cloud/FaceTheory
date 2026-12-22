/**
 * Scripted keyboard journeys for the P2-9 patterns G1–G10 (round-1 closure of
 * ADV-FT703-R0-F2).
 *
 * Round 0 shipped the patterns but no keyboard journey: every assertion was
 * static markup. This file drives real DOM events against hydrated components —
 * React through `react-dom/client`, Vue through `createApp`, Svelte through its
 * client compiler — and asserts what a keyboard user gets: where focus is, what
 * activation does, what is announced, and what is reachable.
 *
 * Proof boundary (stated, not implied):
 *
 *  - jsdom dispatches key events but implements neither Enter/Space→click
 *    synthesis nor Tab focus movement. `activateByKeyboard` supplies the
 *    browser's activation half (key event, then click when not cancelled), and
 *    `tabbableElements` supplies the tab order a browser computes from the same
 *    DOM. Nothing here pretends jsdom paints or navigates.
 *  - No claim is made about painted contrast, 320 px / 200–400 % zoom reflow, or
 *    landscape reflow: those need a real layout engine and belong to the P3 AT
 *    gates. The structural preconditions they depend on are asserted here and
 *    in `a11y-patterns.test.ts`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// Must be first: it installs the jsdom document before any module that captures
// the document at evaluation time (Vue's runtime-dom is one).
import '../helpers/install-dom-globals.js';

import * as React from 'react';

import {
  ActionStep as ReactActionStep,
  ComparisonTable as ReactComparisonTable,
  CopyableCode as ReactCopyableCode,
  GuardedOperatorShell as ReactGuardedOperatorShell,
  PreActionDisclosurePanel as ReactPreActionDisclosurePanel,
  WizardRecoveryStatusPanel as ReactWizardRecoveryStatusPanel,
} from '../../src/react/stitch-admin/index.js';
import { ConsentItem as ReactConsentItem } from '../../src/react/stitch-hosted-auth/index.js';
import { Shell as ReactShell } from '../../src/react/stitch-shell/index.js';
import { AsyncStateBoundary as ReactAsyncStateBoundary } from '../../src/react/responsive-primitives/index.js';
import { ActionStep as VueActionStep } from '../../src/vue/stitch-admin/action-step.js';
import { ComparisonTable as VueComparisonTable } from '../../src/vue/stitch-admin/comparison-table.js';
import { CopyableCode as VueCopyableCode } from '../../src/vue/stitch-admin/copyable-code.js';
import { GuardedOperatorShell as VueGuardedOperatorShell } from '../../src/vue/stitch-admin/operator-guard.js';
import { PreActionDisclosurePanel as VuePreActionDisclosurePanel } from '../../src/vue/stitch-admin/pre-action-disclosure.js';
import { WizardRecoveryStatusPanel as VueWizardRecoveryStatusPanel } from '../../src/vue/stitch-admin/wizard.js';
import { ConsentItem as VueConsentItem } from '../../src/vue/stitch-hosted-auth/consent.js';
import { Shell as VueShell } from '../../src/vue/stitch-shell/shell.js';
import { AsyncStateBoundary as VueAsyncStateBoundary } from '../../src/vue/responsive-primitives/index.js';
import {
  focusedAriaLiveRegion,
  NAV_ACTIVE_ARIA_CURRENT,
  SKIP_LINK_LABEL,
  SKIP_LINK_TARGET_ID,
} from '../../src/focus.js';
import { COPY_SUCCESS_MESSAGE } from '../../src/stitch-admin/copyable-code-types.js';
import {
  activateByKeyboard,
  disposeDomEnvironment,
  flushDomWork,
  getDomEnvironment,
  tabbableElements,
} from '../helpers/dom-env.js';
import {
  forEachAdapter,
  mountReact,
  type JourneySurface,
} from '../helpers/adapter-mount.js';
import {
  cleanupSvelteClientDir,
  svelteSnippetFactory,
} from '../helpers/svelte-client.js';

const SVELTE_ADMIN = 'src/svelte/stitch-admin';
const SVELTE_SHELL = 'src/svelte/stitch-shell';

/**
 * Svelte adapters type their copy slots as `Snippet`, as a Svelte consumer would
 * pass them. The journeys wrap the same copy in a raw snippet so all three
 * adapters receive the same words.
 */
const snippets = await svelteSnippetFactory();

test.after(async () => {
  disposeDomEnvironment();
  await cleanupSvelteClientDir();
});

test('journey G10: the skip link is the first tab stop and targets the main region', async () => {
  const nav = [
    { key: '/dashboard', label: 'Dashboard', path: '/dashboard' },
    { key: '/settings', label: 'Settings', path: '/settings' },
  ];
  const surface: JourneySurface = {
    react: (props) =>
      React.createElement(ReactShell, {
        ...props,
        children: React.createElement('h1', null, 'Dashboard'),
      } as never),
    vue: (props) => ({
      component: VueShell,
      props,
      slots: { default: () => 'Dashboard' },
    }),
    svelte: (props) => ({
      path: `${SVELTE_SHELL}/Shell.svelte`,
      props: { ...props, children: snippets.text('Dashboard') },
    }),
  };
  await forEachAdapter(surface, { nav, activeKey: '/dashboard' }, async ({ adapter, document }) => {
    const tabbables = tabbableElements(document);
    const skipLink = document.querySelector('a[data-skip-link="true"]');
    assert.notEqual(skipLink, null, `${adapter}: the shell renders a skip link`);
    assert.equal(
      tabbables[0],
      skipLink,
      `${adapter}: the skip link must be the first element Tab reaches`,
    );
    assert.equal(
      (skipLink?.textContent ?? '').trim(),
      SKIP_LINK_LABEL,
      `${adapter}: the skip link needs its visible label`,
    );
    assert.equal(
      skipLink?.getAttribute('href'),
      `#${SKIP_LINK_TARGET_ID}`,
      `${adapter}: the skip link must point at the main region id`,
    );
    const main = document.getElementById(SKIP_LINK_TARGET_ID);
    assert.notEqual(main, null, `${adapter}: the skip target must exist`);
    assert.equal(
      main?.getAttribute('tabindex'),
      '-1',
      `${adapter}: the skip target must be programmatically focusable without joining the tab order`,
    );
    // jsdom implements neither fragment focus nor Tab movement, so the
    // assertion is that the target accepts focus and focus reads back.
    (main as HTMLElement | null)?.focus();
    assert.equal(
      document.activeElement?.id,
      SKIP_LINK_TARGET_ID,
      `${adapter}: the main region must accept focus`,
    );

    const active = document.querySelector('a[aria-current]');
    assert.equal(
      active?.getAttribute('aria-current'),
      NAV_ACTIVE_ARIA_CURRENT,
      `${adapter}: the active nav item must carry aria-current`,
    );
    assert.equal(
      document.querySelectorAll('a[aria-current]').length,
      1,
      `${adapter}: exactly one nav item may be current`,
    );
  });
});

test('journey G1: Tab reaches the blocked forward action, activation is suppressed, and the reason is linked', async () => {
  const fired: string[] = [];
  const stepProps = {
    stepKey: 'journey-step',
    heading: 'Confirm the package',
    forward: { blocked: true, reason: 'journey-forward-invalid', label: 'Continue' },
    exit: { label: 'Exit without saving', href: '/exit' },
    onForward: () => fired.push('forward'),
    onExit: () => fired.push('exit'),
  };
  const surface: JourneySurface = {
    react: (props) => React.createElement(ReactActionStep, props as never),
    vue: (props) => ({ component: VueActionStep, props }),
    svelte: (props) => ({
      path: `${SVELTE_ADMIN}/ActionStep.svelte`,
      props: {
        stepKey: props['stepKey'],
        forward: {
          blocked: (props['forward'] as { blocked?: boolean }).blocked,
          reason: (props['forward'] as { reason?: string }).reason,
          label: snippets.text('Continue'),
        },
        exit: { href: '/exit', label: snippets.text('Exit without saving') },
        heading: snippets.text('Confirm the package'),
        onForward: props['onForward'],
        onExit: props['onExit'],
      },
    }),
  };
  await forEachAdapter(surface, stepProps, async ({ adapter, document, mount }) => {
    fired.length = 0;
    const forward = document.querySelector('.facetheory-action-step__forward');
    assert.notEqual(forward, null, `${adapter}: the forward action must render`);
    const exit = document.querySelector('.facetheory-action-step__exit-link');
    assert.notEqual(exit, null, `${adapter}: the exit affordance must render`);

    const tabbables = tabbableElements(document);
    const forwardIndex = tabbables.indexOf(forward as Element);
    const exitIndex = tabbables.indexOf(exit as Element);
    assert.ok(forwardIndex >= 0, `${adapter}: the blocked action stays tabbable`);
    assert.ok(
      forwardIndex < exitIndex,
      `${adapter}: forward then exit is the documented tab order`,
    );

    const describedBy = forward?.getAttribute('aria-describedby') ?? '';
    assert.ok(describedBy.length > 0, `${adapter}: the reason must be linked`);
    const reason = document.getElementById(describedBy.split(' ')[0] ?? '');
    assert.ok(
      (reason?.textContent ?? '').trim().length > 0,
      `${adapter}: the linked reason must carry text a screen reader can read`,
    );
    assert.equal(
      forward?.hasAttribute('disabled'),
      false,
      `${adapter}: a blocked action is explained, never natively disabled`,
    );

    activateByKeyboard(mount.window, forward as Element, 'Enter');
    activateByKeyboard(mount.window, forward as Element, ' ');
    await flushDomWork();
    assert.deepEqual(
      fired,
      [],
      `${adapter}: a blocked forward action must never fire its handler`,
    );
  });
});

test('journey G1 control: the same control fires exactly once when it is not blocked', async () => {
  // Failing-first control for the journey above: if activation never worked,
  // "a blocked action fires nothing" would pass vacuously.
  const env = getDomEnvironment();
  env.reset();
  const fired: string[] = [];
  const mount = await mountReact(
    React.createElement(ReactActionStep, {
      stepKey: 'journey-step-control',
      heading: 'Confirm the package',
      forward: { label: 'Continue' },
      exit: { label: 'Exit without saving', href: '/exit' },
      onForward: () => fired.push('forward'),
    }),
  );
  try {
    const forward = document.querySelector('.facetheory-action-step__forward');
    assert.notEqual(forward, null, 'the unblocked forward action must render');
    activateByKeyboard(mount.window, forward as Element, 'Enter');
    await flushDomWork();
    assert.deepEqual(
      fired,
      ['forward'],
      'an unblocked forward action fires exactly once on keyboard activation',
    );
  } finally {
    await mount.unmount();
  }
});

test('journey G6: the disclosure trigger asks the host to toggle and never expands itself', async () => {
  const disclosure = {
    changes: ['A new S3 assets bucket is created'],
    cost: { kind: 'unknown' as const },
    shared: { kind: 'known' as const, value: 'Nothing is shared.' },
    reversibility: { kind: 'known' as const, value: 'Reversible for 24 hours.' },
  };
  const toggles: string[] = [];
  const buildProps = (expanded: boolean): Record<string, unknown> => ({
    panelId: 'journey-disclosure',
    label: 'Before you continue',
    expanded,
    disclosure,
    safetyPolicy: 'no-secret-or-production-like-data',
    onToggle: () => toggles.push('toggle'),
  });
  const surface: JourneySurface = {
    react: (props) =>
      React.createElement(ReactPreActionDisclosurePanel, {
        ...props,
        action: React.createElement('button', { type: 'button' }, 'Continue'),
      } as never),
    vue: (props) => ({ component: VuePreActionDisclosurePanel, props }),
    svelte: (props) => ({
      path: `${SVELTE_ADMIN}/PreActionDisclosure.svelte`,
      props: {
        ...props,
        label: snippets.text('Before you continue'),
        action: snippets.raw('<button type="button">Continue</button>'),
      },
    }),
  };
  await forEachAdapter(surface, buildProps(false), async ({ adapter, document, mount, update }) => {
    toggles.length = 0;
    const toggle = document.querySelector(
      '.facetheory-stitch-pre-action-disclosure-toggle',
    );
    assert.notEqual(toggle, null, `${adapter}: the trigger must render`);
    assert.equal(
      toggle?.getAttribute('aria-expanded'),
      'false',
      `${adapter}: the trigger mirrors host expansion`,
    );

    activateByKeyboard(mount.window, toggle as Element, 'Enter');
    await flushDomWork();
    assert.deepEqual(
      toggles,
      ['toggle'],
      `${adapter}: Enter on the trigger must ask the host to toggle`,
    );
    assert.equal(
      document
        .querySelector('.facetheory-stitch-pre-action-disclosure-toggle')
        ?.getAttribute('aria-expanded'),
      'false',
      `${adapter}: the disclosure must never expand without the host`,
    );

    activateByKeyboard(mount.window, toggle as Element, ' ');
    await flushDomWork();
    assert.equal(
      toggles.length,
      2,
      `${adapter}: Space must also reach the host handler`,
    );
    assert.notEqual(
      document.querySelector('[data-disclosure-expanded="false"]'),
      null,
      `${adapter}: the panel stays marked collapsed until the host says otherwise`,
    );

    // The host now re-renders with expanded: true — and only then does the
    // region show, with the action still outside it.
    await update(buildProps(true));
    assert.equal(
      document
        .querySelector('.facetheory-stitch-pre-action-disclosure-toggle')
        ?.getAttribute('aria-expanded'),
      'true',
      `${adapter}: the host render is what expands the disclosure`,
    );
    const region = document.querySelector('[data-disclosure-region="true"]');
    assert.notEqual(region, null, `${adapter}: the region renders once expanded`);
    const action = document.querySelector('[data-action-outside-region="true"]');
    if (action !== null) {
      assert.equal(
        region?.contains(action),
        false,
        `${adapter}: the action must sit outside the disclosure region`,
      );
    }
  });
});

test('journey G5: keyboard activation copies once, announces politely and keeps focus', async () => {
  const env = getDomEnvironment();
  env.reset();
  const copied: string[] = [];
  const code = 'export const value = 1;';
  let resolveWrite: (() => void) | undefined;

  Object.defineProperty(env.window.navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: {
      writeText: (text: string): Promise<void> => {
        copied.push(text);
        return new Promise<void>((resolve) => {
          resolveWrite = resolve;
        });
      },
    },
  });

  const props: Record<string, unknown> = {
    code,
    copyLabel: 'Copy code',
    idSeed: 'journey-copy',
    onCopy: () => undefined,
    onCopyFailed: () => undefined,
  };
  const surface: JourneySurface = {
    react: (p) => React.createElement(ReactCopyableCode, p as never),
    vue: (p) => ({ component: VueCopyableCode, props: p }),
    svelte: (p) => ({ path: `${SVELTE_ADMIN}/CopyableCode.svelte`, props: p }),
  };
  await forEachAdapter(surface, props, async ({ adapter, document, mount }) => {
    const button = document.querySelector(
      '.facetheory-stitch-copyable-code-button',
    );
    assert.notEqual(button, null, `${adapter}: the copy button must render`);
    assert.ok(
      tabbableElements(document).includes(button as Element),
      `${adapter}: the copy button must be reachable by keyboard`,
    );
    (button as HTMLElement).focus();
    assert.equal(
      document.activeElement,
      button,
      `${adapter}: the copy button must be focusable`,
    );

    copied.length = 0;
    resolveWrite = undefined;
    activateByKeyboard(mount.window, button as Element, 'Enter');
    await flushDomWork();
    assert.deepEqual(
      copied,
      [code],
      `${adapter}: one activation copies the exact raw code once`,
    );
    const finishWrite = resolveWrite as (() => void) | undefined;
    finishWrite?.();
    await flushDomWork();

    const status = document.querySelector('[role="status"]');
    assert.notEqual(status, null, `${adapter}: a polite status region exists`);
    assert.equal(
      (status?.textContent ?? '').trim(),
      COPY_SUCCESS_MESSAGE,
      `${adapter}: the success announcement must say Copied`,
    );
    assert.equal(
      document.activeElement,
      button,
      `${adapter}: focus must stay on the activating button`,
    );
    assert.equal(
      focusedAriaLiveRegion(),
      null,
      `${adapter}: focus must never move onto an aria-live node`,
    );
  });
});

test('journey G7: consent review links are keyboard reachable and the granted cue is text', async () => {
  const props: Record<string, unknown> = {
    label: 'Read your profile',
    description: 'Profile fields only.',
    granted: true,
    duration: '12 hours',
    revocationPath: '/settings/connections',
    returnDestination: '/settings',
  };
  const surface: JourneySurface = {
    react: (p) =>
      React.createElement(
        'ul',
        null,
        React.createElement(ReactConsentItem, p as never),
      ),
    vue: (p) => ({
      component: VueConsentItem,
      props: p,
      slots: {},
    }),
    svelte: (p) => ({
      path: 'src/svelte/stitch-hosted-auth/ConsentItem.svelte',
      props: p,
    }),
  };
  await forEachAdapter(surface, props, async ({ adapter, document }) => {
    const cue = document.querySelector('[data-consent-cue="granted"]');
    assert.notEqual(cue, null, `${adapter}: the granted cue must render`);
    assert.ok(
      (cue?.textContent ?? '').trim().length > 0,
      `${adapter}: the granted cue must be text, not colour alone`,
    );
    const revocation = document.querySelector(
      '[data-consent-detail="revocation"] a',
    );
    assert.notEqual(revocation, null, `${adapter}: revocation must be a link`);
    assert.equal(
      revocation?.getAttribute('href'),
      '/settings/connections',
      `${adapter}: the revocation link keeps its safe href`,
    );
    assert.ok(
      tabbableElements(document).includes(revocation as Element),
      `${adapter}: the revocation link must be reachable by keyboard`,
    );
    const returned = document.querySelector(
      '[data-consent-detail="returnDestination"] a',
    );
    if (returned !== null) {
      assert.ok(
        tabbableElements(document).includes(returned),
        `${adapter}: the return link must be reachable by keyboard`,
      );
    }
  });
});

test('journey G8: a recovery status update never steals focus', async () => {
  const status = {
    state: 'in-flight' as const,
    label: 'Work in progress',
    description: 'The package is still being applied.',
    leavingBehavior: 'keeps-working' as const,
  };
  const nextStatus = {
    state: 'unknown' as const,
    label: 'Outcome not observed',
    description: 'Reconcile before retrying.',
    leavingBehavior: 'keeps-working' as const,
  };
  const surface: JourneySurface = {
    react: (props) =>
      React.createElement(ReactWizardRecoveryStatusPanel, props as never),
    vue: (props) => ({ component: VueWizardRecoveryStatusPanel, props }),
    svelte: (props) => ({
      path: `${SVELTE_ADMIN}/WizardRecoveryStatusPanel.svelte`,
      props,
    }),
  };
  await forEachAdapter(surface, { status }, async ({ adapter, document, update }) => {
    // The user's focus sits on whatever they were using when the recovery
    // status updates underneath them.
    const invoker = document.createElement('button');
    invoker.id = 'journey-invoker';
    invoker.textContent = 'Trigger';
    document.body.append(invoker);
    invoker.focus();
    assert.equal(
      document.activeElement?.id,
      'journey-invoker',
      `${adapter}: the invoker holds focus before the update`,
    );
    await update({ status: nextStatus });
    assert.equal(
      document.activeElement?.id,
      'journey-invoker',
      `${adapter}: a status change must not move focus`,
    );
    assert.equal(
      focusedAriaLiveRegion(),
      null,
      `${adapter}: focus must never land on the announcing region`,
    );
    assert.notEqual(
      document.querySelector('[data-recovery-state]'),
      null,
      `${adapter}: the new state must render`,
    );
  });
});

test('journey G9: the comparison table keeps real table semantics and adds no fake tab stops', async () => {
  const table = {
    tableId: 'journey-comparison',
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
  const surface: JourneySurface = {
    react: (props) => React.createElement(ReactComparisonTable, props as never),
    vue: (props) => ({ component: VueComparisonTable, props }),
    svelte: (props) => ({
      path: `${SVELTE_ADMIN}/ComparisonTable.svelte`,
      props,
    }),
  };
  await forEachAdapter(surface, { table }, async ({ adapter, document }) => {
    const element = document.querySelector('table');
    assert.notEqual(element, null, `${adapter}: the comparison is a table`);
    assert.ok(
      (element?.querySelectorAll('th[scope="col"]').length ?? 0) >= 2,
      `${adapter}: a screen reader needs column headers to move by column`,
    );
    assert.ok(
      (element?.querySelectorAll('th[scope="row"]').length ?? 0) >= 1,
      `${adapter}: a screen reader needs row headers to move by row`,
    );
    assert.notEqual(
      element?.querySelector('caption'),
      null,
      `${adapter}: the table must be named by a caption`,
    );
    assert.equal(
      document.querySelectorAll('[role="grid"], [role="treegrid"]').length,
      0,
      `${adapter}: a plain data table must not claim an interactive grid role`,
    );
    const tableTabStops = Array.from(
      document.querySelectorAll('table [tabindex]'),
    ).filter((node) => (node.getAttribute('tabindex') ?? '0') !== '-1');
    assert.deepEqual(
      tableTabStops,
      [],
      `${adapter}: cells must not become fake tab stops`,
    );
  });
});

test('journey G3: the unverified guard state offers a keyboard reachable help link with a safe href', async () => {
  const guard = {
    state: 'unauthorized' as const,
    reason: 'We could not verify your session.',
    helpRoute: { label: 'Request access', href: '/help/access' },
  };
  const surface: JourneySurface = {
    react: (props) => React.createElement(ReactGuardedOperatorShell, props as never),
    vue: (props) => ({ component: VueGuardedOperatorShell, props }),
    svelte: (props) => ({
      path: `${SVELTE_ADMIN}/GuardedOperatorShell.svelte`,
      props,
    }),
  };
  await forEachAdapter(surface, { guard }, async ({ adapter, document }) => {
    const links = Array.from(document.querySelectorAll('a[href]'));
    const help = links.find(
      (link) => (link.textContent ?? '').trim() === 'Request access',
    );
    assert.notEqual(help, undefined, `${adapter}: the help route must render`);
    assert.equal(
      help?.getAttribute('href'),
      '/help/access',
      `${adapter}: the help link keeps a safe relative href`,
    );
    assert.ok(
      tabbableElements(document).includes(help as Element),
      `${adapter}: the help link must be reachable by keyboard`,
    );
  });

  const hostile = {
    state: 'unauthorized' as const,
    helpRoute: { label: 'Request access', href: 'javascript:alert(1)' },
  };
  await forEachAdapter(surface, { guard: hostile }, async ({ adapter, document }) => {
    assert.equal(
      document.querySelectorAll('a[href^="javascript:"]').length,
      0,
      `${adapter}: an unsafe help href must never become a link`,
    );
  });
});

test('journey G2: the unknown async state offers no keyboard reachable retry', async () => {
  const surface: JourneySurface = {
    react: (props) => React.createElement(ReactAsyncStateBoundary, props as never),
    vue: (props) => ({ component: VueAsyncStateBoundary, props }),
    svelte: (props) => ({
      path: 'src/svelte/responsive-primitives/AsyncStateBoundary.svelte',
      props,
    }),
  };
  await forEachAdapter(surface, { state: 'unknown' }, async ({ adapter, document }) => {
    assert.notEqual(
      document.querySelector('[data-state="unknown"]'),
      null,
      `${adapter}: the unknown state must be marked in the DOM`,
    );
    assert.deepEqual(
      tabbableElements(document),
      [],
      `${adapter}: nothing in the unknown branch may be keyboard reachable — a retry would imply the outcome is known`,
    );
    assert.equal(
      document.querySelectorAll('button, a[href], [role="button"]').length,
      0,
      `${adapter}: the unknown branch renders no retry affordance`,
    );
  });
});

test('journey G2 control: the error branch keeps a keyboard reachable retry', async () => {
  // Failing-first control: if the boundary rendered nothing in any state, "no
  // retry in unknown" would be vacuous.
  const env = getDomEnvironment();
  env.reset();
  const mount = await mountReact(
    React.createElement(ReactAsyncStateBoundary, {
      state: 'error',
      error: React.createElement('button', { type: 'button' }, 'Retry'),
    } as never),
  );
  try {
    const retry = document.querySelector('button');
    assert.notEqual(retry, null, 'the error branch keeps its retry affordance');
    assert.ok(
      tabbableElements(document).includes(retry as Element),
      'the error retry must be keyboard reachable',
    );
  } finally {
    await mount.unmount();
  }
});

test('journey harness: a cancelled key event does not activate the control', () => {
  const env = getDomEnvironment();
  env.reset();
  const button = env.document.createElement('button');
  let clicks = 0;
  button.addEventListener('keydown', (event) => {
    event.preventDefault();
  });
  button.addEventListener('click', () => {
    clicks += 1;
  });
  env.document.body.append(button);
  activateByKeyboard(env.window, button, 'Enter');
  assert.equal(
    clicks,
    0,
    'the harness must honour preventDefault, or suppression assertions would be meaningless',
  );
  button.remove();
});
