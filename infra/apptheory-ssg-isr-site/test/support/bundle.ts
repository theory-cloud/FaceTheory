import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The two things this suite's synthesis depends on that the repository does not
 * commit, held in one place so no test can synthesize without them.
 *
 * **The FaceTheory build.** `src/ssr-handler.ts` imports `../../../ts/dist`, and
 * `ts/dist` is a build output (`.gitignore`), so a checkout that has not built it
 * fails every synthesis in this suite with `FailedToBundleAsset`. The build used to
 * run inside the last test only, which made the suite pass or fail on the order it
 * happened to run in: an independent reconstruction that had not built `dist` yet
 * produced 11 passing and 16 failing tests, and the same reconstruction then passed
 * 27/27 on a second run because the first run's last test had built `dist` as a side
 * effect. `ensureFaceTheoryDist()` runs once, before any test module synthesizes
 * anything, so the layout precondition is enforced instead of assumed, and the
 * failure it can still produce names the build it needs.
 *
 * **The bundled asset key.** `SsrFunction` is a `NodejsFunction`, so its
 * `Code.S3Key` is a content hash of the esbuild bundle of `ssr-handler.ts` plus
 * `ts/dist` — the local build. Pinning that hash in a committed snapshot pins the
 * machine that collected it, not the template: a `node_modules` self-link or any
 * other resolution difference in the layout measurably changes the bundle and the
 * key with it, while the synthesized structure is identical. The snapshot
 * comparison therefore masks exactly this one value (see
 * `maskLocallyBuiltBundleKeys`) and asserts the real key it replaced — everything
 * else in the template stays byte-exact, and the artifact checks that matter (a
 * real bundle was built, it is a sha256-named zip, the function is handler-shaped,
 * nothing is inlined) still run.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** The repository root, four levels above `infra/apptheory-ssg-isr-site/test/support`. */
export const REPO_ROOT = path.resolve(__dirname, '../../../..');

/**
 * The stand-in a committed snapshot carries in place of the locally built bundle
 * key. It is not a plausible hash, so a snapshot that still pinned one is visible.
 */
export const LOCALLY_BUILT_BUNDLE_KEY_PLACEHOLDER = '<locally-built-bundle-sha256>.zip';

/** The shape a real bundle key has: a lowercase sha256 hex digest and `.zip`. */
export const LOCALLY_BUILT_BUNDLE_KEY_PATTERN = /^[0-9a-f]{64}\.zip$/;

let distEnsured = false;

/**
 * Builds `ts/dist` once per process, and refuses to let a test synthesize without
 * it. The build is the repository's own (`npm --prefix ts run build`), so the
 * artifact a test synthesizes is the artifact the package ships.
 */
export function ensureFaceTheoryDist(): void {
  if (distEnsured) return;

  const distIndex = path.resolve(REPO_ROOT, 'ts/dist/index.js');
  if (!hasIndex(distIndex)) {
    try {
      execFileSync('npm', ['--prefix', path.resolve(REPO_ROOT, 'ts'), 'run', 'build'], {
        stdio: 'inherit',
      });
    } catch (error) {
      throw new Error(
        `FaceTheory infra tests need ts/dist: building it failed (${String(error)}). Run \`npm --prefix ts run build\` in the repository root and re-run \`npm test\` here.`,
      );
    }
  }

  if (!hasIndex(distIndex)) {
    throw new Error(
      `FaceTheory infra tests need ts/dist/index.js, and the build did not produce it (${distIndex}). Run \`npm --prefix ts run build\` in the repository root and re-run \`npm test\` here.`,
    );
  }

  distEnsured = true;
}

function hasIndex(distIndex: string): boolean {
  try {
    return statSync(distIndex).size > 0;
  } catch {
    return false;
  }
}

export interface MaskedBundleKey {
  /** The logical ID of the function whose key was masked. */
  readonly logicalId: string;
  /** The key the synthesis produced, which the snapshot does not pin. */
  readonly key: string;
}

export interface MaskedTemplate<T> {
  readonly template: T;
  readonly masked: readonly MaskedBundleKey[];
}

interface TemplateResourceShape {
  Type?: string;
  Properties?: { Code?: { S3Key?: string } };
}

/**
 * Replaces the `Code.S3Key` of every FaceTheory-owned SSR function with
 * `LOCALLY_BUILT_BUNDLE_KEY_PLACEHOLDER`, and returns the keys it replaced.
 *
 * Scope is deliberately one value: the bundle this repository builds at test time.
 * The CDK-owned provider bundles and the deployment zips in the same template hash
 * committed files or a pinned `aws-cdk-lib`, so they stay byte-exact in the
 * snapshot.
 */
export function maskLocallyBuiltBundleKeys<T extends { Resources?: Record<string, TemplateResourceShape> }>(
  template: T,
): MaskedTemplate<T> {
  const cloned = structuredClone(template);
  const masked: MaskedBundleKey[] = [];

  for (const [logicalId, resource] of Object.entries(cloned.Resources ?? {})) {
    if (resource.Type !== 'AWS::Lambda::Function') continue;
    if (!logicalId.includes('SsrFunction')) continue;

    const code = resource.Properties?.Code;
    const key = code?.S3Key;
    assert.equal(
      typeof key,
      'string',
      `the synthesized ${logicalId} must carry a Code.S3Key; an inline or missing code artifact is not something this snapshot can mask`,
    );
    assert.match(
      String(key),
      LOCALLY_BUILT_BUNDLE_KEY_PATTERN,
      `the synthesized ${logicalId} bundle key must be a sha256-named zip, so a real bundle was built`,
    );
    if (code === undefined) {
      assert.fail(`the synthesized ${logicalId} must carry Code; this snapshot has nothing to mask`);
    }
    code.S3Key = LOCALLY_BUILT_BUNDLE_KEY_PLACEHOLDER;
    masked.push({ logicalId, key: String(key) });
  }

  return { template: cloned, masked };
}

/**
 * The comparison form of a synthesized template: masked, and serialized the way
 * the committed snapshot is.
 */
export function snapshotTextForComparison<T extends { Resources?: Record<string, TemplateResourceShape> }>(
  template: T,
): { text: string; masked: readonly MaskedBundleKey[] } {
  const { template: maskedTemplate, masked } = maskLocallyBuiltBundleKeys(template);
  return { text: `${JSON.stringify(maskedTemplate, null, 2)}\n`, masked };
}
