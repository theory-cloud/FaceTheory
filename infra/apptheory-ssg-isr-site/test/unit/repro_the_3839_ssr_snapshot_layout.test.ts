// repro_THE-3839 — the SSR snapshot tests reproduce in every supported install
// layout, and the artifact check they carry survives the normalization.
//
// The residual: two things in this suite were properties of the checkout rather
// than of the template.
//
// - `ts/dist` is a build output (`.gitignore`), and every stack test bundles it.
//   The build ran inside the last test only, so an independent reconstruction that
//   had not built `dist` yet reported 11 passing and 16 failing tests, and the
//   *same* reconstruction then reported 27/27 on a second run — because the first
//   run's last test had built `dist` as a side effect of failing. Same tree, same
//   command, two answers.
// - `SsrFunction` is a `NodejsFunction`, so its `Code.S3Key` is the content hash of
//   the esbuild bundle of `handler.ts` plus that locally built `ts/dist`. A
//   `node_modules` self-link — or any other resolution difference in the install
//   layout — measurably changes the bundle, and with it the key, while the
//   synthesized template is identical. A committed snapshot that pins the key
//   therefore pins the machine, and the two snapshot tests failed on a template
//   that had not changed.
//
// What the disposition keeps, because "reproducible" must not mean "verified
// less":
//
// - The snapshot comparison is still byte-exact for every value except that one
//   key; the positive control below fails the suite if the masked key is missing,
//   is not a sha256-named zip, or if more than one key is masked.
// - The suite builds the artifact before any synthesis, so the layout precondition
//   is enforced rather than assumed, and a missing build is an actionable message
//   instead of sixteen `FailedToBundleAsset` failures.
// - The CDK-owned provider bundles and the deployment zips stay pinned: they hash
//   committed files or a pinned `aws-cdk-lib`, so they are reproducible and are not
//   masked.
//
// Layout evidence (an independent reconstruction: `git archive` of the base commit,
// `npm ci` in `ts/` and in this package, no `ts/dist`):
//
//   first run, base tree   -> 9 pass / 20 fail, every failure FailedToBundleAsset
//   second run, base tree  -> 29 pass / 0 fail (dist built by the run before)
//   first run, fixed tree  -> 33 pass / 0 fail, repro tests included
//
// The two snapshot tests fail on the base tree for the second reason as well: the
// committed snapshots there pin a bundle hash, which is what this test reads.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';

import { FaceTheoryAppTheorySsgIsrSiteStack } from '../../src/stack.js';
import {
  LOCALLY_BUILT_BUNDLE_KEY_PATTERN,
  LOCALLY_BUILT_BUNDLE_KEY_PLACEHOLDER,
  ensureFaceTheoryDist,
  maskLocallyBuiltBundleKeys,
  snapshotTextForComparison,
} from '../support/bundle.js';

/** Both committed templates for this stack. */
const SNAPSHOT_FILES = [
  'ssg-isr-site-stack.template.json',
  'ssg-isr-site-stack.legacy.template.json',
] as const;

interface SnapshotResource {
  Type?: string;
  Properties?: { Code?: { S3Key?: string }; MemorySize?: number };
}

interface SnapshotTemplate {
  Resources?: Record<string, SnapshotResource>;
}

function snapshotPath(fileName: string): string {
  return path.resolve('test/__snapshots__', fileName);
}

async function readSnapshot(fileName: string): Promise<string> {
  return await readFile(snapshotPath(fileName), 'utf8');
}

/** The FaceTheory-owned function and its key, from a parsed template. */
function ssrFunctionKeys(template: SnapshotTemplate): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const [logicalId, resource] of Object.entries(template.Resources ?? {})) {
    if (resource.Type !== 'AWS::Lambda::Function') continue;
    if (!logicalId.includes('SsrFunction')) continue;
    keys[logicalId] = String(resource.Properties?.Code?.S3Key ?? '');
  }
  return keys;
}

test('repro_THE_3839: a committed snapshot pins the placeholder, not a local hash', async () => {
  for (const fileName of SNAPSHOT_FILES) {
    const text = await readSnapshot(fileName);
    const template = JSON.parse(text) as SnapshotTemplate;
    const keys = ssrFunctionKeys(template);

    assert.deepEqual(
      Object.keys(keys).length,
      1,
      `${fileName} must hold exactly one FaceTheory SSR function, got ${Object.keys(keys).join(', ')}`,
    );
    for (const [logicalId, key] of Object.entries(keys)) {
      assert.equal(
        key,
        LOCALLY_BUILT_BUNDLE_KEY_PLACEHOLDER,
        `${fileName} pins ${logicalId}'s locally built key ${key}; a bundle hash belongs to the checkout that built it, not to the template`,
      );
    }
  }
});

test('repro_THE_3839: a different layout bundle hash still matches the snapshot', async () => {
  // The shape of the reported failure: same template, a key from another layout.
  const otherLayoutKey = `${'f'.repeat(64)}.zip`;
  assert.match(otherLayoutKey, LOCALLY_BUILT_BUNDLE_KEY_PATTERN);

  for (const fileName of SNAPSHOT_FILES) {
    const text = await readSnapshot(fileName);
    const template = JSON.parse(text) as SnapshotTemplate;

    for (const logicalId of Object.keys(ssrFunctionKeys(template))) {
      const resource = template.Resources?.[logicalId];
      assert.ok(resource?.Properties?.Code, `${fileName} ${logicalId} has no Code to rewrite`);
      resource.Properties.Code.S3Key = otherLayoutKey;
    }

    const { text: comparison, masked } = snapshotTextForComparison(template);
    assert.equal(masked.length, 1, `${fileName}: exactly one bundle key is masked`);
    assert.equal(masked[0].key, otherLayoutKey);
    assert.match(masked[0].key, LOCALLY_BUILT_BUNDLE_KEY_PATTERN);
    assert.equal(
      comparison,
      text,
      `${fileName} must compare equal under a different layout's bundle hash`,
    );
  }
});

test('repro_THE_3839: a structural difference is still refused', async () => {
  // The committed snapshot carries the placeholder; materialize a real hash first so
  // the masking helper's positive control (a sha256-named zip was really built) is
  // exercised here too.
  const builtKey = `${'a'.repeat(64)}.zip`;

  for (const fileName of SNAPSHOT_FILES) {
    const text = await readSnapshot(fileName);
    const template = JSON.parse(text) as SnapshotTemplate;
    const [logicalId] = Object.keys(ssrFunctionKeys(template));
    const resource = template.Resources?.[logicalId];
    assert.ok(resource?.Properties?.Code, `${fileName} ${logicalId} has no Code`);
    resource.Properties.Code.S3Key = builtKey;
    assert.ok(resource.Properties, `${fileName} ${logicalId} has no properties`);

    const before = resource.Properties.MemorySize;
    assert.equal(typeof before, 'number', `${fileName} ${logicalId} should carry MemorySize`);
    resource.Properties.MemorySize = before === 512 ? 1024 : 512;

    const { text: comparison } = snapshotTextForComparison(template);
    assert.notEqual(
      comparison,
      text,
      `${fileName} must still fail on a changed function size; masking the bundle key may not swallow structure`,
    );
  }
});

test('repro_THE_3839: the masked key is a real built bundle, and only it is masked', () => {
  ensureFaceTheoryDist();

  const app = new App();
  const stack = new FaceTheoryAppTheorySsgIsrSiteStack(app, 'FaceTheoryAppTheorySsgIsrSite');
  const synthesized = Template.fromStack(stack).toJSON() as SnapshotTemplate;

  const keys = ssrFunctionKeys(synthesized);
  assert.equal(Object.keys(keys).length, 1, 'one FaceTheory SSR function is synthesized');
  for (const [logicalId, key] of Object.entries(keys)) {
    assert.match(
      key,
      LOCALLY_BUILT_BUNDLE_KEY_PATTERN,
      `${logicalId} must carry a sha256-named zip, so the suite built a real bundle`,
    );
  }

  // CDK-owned bundles hash committed or pinned inputs, so they stay pinned.
  const pinnedByCdk: Record<string, string> = {};
  for (const [logicalId, resource] of Object.entries(synthesized.Resources ?? {})) {
    if (resource.Type !== 'AWS::Lambda::Function') continue;
    if (logicalId.includes('SsrFunction')) continue;
    pinnedByCdk[logicalId] = String(resource.Properties?.Code?.S3Key ?? '');
  }
  assert.ok(
    Object.keys(pinnedByCdk).length > 0,
    'the template should still hold CDK-owned functions to show they are not masked',
  );

  const { masked } = maskLocallyBuiltBundleKeys(synthesized);
  assert.equal(masked.length, 1, `only the FaceTheory bundle is masked, got ${JSON.stringify(masked)}`);
  assert.match(masked[0].key, LOCALLY_BUILT_BUNDLE_KEY_PATTERN);

  const after = maskLocallyBuiltBundleKeys(synthesized).template;
  for (const [logicalId, key] of Object.entries(pinnedByCdk)) {
    assert.equal(
      after.Resources?.[logicalId]?.Properties?.Code?.S3Key,
      key,
      `${logicalId} is a CDK-owned bundle and must stay exact`,
    );
  }
});
