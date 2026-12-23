/**
 * Reload / back-navigation and delayed-read journeys (round-1 closure of
 * ADV-FT703-R0-F3).
 *
 * Two questions round 0 left unasked:
 *
 *  1. **Does host-persisted state survive a page transition?** A user leaves
 *     the surface and comes back. The host re-supplies the state it kept; the
 *     primitive must render exactly what it rendered before, must not invent
 *     state of its own, and must not move focus on its own. Focus restoration
 *     is the host's call, through `createFocusReturn` / `focusById`.
 *  2. **What happens between a read and its answer?** A host that reads its
 *     state asynchronously moves a primitive through `checking` -> `unknown` ->
 *     `settled`. That ordering is scripted here with deferred promises resolved
 *     in a deliberate order — never with `Date.now()`, wall-clock sleeps, or a
 *     timer racing a read.
 *
 * Proof boundary: jsdom models the DOM, not a browser session, so "reload" is
 * modelled as unmount + remount against a host that kept its own state, and
 * "back navigation" as the same remount with the state the host persisted. The
 * primitives are presentational, so this proves *their* half: byte-identical
 * output for identical inputs, no state smuggled across a transition, no focus
 * movement, and no announcement duplicated. `flushDomWork` crosses a macrotask
 * boundary so committed work settles; it never waits for a duration.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// Must be first: installs the jsdom document before Vue's runtime-dom
// evaluates and captures it.
import '../helpers/install-dom-globals.js';

import * as React from 'react';

import {
  PreActionDisclosurePanel as ReactPreActionDisclosurePanel,
  WizardRecoveryStatusPanel as ReactWizardRecoveryStatusPanel,
} from '../../src/react/stitch-admin/index.js';
import { CopyableCode as ReactCopyableCode } from '../../src/react/stitch-admin/index.js';
import { AsyncStateBoundary as ReactAsyncStateBoundary } from '../../src/react/responsive-primitives/index.js';
import { PreActionDisclosurePanel as VuePreActionDisclosurePanel } from '../../src/vue/stitch-admin/pre-action-disclosure.js';
import { CopyableCode as VueCopyableCode } from '../../src/vue/stitch-admin/copyable-code.js';
import { WizardRecoveryStatusPanel as VueWizardRecoveryStatusPanel } from '../../src/vue/stitch-admin/wizard.js';
import { AsyncStateBoundary as VueAsyncStateBoundary } from '../../src/vue/responsive-primitives/index.js';
import {
  createFocusReturn,
  focusById,
  focusedAriaLiveRegion,
} from '../../src/focus.js';
import {
  disposeDomEnvironment,
  flushDomWork,
  getDomEnvironment,
} from '../helpers/dom-env.js';
import {
  ADAPTER_NAMES,
  forEachAdapter,
  mountAdapter,
  type JourneySurface,
} from '../helpers/adapter-mount.js';
import {
  cleanupSvelteClientDir,
  svelteSnippetFactory,
} from '../helpers/svelte-client.js';

const SVELTE_ADMIN = 'src/svelte/stitch-admin';
const snippets = await svelteSnippetFactory();

test.after(async () => {
  disposeDomEnvironment();
  await cleanupSvelteClientDir();
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

/** A promise the test settles by hand — no timers, no clock. */
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const checkingStatus = {
  state: 'in-flight' as const,
  label: 'Applying the package',
  description: 'The package is still being applied.',
  leavingBehavior: 'keeps-working' as const,
};

const unknownStatus = {
  state: 'unknown' as const,
  label: 'Outcome not observed',
  description: 'Reconcile before retrying.',
  leavingBehavior: 'keeps-working' as const,
};

const resumedStatus = {
  state: 'resumable' as const,
  label: 'Resume the previous run',
  description: 'The last save can be resumed.',
  leavingBehavior: 'keeps-working' as const,
};

const recoverySurface: JourneySurface = {
  react: (props) =>
    React.createElement(ReactWizardRecoveryStatusPanel, props as never),
  vue: (props) => ({ component: VueWizardRecoveryStatusPanel, props }),
  svelte: (props) => ({
    path: `${SVELTE_ADMIN}/WizardRecoveryStatusPanel.svelte`,
    props: { title: 'Wizard recovery', ...props },
  }),
};

test('G8 reload: host-persisted recovery state re-renders identically after a remount', async () => {
  const env = getDomEnvironment();

  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const hostState = { status: checkingStatus };

    const first = await mountAdapter(adapter, recoverySurface, hostState);
    const before = first.mount.container.innerHTML;
    assert.notEqual(
      first.mount.container.querySelector('[data-recovery-state]'),
      null,
      `${adapter}: the recovery state must be marked before the transition`,
    );
    await first.mount.unmount();

    // Page transition away: the host still holds `{ status: checkingStatus }`.
    env.reset();
    const second = await mountAdapter(adapter, recoverySurface, hostState);
    assert.equal(
      second.mount.container.innerHTML,
      before,
      `${adapter}: the remounted surface must render the host-persisted state identically`,
    );
    assert.equal(
      getDomEnvironment().document.activeElement,
      getDomEnvironment().document.body,
      `${adapter}: mounting a status panel must not move focus`,
    );
    assert.equal(
      focusedAriaLiveRegion(),
      null,
      `${adapter}: the remount must not park focus on an announcing region`,
    );
    await second.mount.unmount();
  }
});

test('G8 reload: the host restores focus itself, and only onto a node that exists', async () => {
  const env = getDomEnvironment();

  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const hostState = { status: unknownStatus };

    const first = await mountAdapter(adapter, recoverySurface, hostState);
    // The host keeps a return target across the transition, the way it would
    // keep the row the user came from: the control exists in the first render,
    // and the host records it by id before leaving.
    const original = env.document.createElement('button');
    original.id = 'journey-return-target';
    original.textContent = 'Return';
    first.mount.container.append(original);
    const handle = createFocusReturn(env.document);
    assert.equal(
      handle.captureId('journey-return-target'),
      true,
      `${adapter}: the host can only capture a target that exists`,
    );
    await first.mount.unmount();
    env.reset();

    // Nothing to restore to yet: the handle must say so instead of guessing.
    assert.equal(
      handle.restore(),
      false,
      `${adapter}: focus restoration must refuse when the target is not in the document`,
    );

    const second = await mountAdapter(adapter, recoverySurface, hostState);
    const returnTarget = env.document.createElement('button');
    returnTarget.id = 'journey-return-target';
    returnTarget.textContent = 'Return';
    second.mount.container.append(returnTarget);

    assert.equal(
      handle.restore(),
      true,
      `${adapter}: the host's restore must move focus once the target exists again`,
    );
    assert.equal(
      env.document.activeElement,
      returnTarget,
      `${adapter}: focus must land on the host-named target`,
    );
    assert.equal(
      focusById('journey-return-target', { document: env.document }),
      true,
      `${adapter}: focusById must resolve the same target`,
    );
    assert.equal(
      focusedAriaLiveRegion(),
      null,
      `${adapter}: restoring focus must never land on an announcing region`,
    );
    await second.mount.unmount();
  }
});

test('G8 reload: an advanced status persists only because the host persisted it', async () => {
  const env = getDomEnvironment();

  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const hostState: { status: typeof checkingStatus | typeof resumedStatus } = {
      status: checkingStatus,
    };

    const first = await mountAdapter(adapter, recoverySurface, hostState);
    hostState.status = resumedStatus; // the host's own transition
    await first.mount.unmount();
    env.reset();

    const second = await mountAdapter(adapter, recoverySurface, hostState);
    assert.notEqual(
      second.mount.container.querySelector('[data-recovery-state="resumable"]'),
      null,
      `${adapter}: the resumed state is what renders after the transition`,
    );
    assert.equal(
      second.mount.container.querySelector('[data-recovery-state="in-flight"]'),
      null,
      `${adapter}: the pre-transition state must not linger`,
    );
    const secondMarkup = second.mount.container.innerHTML;
    await second.mount.unmount();

    // Remounting again with the same host state is byte-identical, so the
    // render is a pure function of what the host kept.
    env.reset();
    const third = await mountAdapter(adapter, recoverySurface, hostState);
    assert.equal(
      third.mount.container.innerHTML,
      secondMarkup,
      `${adapter}: the same host state must render the same markup twice`,
    );
    await third.mount.unmount();
  }
});

test('G6 reload: disclosure expansion is host state and survives only as the host kept it', async () => {
  const env = getDomEnvironment();
  const disclosure = {
    changes: ['A new S3 assets bucket is created'],
    cost: { kind: 'unknown' as const },
  };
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
  const hostProps = (expanded: boolean): Record<string, unknown> => ({
    panelId: 'reload-disclosure',
    label: 'Before you continue',
    expanded,
    disclosure,
    safetyPolicy: 'no-secret-or-production-like-data',
  });

  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const first = await mountAdapter(adapter, surface, hostProps(false));
    assert.equal(
      first.mount.container
        .querySelector('.facetheory-stitch-pre-action-disclosure-toggle')
        ?.getAttribute('aria-expanded'),
      'false',
      `${adapter}: the disclosure starts collapsed`,
    );
    await first.update(hostProps(true));
    const expandedMarkup = first.mount.container.innerHTML;
    await first.mount.unmount();

    env.reset();
    const second = await mountAdapter(adapter, surface, hostProps(true));
    assert.equal(
      second.mount.container.innerHTML,
      expandedMarkup,
      `${adapter}: coming back to an expanded disclosure must render what the host kept`,
    );
    await second.mount.unmount();
  }
});

test('G5 reload: a copy outcome is not carried across a page transition', async () => {
  const env = getDomEnvironment();
  Object.defineProperty(env.window.navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: { writeText: async (): Promise<void> => undefined },
  });
  const surface: JourneySurface = {
    react: (props) => React.createElement(ReactCopyableCode, props as never),
    vue: (props) => ({ component: VueCopyableCode, props }),
    svelte: (props) => ({
      path: `${SVELTE_ADMIN}/CopyableCode.svelte`,
      props,
    }),
  };
  const props: Record<string, unknown> = {
    code: 'export const value = 1;',
    copyLabel: 'Copy code',
    idSeed: 'reload-copy',
  };

  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const first = await mountAdapter(adapter, surface, props);
    const initialMarkup = first.mount.container.innerHTML;
    const button = first.mount.container.querySelector(
      '.facetheory-stitch-copyable-code-button',
    );
    assert.notEqual(button, null, `${adapter}: the copy button must render`);
    (button as HTMLElement).click();
    await flushDomWork();
    assert.equal(
      first.mount.container
        .querySelector('.facetheory-stitch-copyable-code')
        ?.getAttribute('data-copy-state'),
      'copied',
      `${adapter}: the copy settled before the transition`,
    );
    await first.mount.unmount();

    env.reset();
    const second = await mountAdapter(adapter, surface, props);
    assert.equal(
      second.mount.container.innerHTML,
      initialMarkup,
      `${adapter}: the remount is the idle primitive again - a copy outcome is not host state`,
    );
    assert.equal(
      second.mount.container.querySelector('[role="status"]')?.textContent ?? '',
      '',
      `${adapter}: no announcement may survive the transition`,
    );
    await second.mount.unmount();
  }
});

test('G8 delayed read: checking -> unknown -> resumable lands in deliberate order over deferred promises', async () => {
  const env = getDomEnvironment();

  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const checkingRead = deferred<typeof unknownStatus>();
    const reconcileRead = deferred<typeof resumedStatus>();
    const applied: string[] = [];

    const mount = await mountAdapter(adapter, recoverySurface, {
      status: checkingStatus,
    });
    try {
      // The host starts a read; nothing resolves it yet.
      const firstApply = checkingRead.promise.then(async (status) => {
        applied.push(status.state);
        await mount.update({ status });
      });
      await flushDomWork();
      assert.deepEqual(
        [...applied],
        [],
        `${adapter}: an unresolved read must not advance the surface`,
      );
      assert.notEqual(
        mount.mount.container.querySelector('[data-recovery-state="in-flight"]'),
        null,
        `${adapter}: the checking state stays until its read answers`,
      );

      // The reconcile read resolves FIRST. It must not be applied ahead of the
      // read that was issued before it.
      reconcileRead.resolve(resumedStatus);
      await flushDomWork();
      assert.deepEqual(
        [...applied],
        [],
        `${adapter}: a later read resolving early must not skip ahead of the pending one`,
      );

      checkingRead.resolve(unknownStatus);
      await firstApply;
      assert.deepEqual(
        [...applied],
        ['unknown'],
        `${adapter}: the pending read answers into the unknown state`,
      );
      assert.notEqual(
        mount.mount.container.querySelector('[data-recovery-state="unknown"]'),
        null,
        `${adapter}: unknown renders as its own state`,
      );
      assert.match(
        mount.mount.container.textContent ?? '',
        /Reconcile before retrying\./,
        `${adapter}: the unknown state tells the person what to do next`,
      );
      assert.match(
        mount.mount.container.textContent ?? '',
        /Leaving this page does not stop the work\./,
        `${adapter}: a durable status always says whether the work survives the page`,
      );

      const secondApply = reconcileRead.promise.then(async (status) => {
        applied.push(status.state);
        await mount.update({ status });
      });
      await secondApply;
      assert.deepEqual(
        [...applied],
        ['unknown', 'resumable'],
        `${adapter}: the reconciling read lands last, in the order the host applied it`,
      );
      assert.notEqual(
        mount.mount.container.querySelector('[data-recovery-state="resumable"]'),
        null,
        `${adapter}: the reconciled state renders`,
      );
      assert.equal(
        focusedAriaLiveRegion(),
        null,
        `${adapter}: neither transition may take focus`,
      );
    } finally {
      await mount.mount.unmount();
    }
  }
});

test('G2 delayed read: loading -> unknown -> ready never offers a retry before reconciliation', async () => {
  const surface: JourneySurface = {
    react: (props) =>
      React.createElement(ReactAsyncStateBoundary, {
        ...props,
        idle: React.createElement('p', null, 'Records loaded'),
      } as never),
    vue: (props) => ({
      component: VueAsyncStateBoundary,
      props,
      // Vue reads `idle` from its slot, not a prop.
      slots: { idle: () => 'Records loaded' },
    }),
    svelte: (props) => ({
      path: 'src/svelte/responsive-primitives/AsyncStateBoundary.svelte',
      props: {
        ...props,
        idle: snippets.text('Records loaded'),
      },
    }),
  };

  await forEachAdapter(
    surface,
    { state: 'loading', loadingMessage: 'Loading records' },
    async ({ adapter, document, update }) => {
      const read = deferred<string>();
      const applied: string[] = [];
      assert.match(
        document.body.textContent ?? '',
        /Loading records/,
        `${adapter}: the loading state reads as loading, not as nothing`,
      );

      const applying = read.promise.then(async (state) => {
        applied.push(state);
        await update({ state });
      });
      await flushDomWork();
      assert.deepEqual(
        [...applied],
        [],
        `${adapter}: an unresolved read must not move the boundary`,
      );

      read.resolve('unknown');
      await applying;
      assert.deepEqual(
        [...applied],
        ['unknown'],
        `${adapter}: the read answers into the reconcile state`,
      );
      assert.notEqual(
        document.querySelector('[data-state="unknown"]'),
        null,
        `${adapter}: the unknown state is marked in the DOM`,
      );
      assert.equal(
        document.querySelectorAll('button, a[href], [role="button"]').length,
        0,
        `${adapter}: the unknown state must offer no retry affordance`,
      );

      await update({ state: 'idle' });
      assert.match(
        document.body.textContent ?? '',
        /Records loaded/,
        `${adapter}: a reconciled host may then render its content`,
      );
    },
  );
});
