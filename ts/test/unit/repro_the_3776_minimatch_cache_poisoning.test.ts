// repro_THE-3776 — GHSA-3924-r96c-gp9w, the minimatch shared-matcher-cache
// poisoning, asserted against the copies this repository actually resolves.
//
// The advisory: from 11.0.6 through 11.0.9, an options object that carries its own
// `__proto__` key poisoned the module-level matcher cache. `cachedMinimatch`
// copies the caller's options into `{}` with `for (const k in o) copy[k] = o[k]`,
// so `copy['__proto__'] = { nocase: true }` set the *prototype* of the copy
// instead of a key. `optionsKey()` gives that options object the default key —
// `__proto__` is not a weighted option — so the resulting matcher was cached
// under the key that means "no options", with `nocase` reachable through the
// prototype. Every later call with default options then got the case-insensitive
// matcher: the cache key said nothing had been asked for, and the entry answered
// as if everything had.
//
// The fix (`1c11986`, first released in 11.0.10) copies into
// `Object.create(null)`, so `__proto__` is a plain key with no prototype behind it
// and the copy the matcher reads carries exactly what `optionsKey()` weighed.
//
// Two copies of minimatch are installed in `ts/`:
//
// - `node_modules/minimatch` — the release this repository resolves itself (its
//   version is the one `ts/package.json` overrides), which is the release every
//   build, test and lint step in this package runs.
// - `node_modules/aws-cdk-lib/node_modules/minimatch` — shipped *inside* the
//   AWS-published `aws-cdk-lib` tarball. It is not reachable from this repository:
//   npm overrides do not apply to bundled content, `npm update` does not touch it,
//   and the copy only moves when AWS publishes an `aws-cdk-lib` that bundles the
//   fixed release.
//
// The first is on the fixed release and must behave conservatively in both
// directions: hostile options change nothing about a later default match, and
// ordinary matching still matches what it should. The second is the copy the
// scoped supply-chain exception covers, and this file is where that exception has
// an executable tripwire: if the bundled copy ever resists poisoning, the
// exception is no longer needed and this test says so by name.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const TS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);

interface MinimatchModule {
  minimatch: (p: string, pattern: string, options?: unknown) => boolean;
}

function loadMinimatch(packageDir: string): { version: string; module: MinimatchModule } {
  const absolute = path.join(TS_ROOT, packageDir);
  return {
    version: (require(path.join(absolute, 'package.json')) as { version: string }).version,
    module: require(absolute) as MinimatchModule,
  };
}

/** The advisory's payload: options whose own `__proto__` key is an options object. */
function hostileOptions(): unknown {
  // Parsed, not written as a literal, so it is an own `__proto__` data property
  // exactly like one that arrived from JSON — which is how a caller-supplied
  // options object carries it.
  return JSON.parse('{"__proto__":{"nocase":true}}');
}

function versionAtLeast(version: string, floor: string): boolean {
  const parse = (value: string): number[] => value.split('.').map((part) => Number(part));
  const left = parse(version);
  const right = parse(floor);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

/**
 * A pattern no other test uses, because the cache is keyed by pattern too — and a
 * separate one for the ordinary-matching control, because the poisoning only bites
 * the first matcher built for a pattern: warming the cache with a default matcher
 * first would hide it.
 */
function patternFor(label: string): string {
  return `facetheory-repro-3776-${label}-poison/sub/**/*.js`;
}

function ordinaryPatternFor(label: string): string {
  return `facetheory-repro-3776-${label}-ordinary/sub/**/*.js`;
}

/** The same path, upper-cased: it matches only if the matcher is case-insensitive. */
function upperPathFor(label: string): string {
  return `FACETHEORY-REPRO-3776-${label.toUpperCase()}-POISON/SUB/FILE.JS`;
}

/** The path the poison pattern is meant to match, in the case the pattern spells. */
function lowerPathFor(label: string): string {
  return `facetheory-repro-3776-${label}-poison/sub/file.js`;
}

test('repro_THE-3776: the repository copy is the fixed release and resists cache poisoning', () => {
  const repo = loadMinimatch('node_modules/minimatch');
  assert.ok(
    versionAtLeast(repo.version, '11.0.10'),
    `ts resolves minimatch ${repo.version}; the fixed release is 11.0.10 or later`,
  );

  const pattern = patternFor('repo');
  const matching = upperPathFor('repo');

  // Ordinary matching control: the screen a caller relies on still works.
  const ordinary = ordinaryPatternFor('repo');
  assert.equal(repo.module.minimatch('facetheory-repro-3776-repo-ordinary/sub/file.js', ordinary), true);
  assert.equal(repo.module.minimatch('facetheory-repro-3776-repo-ordinary/sub/file.ts', ordinary), false);

  // GHSA-3924 control, direction one: the hostile options object does not get the
  // matcher cached under the default key.
  repo.module.minimatch(matching, pattern, hostileOptions());

  // Direction two: a later default call is answered by a default matcher, so the
  // path that differs only by case must not match.
  assert.equal(
    repo.module.minimatch(matching, pattern),
    false,
    'own `__proto__` options altered a later default match on the fixed release',
  );
  assert.equal(
    repo.module.minimatch(matching, pattern, {}),
    false,
    'own `__proto__` options altered a later call with empty options',
  );

  // And the cache is not left poisoned in the other direction either.
  assert.equal(
    repo.module.minimatch(lowerPathFor('repo'), pattern),
    true,
    'a default call after hostile options must still match the path it should',
  );
});

test('repro_THE-3776: the aws-cdk-lib bundled copy is the one the exception covers', () => {
  const bundled = loadMinimatch('node_modules/aws-cdk-lib/node_modules/minimatch');
  const pattern = patternFor('bundled');
  const matching = upperPathFor('bundled');

  // Ordinary matching works on both releases: the advisory is not about matching.
  assert.equal(
    bundled.module.minimatch(
      'facetheory-repro-3776-bundled-ordinary/sub/file.js',
      ordinaryPatternFor('bundled'),
    ),
    true,
  );

  bundled.module.minimatch(matching, pattern, hostileOptions());
  const laterDefault = bundled.module.minimatch(matching, pattern);

  if (laterDefault === false) {
    // The bundled tarball now ships the fixed release. The scoped exception in
    // gov-infra/planning/facetheory-supply-chain-allowlist.txt exists only for the
    // copy that cannot be fixed from here, so it must be deleted in the same
    // change that moves aws-cdk-lib — and this failure is that reminder.
    assert.fail(
      `aws-cdk-lib now bundles minimatch ${bundled.version}, which resists GHSA-3924-r96c-gp9w: ` +
        'delete the scoped GHSA-3924-r96c-gp9w entry from ' +
        'gov-infra/planning/facetheory-supply-chain-allowlist.txt and record why in ' +
        'docs/UPSTREAM_RELEASE_PINS.md',
    );
  }

  // Documented, not tolerated: the bundled copy answers a default call with a
  // case-insensitive matcher an earlier hostile call installed. This is why the
  // exception exists, why it names exactly this node path, and why it expires.
  assert.ok(
    versionAtLeast('11.0.10', bundled.version),
    `bundled minimatch ${bundled.version} is at or above the fixed release but still poisoned`,
  );
  assert.equal(
    bundled.version,
    '11.0.9',
    'the exception names 11.0.9; a different vulnerable release needs a new ruling, not an edited entry',
  );
});
