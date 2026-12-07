import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { buildSsgSite, SsgUnsafeOutDirError } from '../../src/ssg.js';
import { runSsgCli } from '../../src/ssg-cli.js';
import type { FaceModule } from '../../src/types.js';

/**
 * `buildSsgSite({ clean: true })` recursively deletes its output directory, so
 * every refusal below has to hold before a single byte is removed. These cases
 * are the failing-first proof for that guard.
 *
 * Host-safety rule for this file: it never hands the real home directory, the
 * real checkout, or `/` to the builder. `HOME` is redirected into a per-case
 * sandbox and the working directory is entered inside that sandbox, so a
 * regression in the guard damages disposable state instead of the host. A
 * sentinel written outside every intended deletion root proves the containment.
 */

const faces: FaceModule[] = [
  {
    route: '/',
    mode: 'ssg',
    render: () => ({ html: '<main>sandbox home</main>' }),
  },
];

interface Sandbox {
  root: string;
  home: string;
  work: string;
  sentinel: string;
}

async function withSandbox(
  runTest: (sandbox: Sandbox) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'facetheory-ssg-outdir-'));
  const sandbox: Sandbox = {
    root,
    home: path.resolve(root, 'home'),
    work: path.resolve(root, 'work'),
    sentinel: path.resolve(root, 'sentinel.txt'),
  };
  await mkdir(sandbox.home, { recursive: true });
  await mkdir(sandbox.work, { recursive: true });
  await writeFile(sandbox.sentinel, 'outside every intended deletion root\n');

  const previousHome = process.env.HOME;
  const previousCwd = process.cwd();
  process.env.HOME = sandbox.home;

  try {
    await runTest(sandbox);
  } finally {
    process.chdir(previousCwd);
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    await rm(root, { recursive: true, force: true });
  }
}

async function assertSentinelIntact(sandbox: Sandbox): Promise<void> {
  assert.equal(
    await readFile(sandbox.sentinel, 'utf8'),
    'outside every intended deletion root\n',
  );
}

async function expectRefusal(
  outDir: string,
  expectedReason: RegExp,
): Promise<void> {
  await assert.rejects(
    () => buildSsgSite({ faces, outDir }),
    (error: unknown) => {
      assert.ok(
        error instanceof SsgUnsafeOutDirError,
        `expected SsgUnsafeOutDirError, received ${String(error)}`,
      );
      assert.match(error.message, /refusing to clean the SSG output directory/);
      assert.match(error.message, expectedReason);
      assert.ok(
        error.message.includes(JSON.stringify(outDir)),
        'the refusal names the refused output directory',
      );
      return true;
    },
  );
}

test('ssg outDir safety: an empty output directory is refused', async () => {
  await withSandbox(async (sandbox) => {
    await expectRefusal('', /output directory is empty/);
    await expectRefusal('   ', /output directory is empty/);
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: the redirected home directory is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    const marker = path.resolve(sandbox.home, 'survivor.txt');
    await writeFile(marker, 'home state\n');

    await expectRefusal(
      sandbox.home,
      /home directory cannot be an SSG output directory/,
    );

    assert.equal(await readFile(marker, 'utf8'), 'home state\n');
    assert.ok((await lstat(sandbox.home)).isDirectory());
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: the working directory is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    const marker = path.resolve(sandbox.work, 'survivor.txt');
    await writeFile(marker, 'work state\n');
    process.chdir(sandbox.work);

    await expectRefusal(
      sandbox.work,
      /process working directory cannot be an SSG output directory/,
    );
    await expectRefusal(
      '.',
      /process working directory cannot be an SSG output directory/,
    );

    assert.equal(await readFile(marker, 'utf8'), 'work state\n');
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: an ancestor of the working directory is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    const marker = path.resolve(sandbox.root, 'survivor.txt');
    await writeFile(marker, 'root state\n');
    process.chdir(sandbox.work);

    await expectRefusal(
      sandbox.root,
      /ancestor of the process working directory cannot be an SSG output directory/,
    );
    await expectRefusal(
      path.resolve(sandbox.work, '..'),
      /ancestor of the process working directory cannot be an SSG output directory/,
    );

    assert.equal(await readFile(marker, 'utf8'), 'root state\n');
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a symlinked output directory is refused and its target survives', async () => {
  await withSandbox(async (sandbox) => {
    const victim = path.resolve(sandbox.root, 'victim');
    const link = path.resolve(sandbox.root, 'link-out');
    await mkdir(victim, { recursive: true });
    await writeFile(path.resolve(victim, 'survivor.txt'), 'victim state\n');
    await symlink(victim, link, 'dir');

    await expectRefusal(link, /symlinked output directory is ambiguous/);

    assert.equal(
      await readFile(path.resolve(victim, 'survivor.txt'), 'utf8'),
      'victim state\n',
    );
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: an existing non-directory is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    const file = path.resolve(sandbox.root, 'not-a-directory');
    await writeFile(file, 'file state\n');

    await expectRefusal(file, /the output path exists and is not a directory/);

    assert.equal(await readFile(file, 'utf8'), 'file state\n');
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a Git checkout root is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    const checkoutRoot = path.resolve(sandbox.root, 'checkout');
    await mkdir(checkoutRoot, { recursive: true });
    await writeFile(path.resolve(checkoutRoot, '.git'), 'gitdir: elsewhere\n');
    await writeFile(
      path.resolve(checkoutRoot, 'survivor.txt'),
      'checkout state\n',
    );

    await expectRefusal(
      checkoutRoot,
      /Git checkout root cannot be an SSG output directory/,
    );

    assert.equal(
      await readFile(path.resolve(checkoutRoot, 'survivor.txt'), 'utf8'),
      'checkout state\n',
    );
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a directory that contains the home is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    // The home directory sits below a candidate that is not an ancestor of the
    // working directory, so only containment can catch it: deleting the
    // candidate would delete the operator's home without ever naming it.
    const hive = path.resolve(sandbox.root, 'hive');
    const hiveHome = path.resolve(hive, 'home');
    await mkdir(hiveHome, { recursive: true });
    const marker = path.resolve(hiveHome, 'survivor.txt');
    await writeFile(marker, 'home state\n');
    await writeFile(path.resolve(hive, 'other.txt'), 'sibling state\n');
    process.env.HOME = hiveHome;
    process.chdir(sandbox.work);

    await expectRefusal(
      hive,
      /the output directory contains the home directory/,
    );

    assert.equal(await readFile(marker, 'utf8'), 'home state\n');
    assert.equal(
      await readFile(path.resolve(hive, 'other.txt'), 'utf8'),
      'sibling state\n',
    );
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a directory that contains a Git checkout is refused before deletion', async () => {
  await withSandbox(async (sandbox) => {
    const workspace = path.resolve(sandbox.root, 'workspace');
    const nestedCheckout = path.resolve(workspace, 'nested-repo');
    await mkdir(nestedCheckout, { recursive: true });
    await writeFile(
      path.resolve(nestedCheckout, '.git'),
      'gitdir: elsewhere\n',
    );
    await writeFile(
      path.resolve(nestedCheckout, 'survivor.txt'),
      'nested checkout state\n',
    );
    await writeFile(path.resolve(workspace, 'other.txt'), 'workspace state\n');
    process.chdir(sandbox.work);

    await expectRefusal(
      workspace,
      /the output directory contains a Git checkout: .*nested-repo/,
    );

    assert.equal(
      await readFile(path.resolve(nestedCheckout, 'survivor.txt'), 'utf8'),
      'nested checkout state\n',
    );
    assert.equal(
      await readFile(path.resolve(workspace, 'other.txt'), 'utf8'),
      'workspace state\n',
    );
    assert.ok((await lstat(nestedCheckout)).isDirectory());
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a directory that contains the enclosing checkout is refused', async () => {
  await withSandbox(async (sandbox) => {
    const repos = path.resolve(sandbox.root, 'repos');
    const checkoutRoot = path.resolve(repos, 'app');
    const checkoutWork = path.resolve(checkoutRoot, 'ts');
    await mkdir(checkoutWork, { recursive: true });
    await mkdir(path.resolve(checkoutRoot, '.git'), { recursive: true });
    await writeFile(
      path.resolve(checkoutRoot, 'survivor.txt'),
      'checkout state\n',
    );
    process.chdir(checkoutWork);

    await expectRefusal(
      checkoutRoot,
      /ancestor of the process working directory cannot be an SSG output directory|Git checkout root cannot be an SSG output directory/,
    );
    assert.equal(
      await readFile(path.resolve(checkoutRoot, 'survivor.txt'), 'utf8'),
      'checkout state\n',
    );

    // The parent of the enclosing checkout is only reachable when the working
    // directory is outside it, where containment plus the nested scan refuse it.
    process.chdir(sandbox.work);
    await expectRefusal(repos, /the output directory contains a Git checkout/);
    assert.equal(
      await readFile(path.resolve(checkoutRoot, 'survivor.txt'), 'utf8'),
      'checkout state\n',
    );
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: an empty configured home is refused instead of collapsing into the working directory', async () => {
  await withSandbox(async (sandbox) => {
    const outDir = path.resolve(sandbox.work, 'out');
    const stale = path.resolve(outDir, 'stale.txt');
    await mkdir(outDir, { recursive: true });
    await writeFile(stale, 'stale build output\n');
    process.chdir(sandbox.work);

    // `HOME=` is not the same environment as an unset `HOME`: `os.homedir()`
    // returns the empty value verbatim, and resolving it produced the working
    // directory, so the home comparisons protected nothing. The build refuses
    // instead of deleting a destination it cannot prove is bounded.
    process.env.HOME = '';
    try {
      await expectRefusal(
        outDir,
        /the home directory could not be resolved, so the output directory cannot be proven safe/,
      );
      assert.equal(await readFile(stale, 'utf8'), 'stale build output\n');
      assert.ok((await lstat(outDir)).isDirectory());
    } finally {
      process.env.HOME = sandbox.home;
    }

    // A usable home restores the ordinary bounded build, and an unset `HOME` is
    // not the ambiguous case: the platform still reports the account home.
    assert.equal((await buildSsgSite({ faces, outDir })).pages.length, 1);
    await assert.rejects(() => lstat(stale), /ENOENT/);

    delete process.env.HOME;
    try {
      assert.equal((await buildSsgSite({ faces, outDir })).pages.length, 1);
    } finally {
      process.env.HOME = sandbox.home;
    }
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: an uninspectable output path is refused instead of reading as absent', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('a mode-0 directory does not deny access to root');
    return;
  }
  await withSandbox(async (sandbox) => {
    const locked = path.resolve(sandbox.root, 'locked');
    const outDir = path.resolve(locked, 'out');
    const stale = path.resolve(outDir, 'stale.txt');
    await mkdir(outDir, { recursive: true });
    await writeFile(stale, 'stale build output\n');
    process.chdir(sandbox.work);

    // `.git` cannot be inspected below a directory the process may not search.
    // That is not evidence of "no checkout here": every `lstat` failure that is
    // not `ENOENT`/`ENOTDIR` refuses the build instead of being read as absence.
    // The enclosing-checkout walk uses the same probe for the ancestors of the
    // working directory; that branch is not constructible from a live working
    // directory, because a directory the process cannot search cannot be its
    // working directory either.
    await chmod(locked, 0o000);
    try {
      await expectRefusal(
        outDir,
        /the output directory could not be inspected for Git checkouts/,
      );
    } finally {
      await chmod(locked, 0o700);
    }

    assert.equal(await readFile(stale, 'utf8'), 'stale build output\n');
    assert.ok((await lstat(outDir)).isDirectory());
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a relative bounded output directory still cleans and builds', async () => {
  await withSandbox(async (sandbox) => {
    await mkdir(sandbox.work, { recursive: true });
    process.chdir(sandbox.work);
    const stale = path.resolve(sandbox.work, 'dist-static', 'stale.txt');
    await mkdir(path.dirname(stale), { recursive: true });
    await writeFile(stale, 'stale build output\n');

    const result = await buildSsgSite({ faces, outDir: './dist-static' });

    assert.equal(result.pages.length, 1);
    await assert.rejects(() => lstat(stale), /ENOENT/);
    assert.match(
      await readFile(
        path.resolve(sandbox.work, 'dist-static', 'index.html'),
        'utf8',
      ),
      /sandbox home/,
    );
    await assertSentinelIntact(sandbox);
  });
});

test('ssg outDir safety: a bounded output directory still cleans and builds', async () => {
  await withSandbox(async (sandbox) => {
    const outDir = path.resolve(sandbox.work, 'out');
    const stale = path.resolve(outDir, 'stale.txt');
    await mkdir(outDir, { recursive: true });
    await writeFile(stale, 'stale build output\n');

    const result = await buildSsgSite({ faces, outDir });

    assert.equal(result.pages.length, 1);
    await assert.rejects(() => lstat(stale), /ENOENT/);
    assert.match(
      await readFile(path.resolve(outDir, 'index.html'), 'utf8'),
      /sandbox home/,
    );
    await assertSentinelIntact(sandbox);
  });
});

test('ssg cli: an unsafe --out is refused without deleting the target', async () => {
  await withSandbox(async (sandbox) => {
    const entryPath = path.resolve(sandbox.root, 'ssg-config.mjs');
    const marker = path.resolve(sandbox.home, 'survivor.txt');
    await writeFile(marker, 'home state\n');
    await writeFile(
      entryPath,
      [
        'export const faces = [',
        '  { route: "/", mode: "ssg", render: () => ({ html: "<main>ok</main>" }) },',
        '];',
        '',
      ].join('\n'),
    );

    const originalError = console.error;
    try {
      console.error = () => undefined;
      assert.equal(
        await runSsgCli(['--entry', entryPath, '--out', sandbox.home]),
        1,
      );
    } finally {
      console.error = originalError;
    }

    assert.equal(await readFile(marker, 'utf8'), 'home state\n');
    await assertSentinelIntact(sandbox);
  });
});
