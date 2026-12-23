/**
 * G5 clipboard regression: reject -> fallback -> retry -> Copied.
 *
 * Closes SAN-703-03. Round 0 verified the rejected-write path only with a
 * one-off probe, so nothing in the tree stopped the primitive from regressing
 * to "announce success on a rejected write" or from stealing focus onto the
 * live region. This file commits that behaviour for all three adapters.
 *
 * What is asserted, per adapter, against the real clipboard promise:
 *
 *  1. A rejected `writeText` puts the primitive in `data-copy-state="failed"`,
 *     shows the selectable fallback with the exact raw code (never truncated),
 *     announces the failure once in the single polite status region, calls
 *     `onCopyFailed` exactly once, does not call `onCopy`, and leaves focus on
 *     the activating button — never on an `aria-live` node.
 *  2. A second activation whose write resolves moves to
 *     `data-copy-state="copied"`, removes the fallback, announces "Copied"
 *     once, calls `onCopy` exactly once with the exact raw code (and does not
 *     call `onCopyFailed` again), and still does not move focus.
 *  3. A navigator without a clipboard API takes the same fallback route rather
 *     than throwing or claiming success.
 *
 * Proof boundary: jsdom dispatches the events and stores the DOM state; it has
 * no clipboard of its own (the write is stubbed with a real promise) and no
 * layout engine, so nothing here claims painted truncation or selection
 * behaviour — only the DOM contract that produces it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// Must be first: installs the jsdom document before Vue's runtime-dom
// evaluates and captures it.
import '../helpers/install-dom-globals.js';

import * as React from 'react';

import { CopyableCode as ReactCopyableCode } from '../../src/react/stitch-admin/index.js';
import { CopyableCode as VueCopyableCode } from '../../src/vue/stitch-admin/copyable-code.js';
import { focusedAriaLiveRegion } from '../../src/focus.js';
import {
  COPY_FAILED_MESSAGE,
  COPY_SUCCESS_MESSAGE,
} from '../../src/stitch-admin/copyable-code-types.js';
import {
  activateByKeyboard,
  disposeDomEnvironment,
  flushDomWork,
  getDomEnvironment,
} from '../helpers/dom-env.js';
import {
  forEachAdapter,
  type JourneySurface,
} from '../helpers/adapter-mount.js';
import { cleanupSvelteClientDir } from '../helpers/svelte-client.js';

const SVELTE_ADMIN = 'src/svelte/stitch-admin';

const CODE = 'export const value = 1; // copied verbatim';

test.after(async () => {
  disposeDomEnvironment();
  await cleanupSvelteClientDir();
});

interface PendingWrite {
  resolve: () => void;
  reject: (error: Error) => void;
}

/** Replaces `navigator.clipboard` for one test with a scripted promise queue. */
function stubClipboard(queue: PendingWrite[]): string[] {
  const env = getDomEnvironment();
  const written: string[] = [];
  Object.defineProperty(env.window.navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: {
      writeText: (text: string): Promise<void> => {
        written.push(text);
        return new Promise<void>((resolve, reject) => {
          queue.push({ resolve, reject });
        });
      },
    },
  });
  return written;
}

/** Removes the clipboard API entirely, as in an insecure context. */
function removeClipboard(): void {
  const env = getDomEnvironment();
  Object.defineProperty(env.window.navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

function copySurface(handlers: {
  onCopy: (code: string) => void;
  onCopyFailed: (code: string) => void;
}): JourneySurface {
  const props = (): Record<string, unknown> => ({
    code: CODE,
    copyLabel: 'Copy code',
    idSeed: 'clipboard-regression',
    onCopy: handlers.onCopy,
    onCopyFailed: handlers.onCopyFailed,
  });
  return {
    react: () => React.createElement(ReactCopyableCode, props() as never),
    vue: () => ({ component: VueCopyableCode, props: props() }),
    svelte: () => ({
      path: `${SVELTE_ADMIN}/CopyableCode.svelte`,
      props: props(),
    }),
  };
}

test('G5 clipboard: a rejected write shows the fallback, then a resolved retry copies once', async () => {
  const queue: PendingWrite[] = [];
  const written = stubClipboard(queue);
  const copied: string[] = [];
  const failed: string[] = [];
  const surface = copySurface({
    onCopy: (code) => copied.push(code),
    onCopyFailed: (code) => failed.push(code),
  });

  await forEachAdapter(surface, {}, async ({ adapter, document, window }) => {
    copied.length = 0;
    failed.length = 0;
    written.length = 0;
    queue.length = 0;

    const button = document.querySelector(
      '.facetheory-stitch-copyable-code-button',
    );
    assert.notEqual(button, null, `${adapter}: the copy button must render`);
    (button as HTMLElement).focus();
    assert.equal(
      document.activeElement,
      button,
      `${adapter}: the button must hold focus before the attempt`,
    );

    // ---- attempt 1: the clipboard refuses ----
    activateByKeyboard(window, button as Element, 'Enter');
    await flushDomWork();
    assert.equal(
      written.length,
      1,
      `${adapter}: activation must attempt exactly one clipboard write`,
    );
    assert.equal(
      written[0],
      CODE,
      `${adapter}: the write must carry the exact raw code`,
    );
    assert.notEqual(
      queue[0],
      undefined,
      `${adapter}: the write must be awaited, not assumed`,
    );
    assert.equal(
      document
        .querySelector('.facetheory-stitch-copyable-code')
        ?.getAttribute('data-copy-state'),
      'idle',
      `${adapter}: nothing may claim an outcome before the write settles`,
    );
    assert.equal(
      document.querySelector('[data-copy-fallback="true"]'),
      null,
      `${adapter}: the fallback must not appear before the write rejects`,
    );

    queue[0]?.reject(new Error('clipboard permission denied'));
    await flushDomWork();

    assert.equal(
      document
        .querySelector('.facetheory-stitch-copyable-code')
        ?.getAttribute('data-copy-state'),
      'failed',
      `${adapter}: a rejected write must mark the failed state`,
    );
    assert.deepEqual(
      failed,
      [CODE],
      `${adapter}: onCopyFailed must fire exactly once with the raw code`,
    );
    assert.deepEqual(
      copied,
      [],
      `${adapter}: onCopy must never fire for a rejected write`,
    );

    const fallback = document.querySelector('[data-copy-fallback="true"]');
    assert.notEqual(
      fallback,
      null,
      `${adapter}: a selectable fallback must appear when the clipboard refuses`,
    );
    const fallbackCode = fallback?.querySelector(
      '.facetheory-stitch-copyable-code-fallback-value',
    );
    assert.equal(
      fallbackCode?.textContent,
      CODE,
      `${adapter}: the fallback must carry the whole raw code, never a truncated hint`,
    );
    assert.match(
      fallbackCode?.getAttribute('style') ?? '',
      /user-select:\s*all/,
      `${adapter}: the fallback text must be selectable as one unit`,
    );

    const statusRegions = document.querySelectorAll('[role="status"]');
    assert.equal(
      statusRegions.length,
      1,
      `${adapter}: there must be exactly one polite status region, so an announcement cannot be duplicated or missed`,
    );
    const status = statusRegions[0];
    assert.equal(
      status?.getAttribute('aria-live'),
      'polite',
      `${adapter}: the single status region must be polite`,
    );
    assert.equal(
      (status?.textContent ?? '').trim(),
      COPY_FAILED_MESSAGE,
      `${adapter}: the failure must be announced once, in words that name the manual path`,
    );
    assert.equal(
      document.activeElement,
      button,
      `${adapter}: the failure announcement must not move focus off the button`,
    );
    assert.equal(
      focusedAriaLiveRegion(),
      null,
      `${adapter}: focus must never land on an aria-live node`,
    );

    // ---- attempt 2: the same control, and now the clipboard accepts ----
    activateByKeyboard(window, button as Element, 'Enter');
    await flushDomWork();
    assert.equal(
      written.length,
      2,
      `${adapter}: the retry must attempt a second write`,
    );
    queue[1]?.resolve();
    await flushDomWork();

    assert.equal(
      document
        .querySelector('.facetheory-stitch-copyable-code')
        ?.getAttribute('data-copy-state'),
      'copied',
      `${adapter}: a resolved write must move the primitive to the copied state`,
    );
    assert.equal(
      document.querySelector('[data-copy-fallback="true"]'),
      null,
      `${adapter}: the fallback must be removed once the copy succeeds`,
    );
    assert.deepEqual(
      copied,
      [CODE],
      `${adapter}: onCopy must fire exactly once, with the exact raw code`,
    );
    assert.deepEqual(
      failed,
      [CODE],
      `${adapter}: the retry must not re-fire onCopyFailed`,
    );
    assert.equal(
      (document.querySelector('[role="status"]')?.textContent ?? '').trim(),
      COPY_SUCCESS_MESSAGE,
      `${adapter}: the success announcement must say Copied, once`,
    );
    assert.equal(
      document.querySelectorAll('[role="status"]').length,
      1,
      `${adapter}: the retry must not add a second status region`,
    );
    assert.equal(
      (button?.textContent ?? '').trim(),
      COPY_SUCCESS_MESSAGE,
      `${adapter}: the button label is what shows the copy landed`,
    );
    assert.equal(
      document.activeElement,
      button,
      `${adapter}: focus stays on the button through the retry`,
    );
    assert.equal(
      focusedAriaLiveRegion(),
      null,
      `${adapter}: the success announcement must not take focus either`,
    );
  });
});

test('G5 clipboard: a missing clipboard API takes the fallback route, never a false success', async () => {
  removeClipboard();
  const copied: string[] = [];
  const failed: string[] = [];
  const surface = copySurface({
    onCopy: (code) => copied.push(code),
    onCopyFailed: (code) => failed.push(code),
  });

  await forEachAdapter(surface, {}, async ({ adapter, document, window }) => {
    copied.length = 0;
    failed.length = 0;
    const button = document.querySelector(
      '.facetheory-stitch-copyable-code-button',
    );
    assert.notEqual(button, null, `${adapter}: the copy button must render`);
    (button as HTMLElement).focus();

    activateByKeyboard(window, button as Element, ' ');
    await flushDomWork();

    assert.equal(
      document
        .querySelector('.facetheory-stitch-copyable-code')
        ?.getAttribute('data-copy-state'),
      'failed',
      `${adapter}: no clipboard API means the failed state, not success`,
    );
    assert.deepEqual(
      copied,
      [],
      `${adapter}: nothing may report a copy that never happened`,
    );
    assert.deepEqual(
      failed,
      [CODE],
      `${adapter}: the host is told the automatic copy did not happen`,
    );
    assert.notEqual(
      document.querySelector('[data-copy-fallback="true"]'),
      null,
      `${adapter}: the manual path must still be offered`,
    );
    assert.equal(
      (document.querySelector('[role="status"]')?.textContent ?? '').trim(),
      COPY_FAILED_MESSAGE,
      `${adapter}: the failure is announced in the single status region`,
    );
  });
});
