import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { runCreateCli } from '../../src/create-cli.js';
import {
  APP_THEORY_CDK_PEER_FLOORS,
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
// `npm install` refuses with `ERESOLVE`. These tests take the floors from the
// package manifest the generator is actually fed rather than from a second copy
// of the version, and they hold the floor check to *semver precedence* rather
// than to numeric-tuple order: `2.278.0-beta.1` shares the floor's triple but
// ranks below `2.278.0`, so a prerelease must be refused, not accepted.

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: Record<string, Record<string, string> | string>;
}

const ADAPTERS = ['react', 'vue', 'svelte'] as const;

function captureStream(): { stream: Writable; text: () => string } {
  let text = '';
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback): void {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// `facetheory create` passes the package manifest's own `devDependencies` through
// as `dependencyVersions`, so *that* manifest is the one a generated starter
// inherits. Reading it here means the resolved path is exercised with the real
// versions rather than with a second copy of the toolchain written into a test.
function packageManifestDependencyVersions(): Record<string, string> {
  const manifest = JSON.parse(
    readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  ) as Manifest;
  assert.ok(manifest.devDependencies, 'the package manifest declares no devDependencies');
  return manifest.devDependencies ?? {};
}

function requireDeclaredVersion(declared: Record<string, string>, name: string): string {
  const value = declared[name];
  if (value === undefined) {
    assert.fail(`the package manifest declares no ${name}, so the starter test cannot read its floor`);
  }
  return value;
}

// The floor a starter has to meet is the version the package manifest actually
// declares, which is what the generator receives in production.
function manifestFloor(name: string): string {
  return requireDeclaredVersion(packageManifestDependencyVersions(), name);
}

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

// A small, independent semver reference. It is deliberately written against the
// specification rather than imported from the generator, so a regression in the
// generator's ordering cannot make its own control agree with it.
interface Version {
  core: readonly [number, number, number];
  prerelease: readonly string[];
}

const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function isExactVersion(spec: string): boolean {
  return EXACT_VERSION.test(spec.trim());
}

function parseVersion(spec: string): Version {
  const match = EXACT_VERSION.exec(spec.trim().replace(/^[\^~=]+/, ''));
  assert.ok(match, `the test cannot read ${spec} as a version`);
  const [, major = '0', minor = '0', patch = '0', prerelease] = match;
  return {
    core: [Number(major), Number(minor), Number(patch)],
    prerelease: prerelease === undefined ? [] : prerelease.split('.'),
  };
}

function comparePrerelease(left: readonly string[], right: readonly string[]): number {
  // Semver 2.0.0 §11.3: a release outranks every prerelease of the same triple.
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;

  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const difference = Number(a) - Number(b);
      if (difference !== 0) return difference < 0 ? -1 : 1;
      continue;
    }
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function compare(left: Version, right: Version): number {
  const [leftMajor, leftMinor, leftPatch] = left.core;
  const [rightMajor, rightMinor, rightPatch] = right.core;
  if (leftMajor !== rightMajor) return leftMajor < rightMajor ? -1 : 1;
  if (leftMinor !== rightMinor) return leftMinor < rightMinor ? -1 : 1;
  if (leftPatch !== rightPatch) return leftPatch < rightPatch ? -1 : 1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

// Exact pins (`2.278.0`) and caret ranges (`^10.8.1`) both appear as peers, so
// this only has to answer the question the resolver asks: is the declared series
// inside the declared range. A prerelease never satisfies either: npm does not
// let `2.278.0-beta.1` stand in for the release, or `10.8.1-beta.1` for `^10.8.1`.
function satisfies(declared: string, range: string): boolean {
  const value = parseVersion(declared);
  const requirement = parseVersion(range);
  if (value.prerelease.length > 0) return false;
  if (!range.trim().startsWith('^')) {
    return compare(value, requirement) === 0;
  }
  if (value.core[0] !== requirement.core[0]) return false;
  return compare(value, requirement) >= 0;
}

function escapeForRegExp(spec: string): string {
  return spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// One step below the floor at the level the floor's own triple constrains.
function belowFloor(floor: string): string {
  const [major, minor, patch] = parseVersion(floor).core;
  if (patch > 0) return `${major}.${minor}.${patch - 1}`;
  if (minor > 0) return `${major}.${minor - 1}.0`;
  return `${major - 1}.0.0`;
}

function aboveFloor(floor: string): string {
  const [major, minor, patch] = parseVersion(floor).core;
  return `${major}.${minor}.${patch + 1}`;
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

for (const adapter of ADAPTERS) {
  test(`generated ${adapter} starter satisfies the apptheory-cdk peer floor`, () => {
    assertPeersSatisfied(adapter, {});
  });

  test(`generated ${adapter} starter satisfies the apptheory-cdk peer floor with the manifest's versions`, () => {
    // The real manifest, not a copy of its two CDK entries: if the toolchain is
    // bumped below the peer floor the starter would inherit the drift, and this
    // is the control that fails when it does.
    const declared = packageManifestDependencyVersions();
    assert.ok(declared['aws-cdk-lib'], 'the package manifest declares no aws-cdk-lib');
    assert.ok(declared.constructs, 'the package manifest declares no constructs');
    assertPeersSatisfied(adapter, declared);
  });
}

test('the generator peer floors are the versions the package manifest declares', () => {
  // The floor is not a second copy of the version: it is the version the starter
  // inherits. If `ts/package.json` moves, this test moves with it, and the
  // controls below always exercise the floor the generator is fed in production.
  const declared = packageManifestDependencyVersions();
  for (const [name, floor] of Object.entries(APP_THEORY_CDK_PEER_FLOORS)) {
    assert.equal(
      declared[name],
      floor,
      `the generator floor for ${name} is ${floor} but the package manifest declares ${declared[name]}; the starter contract is the version the manifest actually ships`,
    );
  }
});

test('the generator refuses a manifest version below the apptheory-cdk peer floor', () => {
  // A whole manifest, not a single entry: `facetheory create` hands the generator
  // the package manifest's devDependencies, so a manifest that drifted below the
  // floor is exactly the production shape of this defect.
  const declared = packageManifestDependencyVersions();
  for (const name of Object.keys(APP_THEORY_CDK_PEER_FLOORS)) {
    const floor = manifestFloor(name);
    const below = belowFloor(floor);
    assert.equal(
      compare(parseVersion(below), parseVersion(floor)),
      -1,
      `the control's ${below} is not actually below ${floor}`,
    );
    // Build metadata is ignored for precedence, so it cannot lift a below-floor
    // version back over the floor either.
    for (const control of [below, `${below}+build.5`]) {
      for (const adapter of ADAPTERS) {
        assert.throws(
          () => starterManifest(adapter, { ...declared, [name]: control }),
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            assert.match(
              message,
              new RegExp(
                `${escapeForRegExp(name)}@${escapeForRegExp(control)} is below the @theory-cloud/apptheory-cdk peer floor ${escapeForRegExp(floor)}`,
              ),
              `${adapter} starter accepted ${name}@${control}, below the peer floor ${floor}: ${message}`,
            );
            return true;
          },
          `${adapter} starter accepted ${name}@${control}, below the peer floor ${floor}`,
        );
      }
    }
  }
});

test('the generator refuses a prerelease of the apptheory-cdk peer floor', () => {
  // The signature semver error this control exists for: `2.278.0-beta.1` shares
  // the floor's numeric triple, so a numeric-tuple comparison calls it equal and
  // accepts it, but semver precedence ranks every prerelease below its release.
  const declared = packageManifestDependencyVersions();
  for (const name of Object.keys(APP_THEORY_CDK_PEER_FLOORS)) {
    const floor = manifestFloor(name);
    for (const prerelease of [`${floor}-beta.1`, `${floor}-rc.1`, `${floor}-alpha.beta.1`]) {
      assert.ok(
        parseVersion(prerelease).prerelease.length > 0,
        `the control's ${prerelease} is not a prerelease`,
      );
      assert.equal(
        compare(parseVersion(prerelease), parseVersion(floor)),
        -1,
        `the control's ${prerelease} must rank below ${floor} under semver precedence`,
      );
      for (const adapter of ADAPTERS) {
        assert.throws(
          () => starterManifest(adapter, { ...declared, [name]: prerelease }),
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            assert.match(
              message,
              new RegExp(
                `${escapeForRegExp(name)}@${escapeForRegExp(prerelease)} is below the @theory-cloud/apptheory-cdk peer floor ${escapeForRegExp(floor)}`,
              ),
              `${adapter} starter accepted the prerelease ${name}@${prerelease}: ${message}`,
            );
            return true;
          },
          `${adapter} starter accepted the prerelease ${name}@${prerelease}, below the peer floor ${floor}`,
        );
      }
    }
  }
});

test('the generator refuses a spec it cannot prove meets the apptheory-cdk peer floor', () => {
  // Every spec below can resolve at or above the floor, and none of them *proves*
  // it does, so the generator fails closed and names the spec it refused. A
  // guessed resolution here is the same defect with an extra layer of luck.
  const declared = packageManifestDependencyVersions();
  const floor = manifestFloor('aws-cdk-lib');
  const [major] = parseVersion(floor).core;
  const specs = [
    `^${floor}`,
    `~${floor}`,
    `>=${floor}`,
    `>${floor}`,
    `${major}.x`,
    `${major}.${parseVersion(floor).core[1]}`,
    '*',
    'latest',
    'next',
    'workspace:*',
    'file:../aws-cdk-lib',
    `https://example.invalid/aws-cdk-lib-${floor}.tgz`,
    `git+https://github.com/aws/aws-cdk.git#v${floor}`,
  ];

  for (const spec of specs) {
    assert.equal(
      isExactVersion(spec),
      false,
      `the control's ${spec} is an exact version, so it does not exercise the fail-closed path`,
    );
    for (const adapter of ADAPTERS) {
      assert.throws(
        () => starterManifest(adapter, { ...declared, 'aws-cdk-lib': spec }),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(
            message,
            new RegExp(
              `starter dependency aws-cdk-lib@${escapeForRegExp(spec)} is not an exact version`,
            ),
            `${adapter} starter did not name ${spec} in its refusal: ${message}`,
          );
          return true;
        },
        `${adapter} starter accepted aws-cdk-lib@${spec}, which cannot be proven to meet the peer floor ${floor}`,
      );
    }
  }
});

test('the generator still renders an ordinary above-floor starter', () => {
  // The success control: refusing the bad cases must not disturb the good ones.
  const declared = packageManifestDependencyVersions();
  const floor = manifestFloor('aws-cdk-lib');
  const above = aboveFloor(floor);
  assert.equal(
    compare(parseVersion(above), parseVersion(floor)),
    1,
    `the control's ${above} is not actually above ${floor}`,
  );

  for (const adapter of ADAPTERS) {
    const defaults = starterManifest(adapter, {});
    const fromManifest = starterManifest(adapter, declared);

    // The real manifest renders exactly what it declares: no rewrite, no
    // silent floor bump.
    assert.equal(fromManifest.devDependencies?.['aws-cdk-lib'], declared['aws-cdk-lib']);
    assert.equal(fromManifest.devDependencies?.constructs, declared.constructs);

    // The version at the floor is accepted, and it is what the override pins.
    const floorManifest = starterManifest(adapter, { ...declared, 'aws-cdk-lib': floor });
    assert.equal(floorManifest.devDependencies?.['aws-cdk-lib'], floor);
    const floorOverride = floorManifest.overrides?.['@theory-cloud/apptheory-cdk'];
    assert.equal(typeof floorOverride, 'object');
    assert.equal((floorOverride as Record<string, string>)['aws-cdk-lib'], floor);

    // Build metadata is ignored for precedence: `2.278.0+build.5` is the floor.
    const metaManifest = starterManifest(adapter, { ...declared, 'aws-cdk-lib': `${floor}+build.5` });
    assert.equal(metaManifest.devDependencies?.['aws-cdk-lib'], `${floor}+build.5`);

    // One patch above the floor is accepted and renders through unchanged.
    const aboveManifest = starterManifest(adapter, { ...declared, 'aws-cdk-lib': above });
    assert.equal(aboveManifest.devDependencies?.['aws-cdk-lib'], above);
    const aboveOverride = aboveManifest.overrides?.['@theory-cloud/apptheory-cdk'];
    assert.equal(typeof aboveOverride, 'object');
    assert.equal((aboveOverride as Record<string, string>)['aws-cdk-lib'], above);

    // Install-shaped output is unchanged: accepting an above-floor version adds
    // and removes nothing from the dependency graph the default render emits.
    assert.deepEqual(
      Object.keys(aboveManifest.dependencies ?? {}).sort(),
      Object.keys(defaults.dependencies ?? {}).sort(),
    );
    assert.deepEqual(
      Object.keys(aboveManifest.devDependencies ?? {}).sort(),
      Object.keys(defaults.devDependencies ?? {}).sort(),
    );
    assert.deepEqual(
      Object.keys(aboveManifest.overrides ?? {}).sort(),
      Object.keys(defaults.overrides ?? {}).sort(),
    );
  }
});

test('facetheory create refuses a package manifest whose versions are below the peer floor', async () => {
  // The production shape of the defect: `facetheory create` reads the package
  // manifest's devDependencies and hands them to the generator, so a manifest
  // that drifted below the floor has to stop the run before anything is written.
  const declared = packageManifestDependencyVersions();
  const floor = manifestFloor('aws-cdk-lib');
  const below = belowFloor(floor);
  const workdir = await mkdtemp(path.join(tmpdir(), 'facetheory-create-floor-'));
  try {
    const manifestPath = path.join(workdir, 'package.json');
    await writeFile(
      manifestPath,
      `${JSON.stringify({ version: '0.0.0', devDependencies: { ...declared, 'aws-cdk-lib': below } }, null, 2)}\n`,
    );
    const stdout = captureStream();
    const stderr = captureStream();
    const target = path.join(workdir, 'starter');

    const code = await runCreateCli(['create', 'starter'], {
      cwd: workdir,
      packageJsonPath: manifestPath,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(
      code,
      1,
      `facetheory create exited ${code} for a manifest declaring aws-cdk-lib@${below}, below the peer floor ${floor}`,
    );
    assert.match(
      stderr.text(),
      new RegExp(
        `aws-cdk-lib@${escapeForRegExp(below)} is below the @theory-cloud/apptheory-cdk peer floor ${escapeForRegExp(floor)}`,
      ),
      `facetheory create did not name the below-floor spec: ${stderr.text()}`,
    );
    await assert.rejects(
      stat(target),
      (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT',
      'facetheory create wrote a starter despite refusing the manifest',
    );
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
});

test('facetheory create still emits a starter from the real package manifest', async () => {
  // The success control at the same level: the manifest this repository ships
  // renders a starter whose CDK pins are exactly the manifest's own versions.
  const declared = packageManifestDependencyVersions();
  const workdir = await mkdtemp(path.join(tmpdir(), 'facetheory-create-floor-'));
  try {
    const stdout = captureStream();
    const stderr = captureStream();
    const code = await runCreateCli(['create', 'starter'], {
      cwd: workdir,
      packageJsonPath: path.join(repoRoot, 'package.json'),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, `facetheory create refused the real package manifest: ${stderr.text()}`);
    const rendered = JSON.parse(
      await readFile(path.join(workdir, 'starter', 'package.json'), 'utf8'),
    ) as Manifest;
    assert.equal(rendered.devDependencies?.['aws-cdk-lib'], declared['aws-cdk-lib']);
    assert.equal(rendered.devDependencies?.constructs, declared.constructs);
    const override = rendered.overrides?.['@theory-cloud/apptheory-cdk'];
    assert.equal(typeof override, 'object');
    assert.equal(
      (override as Record<string, string>)['aws-cdk-lib'],
      declared['aws-cdk-lib'],
    );
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
});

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
