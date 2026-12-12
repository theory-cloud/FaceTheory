import assert from 'node:assert/strict';
import test from 'node:test';

import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';

import { FaceTheoryAppTheorySsrSiteStack } from '../../src/stack.js';

interface TemplateResource {
  readonly Type?: string;
  readonly Properties?: Record<string, unknown>;
}

interface TemplateShape {
  readonly Resources: Record<string, TemplateResource>;
}

function synth(): TemplateShape {
  const app = new App();
  const stack = new FaceTheoryAppTheorySsrSiteStack(app, 'FaceTheoryAppTheorySsrSite');
  return Template.fromStack(stack).toJSON() as TemplateShape;
}

interface Deployment {
  /**
   * The construct id, with the CDK's trailing logical-id hash stripped, so the
   * assertion names the deployment in `src/stack.ts` rather than a hex suffix.
   */
  readonly id: string;

  /**
   * The destination prefix, or `''` for the bucket root.
   */
  readonly prefix: string;

  /**
   * Whether the deployment deletes objects under that prefix that its source does
   * not contain.
   */
  readonly prune: boolean;

  /**
   * The logical id of the destination bucket resource.
   */
  readonly bucket: string;
}

function deployments(template: TemplateShape): Deployment[] {
  return Object.entries(template.Resources)
    .filter(([, resource]) => resource.Type === 'Custom::CDKBucketDeployment')
    .map(([logicalId, resource]) => {
      const properties = resource.Properties ?? {};
      const destination = properties.DestinationBucketName as { Ref?: string } | undefined;
      const prefix = properties.DestinationBucketKeyPrefix;
      return {
        id: logicalId.replace(/CustomResource[0-9A-F]+$/, ''),
        prefix: typeof prefix === 'string' ? prefix : '',
        prune: properties.Prune === true,
        bucket: destination?.Ref ?? '',
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * The pruning the deployed stack does, pinned against the synthesized template.
 *
 * `docs/features/resource-naming.md` tells an operator where a foreign object may
 * be restored after a Path B cutover, and that answer is only true while each
 * prefix has exactly one owner and only the owner prunes. Flipping `prune` on a
 * shared or root prefix - or adding a second deployment into a pruned prefix -
 * fails here, so the guide cannot promise a survival the deploy does not provide.
 */
test('the deploy prunes the prefixes it owns and nothing else', () => {
  const found = deployments(synth());

  assert.deepEqual(
    found.map((deployment) => deployment.id),
    ['AssetsDeploymentImmutable', 'AssetsDeploymentManifest', 'AssetsDeploymentSsgData'],
    'the SSR site deploys the immutable assets, the Vite manifest and the SSG data',
  );

  const immutable = found.find((deployment) => deployment.id === 'AssetsDeploymentImmutable');
  assert.ok(immutable, 'the immutable assets deployment is present');
  assert.equal(immutable.prefix, 'assets', 'the immutable cache-control deployment owns the `assets/` prefix');
  assert.equal(immutable.prune, true, '`assets/` is the prefix the deploy prunes');

  const manifest = found.find((deployment) => deployment.id === 'AssetsDeploymentManifest');
  assert.ok(manifest, 'AssetsDeploymentManifest is present');
  assert.equal(
    manifest.prune,
    false,
    'the manifest deployment shares the bucket root with the assets deployment, so it must never prune',
  );

  const ssgData = found.find((deployment) => deployment.id === 'AssetsDeploymentSsgData');
  assert.ok(ssgData, 'AssetsDeploymentSsgData is present');
  assert.equal(
    ssgData.prefix,
    '_facetheory/data',
    'the SSG data deployment is scoped to the one prefix it owns, not the bucket root',
  );
  assert.equal(
    ssgData.prune,
    true,
    'retiring a page must retire its hydration data, so the prefix owner prunes',
  );

  for (const deployment of [immutable, manifest, ssgData]) {
    assert.equal(deployment.bucket, immutable.bucket, `${deployment.id} targets the same assets bucket`);
  }
});

test('repro_commit_a6894eeb: no deployment but the prefix owner can delete a retired sidecar', () => {
  // The scan row: with pruning off, a retired `_facetheory/data/<page>.json` stayed
  // readable at the edge forever. Two facts make it safe to prune now, and both are
  // asserted, because either one alone would be a way to delete live content:
  //
  //   1. exactly one deployment writes `_facetheory/data/`, and
  //   2. that deployment prunes that prefix.
  const found = deployments(synth());
  const sidecarOwners = found.filter((deployment) => deployment.prefix === '_facetheory/data');

  assert.deepEqual(
    sidecarOwners.map((deployment) => deployment.id),
    ['AssetsDeploymentSsgData'],
    'only the SSG data deployment writes the hydration-data prefix',
  );
  assert.equal(sidecarOwners[0]?.prune, true, 'that deployment retires keys it no longer ships');

  // A root or `assets/` deployment must not overlap the sidecar prefix, or its own
  // pruning would delete data the sidecar deployment placed.
  for (const deployment of found) {
    if (deployment.prefix === '_facetheory/data') continue;
    const overlaps = deployment.prefix === '' || '_facetheory/data'.startsWith(deployment.prefix);
    if (!overlaps) continue;
    assert.equal(
      deployment.prune,
      false,
      `${deployment.id} spans the sidecar prefix and must never prune it`,
    );
  }
});
