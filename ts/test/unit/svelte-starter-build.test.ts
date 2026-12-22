/**
 * Item 20a acceptance (D10): the generated Svelte starter is a real consumer of
 * the replacement Svelte toolchain, so it is built and typechecked here rather
 * than assumed.
 *
 * What this proves, in order:
 *
 *   1. `renderCreateTemplate({ adapter: 'svelte', ... })` renders a starter the
 *      repo's own Vite + `rollup-plugin-svelte` builds into `dist/client`
 *      (`client.js` + `.vite/manifest.json`) — the shipped client build path.
 *   2. The starter's `vite.config.ts` typechecks under `module: NodeNext` with
 *      the starter's own `src/svelte.d.ts` shim in scope, with no casts and no
 *      suppressions.
 *   3. Failing-first control: the same file WITHOUT the shim reproduces
 *      `TS2349: This expression is not callable` — the exact error the retained
 *      branch's problem report recorded for `rollup-plugin-svelte` under
 *      NodeNext. A check that could not fail proves nothing, so it is exercised
 *      in the same test.
 *
 * The starter is rendered into a repo-internal temp dir and removed again; no
 * fixture outside the checkout is touched.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { renderCreateTemplate } from '../../src/create-templates/index.js';

const execFileAsync = promisify(execFile);

const packageRoot = path.resolve(import.meta.dirname, '..', '..');
const starterDir = path.resolve('.tmp-facetheory-svelte-starter');
const viteBin = path.join(packageRoot, 'node_modules', '.bin', 'vite');
const tscBin = path.join(packageRoot, 'node_modules', '.bin', 'tsc');

const NODENEXT_TSCONFIG = {
  compilerOptions: {
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: 'ES2022',
    types: [],
  },
} as const;

function renderSvelteStarter(): ReturnType<typeof renderCreateTemplate> {
  return renderCreateTemplate({
    adapter: 'svelte',
    appName: 'svelte-app',
    nodeEngine: '>=22',
    packageName: 'svelte-app',
    facetheoryTarball:
      'https://github.com/theory-cloud/FaceTheory/releases/download/v6.0.1/theory-cloud-facetheory-6.0.1.tgz',
    appTheoryTarball:
      'https://github.com/theory-cloud/AppTheory/releases/download/v7.7.0/theory-cloud-apptheory-7.7.0.tgz',
    appTheoryCdkTarball:
      'https://github.com/theory-cloud/AppTheory/releases/download/v7.7.0/theory-cloud-apptheory-cdk-7.7.0.tgz',
    tableTheoryTarball:
      'https://github.com/theory-cloud/TableTheory/releases/download/v7.0.1/theory-cloud-tabletheory-ts-7.0.1.tgz',
    dependencyVersions: {},
  });
}

async function writeStarter(): Promise<void> {
  await rm(starterDir, { recursive: true, force: true });
  await mkdir(starterDir, { recursive: true });
  for (const file of renderSvelteStarter()) {
    const target = path.join(starterDir, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content, 'utf8');
  }
  // The starter normally installs `@theory-cloud/facetheory` from its pinned
  // release tarball. Point it at this checkout's built package instead, so the
  // build proves the shipped subpath exports without a network install. The
  // starter's other imports (`svelte`, `vite`, `rollup-plugin-svelte`) resolve
  // from the repo's own node_modules, because the temp dir sits inside `ts/`.
  const scopeDir = path.join(starterDir, 'node_modules', '@theory-cloud');
  await mkdir(scopeDir, { recursive: true });
  await symlink(packageRoot, path.join(scopeDir, 'facetheory'), 'dir');
}

test('item 20a: the generated Svelte starter builds its client bundle', async () => {
  await writeStarter();
  try {
    await execFileAsync(viteBin, ['build', '--config', 'vite.config.ts'], {
      cwd: starterDir,
    });

    const manifestText = await readFile(
      path.join(starterDir, 'dist', 'client', '.vite', 'manifest.json'),
      'utf8',
    );
    const manifest = JSON.parse(manifestText) as Record<
      string,
      { file?: string }
    >;
    const entries = Object.values(manifest);
    assert.ok(
      entries.length > 0,
      'the starter client build must record a Vite manifest entry',
    );
    const files = entries.map((entry) => entry.file ?? '');
    assert.ok(
      files.includes('client.js'),
      `the starter client build must emit client.js, got ${JSON.stringify(files)}`,
    );

    const client = await readFile(
      path.join(starterDir, 'dist', 'client', 'client.js'),
      'utf8',
    );
    assert.ok(
      client.length > 0,
      'the starter client bundle must not be empty',
    );
  } finally {
    await rm(starterDir, { recursive: true, force: true });
  }
});

test('item 20a: the starter vite config typechecks under NodeNext', async () => {
  await writeStarter();
  try {
    const tsconfigPath = path.join(starterDir, 'tsconfig.starter-check.json');
    await writeFile(
      tsconfigPath,
      `${JSON.stringify(
        {
          ...NODENEXT_TSCONFIG,
          files: ['vite.config.ts', 'src/svelte.d.ts'],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    let stdout = '';
    let stderr = '';
    try {
      const result = await execFileAsync(
        tscBin,
        ['-p', tsconfigPath, '--noEmit'],
        { cwd: starterDir },
      );
      stdout = result.stdout;
      stderr = result.stderr;
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string };
      assert.fail(
        `tsc -p ${tsconfigPath} --noEmit failed for the generated Svelte starter:\n${failure.stdout ?? ''}\n${failure.stderr ?? ''}`,
      );
    }
    assert.equal(
      `${stdout}${stderr}`.includes('TS2349'),
      false,
      'the starter vite config must not hit the rollup-plugin-svelte interop error',
    );
  } finally {
    await rm(starterDir, { recursive: true, force: true });
  }
});

test('item 20a control: without the starter shim the same config fails with TS2349', async () => {
  const controlDir = path.resolve('.tmp-facetheory-svelte-starter-control');
  await rm(controlDir, { recursive: true, force: true });
  await mkdir(controlDir, { recursive: true });
  try {
    const starter = renderSvelteStarter();
    const viteConfig = starter.find((file) => file.path === 'vite.config.ts');
    assert.notEqual(
      viteConfig,
      undefined,
      'the Svelte starter must render a vite.config.ts to plant the control against',
    );
    await writeFile(
      path.join(controlDir, 'vite.config.ts'),
      viteConfig?.content ?? '',
      'utf8',
    );
    const tsconfigPath = path.join(controlDir, 'tsconfig.json');
    await writeFile(
      tsconfigPath,
      `${JSON.stringify(
        { ...NODENEXT_TSCONFIG, files: ['vite.config.ts'] },
        null,
        2,
      )}\n`,
      'utf8',
    );

    let output = '';
    try {
      const result = await execFileAsync(
        tscBin,
        ['-p', tsconfigPath, '--noEmit'],
        { cwd: controlDir },
      );
      output = `${result.stdout}${result.stderr}`;
      assert.fail(
        'the planted control (starter vite config WITHOUT its svelte.d.ts shim) must fail to typecheck under NodeNext',
      );
    } catch (error) {
      const failure = error as {
        stdout?: string;
        stderr?: string;
        code?: unknown;
      };
      output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`;
    }
    assert.ok(
      output.includes('TS2349'),
      `the control must fail with TS2349, got:\n${output}`,
    );
    assert.ok(
      output.includes("rollup-plugin-svelte"),
      `the control must name rollup-plugin-svelte as the uncallable import, got:\n${output}`,
    );
  } finally {
    await rm(controlDir, { recursive: true, force: true });
  }
});

/**
 * ADV-FT703-R0-F5: the starter shim must not be a narrower contract than the
 * plugin it stands in for. `rollup-plugin-svelte@7` accepts `include`,
 * `exclude`, `extensions`, `preprocess`, `onwarn`, `emitCss` and
 * `compilerOptions`; the first version of this shim declared only the last two,
 * so a consumer passing any documented option got a false "unknown property"
 * error and would have had to cast or suppress it.
 *
 * The two tests below are one control pair: the same probe file, the same
 * NodeNext config, the shipped shim (passes) and the pre-fix narrow shim
 * (fails with TS2353 naming `include`).
 */
const PLUGIN_OPTIONS_PROBE = `import type { PreprocessorGroup } from 'svelte/compiler';
import svelte from 'rollup-plugin-svelte';

const preprocess: PreprocessorGroup[] = [
  { style: ({ content }) => ({ code: content }) },
];

export const plugin = svelte({
  include: ['src/**/*.svelte'],
  exclude: 'node_modules/**',
  extensions: ['.svelte'],
  preprocess,
  emitCss: true,
  compilerOptions: { generate: 'client', dev: true, filename: 'App.svelte' },
  onwarn(warning, handler) {
    handler(warning);
  },
});
`;

const PRE_FIX_NARROW_SHIM = `declare module 'rollup-plugin-svelte' {
  import type { Plugin } from 'rollup';
  import type { CompileOptions } from 'svelte/compiler';

  interface Options {
    emitCss: boolean;
    compilerOptions: CompileOptions;
  }

  function svelte(options?: Partial<Options>): Plugin;
  export = svelte;
}
`;

async function runTsc(
  tsconfigPath: string,
  cwd: string,
): Promise<{ ok: boolean; output: string }> {
  try {
    const result = await execFileAsync(tscBin, ['-p', tsconfigPath, '--noEmit'], { cwd });
    return { ok: true, output: `${result.stdout}${result.stderr}` };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` };
  }
}

test('item 20a: the shipped starter shim admits every documented rollup-plugin-svelte option', async () => {
  await writeStarter();
  try {
    await writeFile(
      path.join(starterDir, 'plugin-options-probe.ts'),
      PLUGIN_OPTIONS_PROBE,
      'utf8',
    );
    const tsconfigPath = path.join(starterDir, 'tsconfig.plugin-options.json');
    await writeFile(
      tsconfigPath,
      `${JSON.stringify(
        {
          ...NODENEXT_TSCONFIG,
          files: ['plugin-options-probe.ts', 'src/svelte.d.ts'],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    const result = await runTsc(tsconfigPath, starterDir);
    assert.equal(
      result.ok,
      true,
      `valid rollup-plugin-svelte options must typecheck under NodeNext with the starter shim:\n${result.output}`,
    );
    assert.equal(
      result.output.includes('TS2353'),
      false,
      `the shim must not reject documented plugin options as excess properties:\n${result.output}`,
    );
  } finally {
    await rm(starterDir, { recursive: true, force: true });
  }
});

test('item 20a control: the pre-fix narrow shim rejects the same valid options with TS2353', async () => {
  const controlDir = path.resolve('.tmp-facetheory-svelte-starter-options-control');
  await rm(controlDir, { recursive: true, force: true });
  await mkdir(controlDir, { recursive: true });
  try {
    const starter = renderSvelteStarter();
    const packageJson = starter.find((file) => file.path === 'package.json');
    assert.notEqual(
      packageJson,
      undefined,
      'the Svelte starter must render a package.json so the probe resolves as ESM like the starter',
    );
    await writeFile(
      path.join(controlDir, 'package.json'),
      packageJson?.content ?? '',
      'utf8',
    );
    await writeFile(
      path.join(controlDir, 'svelte-narrow.d.ts'),
      PRE_FIX_NARROW_SHIM,
      'utf8',
    );
    await writeFile(
      path.join(controlDir, 'plugin-options-probe.ts'),
      PLUGIN_OPTIONS_PROBE,
      'utf8',
    );
    const tsconfigPath = path.join(controlDir, 'tsconfig.json');
    await writeFile(
      tsconfigPath,
      `${JSON.stringify(
        {
          ...NODENEXT_TSCONFIG,
          files: ['plugin-options-probe.ts', 'svelte-narrow.d.ts'],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    const result = await runTsc(tsconfigPath, controlDir);
    assert.equal(
      result.ok,
      false,
      'the planted control (pre-fix narrow shim) must fail to typecheck the documented options',
    );
    assert.ok(
      result.output.includes('TS2353'),
      `the control must fail with TS2353 (excess property), got:\n${result.output}`,
    );
    assert.ok(
      result.output.includes('include'),
      `the control must name 'include' as the rejected option, got:\n${result.output}`,
    );
  } finally {
    await rm(controlDir, { recursive: true, force: true });
  }
});
