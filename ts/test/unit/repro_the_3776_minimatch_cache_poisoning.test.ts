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
//   npm overrides do not apply to bundled content and `npm update` does not touch
//   it, so it only moves when AWS publishes an `aws-cdk-lib` that bundles a
//   different release.
//
// The second copy is why a scoped, self-expiring exception lived in
// `gov-infra/planning/facetheory-supply-chain-allowlist.txt` from 2026-12-06 to
// 2026-12-13: `aws-cdk-lib` 2.278.0 bundled `minimatch` 11.0.9, and the copy could
// not be fixed from here. `@theory-cloud/apptheory-cdk` 7.9.0 raised its exact
// `aws-cdk-lib` peer to 2.279.0, which bundles 11.0.12, meeting the entry's own
// removal condition ("delete this entry when the shipped aws-cdk-lib bundles
// minimatch >= 11.0.10"). The entry is deleted, and this file records both halves
// of that state, in three tests:
//
//   1. the repository copy is on the fixed release and resists poisoning;
//   2. so is the bundled copy — the assertion that told us to delete the entry;
//   3. no entry for this advisory is back in the allowlist, so restoring the old
//      exception fails here by name instead of quietly re-covering the tree. The
//      allowlist does carry entries at this bundled tree again — for different
//      advisories: `GHSA-p9q2-3w37-w9wr`, operator-ruled 2026-12-30, joined on
//      2026-12-31 by the two advisories published that day, `GHSA-69rp-mmxg-f33g`
//      (on this node and on the bundled `@isaacs/nonrecursive-glob-match` copy)
//      and `GHSA-x3pc-7mcg-p4r2` — all expiring 2027-01-06. Test 3 pins those
//      entries byte for byte, so neither can be renewed, widened or joined without
//      a decision.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const TS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPO_ROOT = path.resolve(TS_ROOT, '..');
const ALLOWLIST = path.join(
  REPO_ROOT,
  'gov-infra/planning/facetheory-supply-chain-allowlist.txt',
);
const ADVISORY_ID = 'GHSA-3924-r96c-gp9w';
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

/**
 * Asserts, in both directions, that hostile options cannot alter a later match on
 * the copy at `packageDir`, and that ordinary matching still works there. Shared
 * because both installed copies are expected to behave this way now: the same
 * body ran against the repository copy alone while the bundled copy was affected.
 */
function assertResistsPoisoning(label: string, packageDir: string): void {
  const copy = loadMinimatch(packageDir);
  const pattern = patternFor(label);
  const matching = upperPathFor(label);

  // Ordinary matching control: the screen a caller relies on still works.
  assert.equal(
    copy.module.minimatch(`facetheory-repro-3776-${label}-ordinary/sub/file.js`, ordinaryPatternFor(label)),
    true,
  );
  assert.equal(
    copy.module.minimatch(`facetheory-repro-3776-${label}-ordinary/sub/file.ts`, ordinaryPatternFor(label)),
    false,
  );

  // GHSA-3924 control, direction one: the hostile options object does not get the
  // matcher cached under the default key.
  copy.module.minimatch(matching, pattern, hostileOptions());

  // Direction two: a later default call is answered by a default matcher, so the
  // path that differs only by case must not match.
  assert.equal(
    copy.module.minimatch(matching, pattern),
    false,
    `own \`__proto__\` options altered a later default match in ${packageDir} (${copy.version})`,
  );
  assert.equal(
    copy.module.minimatch(matching, pattern, {}),
    false,
    `own \`__proto__\` options altered a later call with empty options in ${packageDir} (${copy.version})`,
  );

  // And the cache is not left poisoned in the other direction either.
  assert.equal(
    copy.module.minimatch(lowerPathFor(label), pattern),
    true,
    `a default call after hostile options must still match the path it should in ${packageDir} (${copy.version})`,
  );

  assert.ok(
    versionAtLeast(copy.version, '11.0.10'),
    `${packageDir} resolves minimatch ${copy.version}; the fixed release is 11.0.10 or later`,
  );
}

test('repro_THE-3776: the repository copy is the fixed release and resists cache poisoning', () => {
  assertResistsPoisoning('repo', 'node_modules/minimatch');
});

test('repro_THE-3776: the aws-cdk-lib bundled copy is the fixed release and resists cache poisoning', () => {
  // This is the assertion that retired the scoped supply-chain exception. It read
  // the other way round until aws-cdk-lib 2.279.0 shipped minimatch 11.0.12: while
  // the bundled copy was affected, this test documented the poisoning and failed
  // as soon as the copy started resisting it, to say "delete the entry".
  assertResistsPoisoning('bundled', 'node_modules/aws-cdk-lib/node_modules/minimatch');
});

test('repro_THE-3776: no supply-chain exception covers this advisory any more', () => {
  // The entry this test guards was one line:
  //
  //   allow ids=GHSA-3924-r96c-gp9w package=minimatch version=11.0.9 \
  //     nodes=node_modules/aws-cdk-lib/node_modules/minimatch \
  //     projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site \
  //     expires=2026-12-14
  //
  // Restoring it — or restoring any other live cover for this advisory, in either
  // of the two supported forms — is the regression this control refuses.
  const lines = readFileSync(ALLOWLIST, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const covering = lines.filter((line) => line.includes(ADVISORY_ID));
  assert.deepEqual(
    covering,
    [],
    `${ADVISORY_ID} is fixed in every copy this repository resolves, so nothing may cover it; ` +
      'remove the entry from gov-infra/planning/facetheory-supply-chain-allowlist.txt and record ' +
      'the retirement in docs/UPSTREAM_RELEASE_PINS.md',
  );

  // The entry was scoped to minimatch, so a future exception for this advisory
  // under another package name is equally a restoration and equally refused.
  //
  // Other advisories at the same bundled tree are live, and they are not this one:
  // the operator ruled on 2026-12-30 (wave P-THE-129, SEC-2 bundled minimatch
  // Option A) that `GHSA-p9q2-3w37-w9wr` — minimatch >= 11.0.0 < 11.0.25, which
  // `aws-cdk-lib` 2.279.0 bundles as 11.0.12 and no published `aws-cdk-lib` has
  // yet shipped fixed — is covered on exactly that node for the three audited
  // projects until 2027-01-06, and on 2026-12-31 ("if we cannot resolve a
  // vulnerability because of AWS bundling we make an exception", Dependabot-134
  // follow-up, SEC-1) that the same node's advisory set grows to the two
  // advisories published that day — `GHSA-69rp-mmxg-f33g` (minimatch
  // >= 11.0.0 <= 11.0.22, bundled 11.0.12) and `GHSA-x3pc-7mcg-p4r2` (minimatch
  // >= 11.0.8 < 11.0.14, bundled 11.0.12) — and that the bundled
  // `node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match` copy
  // at 1.1.0 is covered for `GHSA-69rp-mmxg-f33g` (>= 1.0.1 <= 1.1.10), both until
  // 2027-01-06. Those entries name `package=minimatch` and
  // `package=@isaacs/nonrecursive-glob-match`, which the blanket refusal this
  // control used to make would fire on, so the control is narrowed rather than
  // dropped: the ONLY cover those two packages may carry is those two reviewed
  // lines, byte for byte. Renewing either, widening its version, node or project
  // scope, or adding any further entry for either package fails here by name, and
  // a cover for the retired advisory is refused above whatever its scope.
  // Retiring a ruled entry means emptying this list in the same change.
  const ruledBundledCover = [
    'allow ids=GHSA-p9q2-3w37-w9wr,GHSA-69rp-mmxg-f33g,GHSA-x3pc-7mcg-p4r2 ' +
      'package=minimatch version=11.0.12 ' +
      'nodes=node_modules/aws-cdk-lib/node_modules/minimatch ' +
      'projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site expires=2027-01-06',
    'allow ids=GHSA-69rp-mmxg-f33g package=@isaacs/nonrecursive-glob-match version=1.1.0 ' +
      'nodes=node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match ' +
      'projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site expires=2027-01-06',
  ];
  const bundledCover = lines.filter(
    (line) =>
      /^allow\b/.test(line) && /\bpackage=(minimatch|@isaacs\/nonrecursive-glob-match)\b/.test(line),
  );
  assert.deepEqual(
    bundledCover,
    ruledBundledCover,
    'the only cover the allowlist may carry for minimatch or ' +
      '@isaacs/nonrecursive-glob-match is the operator-ruled bundled pair (minimatch: 2026-12-30, ' +
      'amended 2026-12-31; @isaacs/nonrecursive-glob-match: 2026-12-31 — both expire 2027-01-06); ' +
      'a renewal, a widening or a further entry is a decision to take on its own evidence: ' +
      `${bundledCover.join(' | ')}`,
  );
});
