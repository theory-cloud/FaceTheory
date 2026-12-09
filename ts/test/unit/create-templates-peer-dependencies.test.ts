import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  renderCreateTemplate,
  type CreateAdapter,
  type CreateTemplateContext,
} from '../../src/create-templates/index.js';

// A generated starter ships an `AppTheorySsrSite` CDK stack, so its manifest has
// to satisfy the peers `@theory-cloud/apptheory-cdk` declares. Those peers are an
// exact `aws-cdk-lib` pin and a `constructs` range; the generator's fallbacks are
// the only version claims it owns, and nothing exercised them: the existing
// starter tests render with `dependencyVersions: {}` and then assert only the
// bundler, and `create-cli.test.ts` symlinks the packages into `node_modules`
// instead of resolving them, so npm never runs a peer check.
//
// A starter that misses the peer floor advertises a CDK deploy path that
// `npm install` refuses with `ERESOLVE`. These tests take the floor from the
// pinned tarball's own manifest rather than from a second copy of the version.

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: Record<string, Record<string, string> | string>;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function appTheoryCdkManifest(): { version: string; peers: Record<string, string> } {
  // The installed copy is the pinned tarball, so its declared peers are the
  // contract the starter must satisfy.
  const manifestPath = path.join(
    repoRoot,
    'node_modules',
    '@theory-cloud',
    'apptheory-cdk',
    'package.json',
  );
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    version?: string;
    peerDependencies?: Record<string, string>;
  };
  assert.ok(manifest.peerDependencies, 'apptheory-cdk declares no peerDependencies');
  return { version: manifest.version ?? 'unknown', peers: manifest.peerDependencies };
}

function starterContext(
  adapter: CreateAdapter,
  dependencyVersions: Record<string, string>,
): CreateTemplateContext {
  return {
    adapter,
    appName: `${adapter}-app`,
    packageName: `${adapter}-app`,
    nodeEngine: '>=22',
    facetheoryTarball:
      'https://github.com/theory-cloud/FaceTheory/releases/download/v0.0.0/theory-cloud-facetheory-0.0.0.tgz',
    appTheoryTarball:
      'https://github.com/theory-cloud/AppTheory/releases/download/v7.7.0/theory-cloud-apptheory-7.7.0.tgz',
    appTheoryCdkTarball:
      'https://github.com/theory-cloud/AppTheory/releases/download/v7.7.0/theory-cloud-apptheory-cdk-7.7.0.tgz',
    tableTheoryTarball:
      'https://github.com/theory-cloud/TableTheory/releases/download/v7.0.1/theory-cloud-tabletheory-ts-7.0.1.tgz',
    dependencyVersions,
  };
}

function starterManifest(adapter: CreateAdapter, dependencyVersions: Record<string, string>): Manifest {
  const files = renderCreateTemplate(starterContext(adapter, dependencyVersions));
  const packageJson = files.find((file) => file.path === 'package.json');
  assert.ok(packageJson, `${adapter} starter rendered no package.json`);
  return JSON.parse(packageJson.content) as Manifest;
}

// Exact pins (`2.278.0`) and caret ranges (`^10.8.1`) both appear as peers, so
// this only has to answer the question the resolver asks: is the declared
// version inside the declared range, at the level the range constrains.
function parseVersion(value: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = value
    .replace(/^[~^]/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10));
  return [major, minor, patch];
}

function satisfies(declared: string, range: string): boolean {
  const [declaredMajor, declaredMinor, declaredPatch] = parseVersion(declared);
  if (!range.startsWith('^')) {
    return parseVersion(declared).join('.') === parseVersion(range).join('.');
  }
  const [floorMajor, floorMinor, floorPatch] = parseVersion(range);
  if (declaredMajor !== floorMajor) {
    return false;
  }
  if (declaredMinor !== floorMinor) {
    return declaredMinor > floorMinor;
  }
  return declaredPatch >= floorPatch;
}

function assertPeersSatisfied(adapter: CreateAdapter, dependencyVersions: Record<string, string>): void {
  const { version, peers } = appTheoryCdkManifest();
  const manifest = starterManifest(adapter, dependencyVersions);
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  for (const [peer, range] of Object.entries(peers)) {
    const value = declared[peer];
    assert.ok(
      value,
      `${adapter} starter does not declare ${peer}, which apptheory-cdk@${version} requires`,
    );
    assert.ok(
      satisfies(value, range),
      `${adapter} starter declares ${peer}@${value}, which does not satisfy apptheory-cdk@${version}'s peer ${peer}@${range}`,
    );
  }
}

for (const adapter of ['react', 'vue', 'svelte'] as const) {
  test(`generated ${adapter} starter satisfies the apptheory-cdk peer floor`, () => {
    assertPeersSatisfied(adapter, {});
  });

  test(`generated ${adapter} starter satisfies the apptheory-cdk peer floor with resolved versions`, () => {
    // The CLI passes the manifest's `devDependencies` through as
    // `dependencyVersions`; the resolved path must satisfy the same peers as the
    // fallback path, or the two disagree about the toolchain.
    assertPeersSatisfied(adapter, {
      'aws-cdk-lib': '2.278.0',
      constructs: '10.8.1',
    });
  });
}

test('generated starter pins one aws-cdk-lib through the apptheory-cdk override', () => {
  const { peers } = appTheoryCdkManifest();
  const manifest = starterManifest('react', {});
  const override = manifest.overrides?.['@theory-cloud/apptheory-cdk'];
  assert.ok(override, 'the starter carries no @theory-cloud/apptheory-cdk override');
  assert.equal(typeof override, 'object');
  const pinned = (override as Record<string, string>)['aws-cdk-lib'];
  assert.ok(pinned, 'the override pins no aws-cdk-lib');
  assert.ok(
    satisfies(pinned, peers['aws-cdk-lib'] ?? ''),
    `the override pins aws-cdk-lib@${pinned}, which misses the peer ${peers['aws-cdk-lib']}`,
  );
});
