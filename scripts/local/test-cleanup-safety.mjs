#!/usr/bin/env node
// Cleanup-safety self-test for the local examples harness.
//
// The harness derives its cache root from `XDG_CACHE_HOME` and recursively
// deletes `<cache root>/logs-<checkout>` during teardown. Two failure classes
// are pinned here, both of them host-destroying when unguarded:
//
//   1. an empty or relative `XDG_CACHE_HOME` making every derived path resolve
//      against the process working directory, so a recursive teardown deletes
//      unowned state where the harness happens to run; and
//   2. a removal helper that deletes a target it does not own - outside the
//      owned root, the root itself, a symlink, the home directory, or the
//      working directory.
//
// Host-safety rule for this file: it never hands the real home directory, the
// real checkout or `/` to a deleting helper. `HOME`, `XDG_CACHE_HOME` and the
// working directory are redirected into a per-case temporary sandbox, and a
// sentinel written outside every intended deletion root proves the containment.

import assert from "node:assert/strict";
import test from "node:test";

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  RunError,
  assertRemovalTarget,
  cacheRoot,
  checkoutId,
  logDirectory,
  removeOwnedFile,
  removeOwnedTree,
  stateFile,
  stopRecordedProcesses,
} from "./lib/runtime.mjs";

const SENTINEL = "outside every intended deletion root\n";

function makeSandbox() {
  const root = mkdtempSync(
    path.join(os.tmpdir(), "facetheory-cleanup-safety-"),
  );
  const sandbox = {
    root,
    cache: path.join(root, "cache"),
    home: path.join(root, "home"),
    work: path.join(root, "work"),
    checkout: path.join(root, "checkout"),
    sentinel: path.join(root, "sentinel.txt"),
  };
  for (const dir of [
    sandbox.cache,
    sandbox.home,
    sandbox.work,
    sandbox.checkout,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(sandbox.sentinel, SENTINEL);
  return sandbox;
}

async function withSandbox(runTest) {
  const sandbox = makeSandbox();
  const previous = {
    home: process.env.HOME,
    cache: process.env.XDG_CACHE_HOME,
    cwd: process.cwd(),
  };
  process.env.HOME = sandbox.home;
  delete process.env.XDG_CACHE_HOME;
  try {
    await runTest(sandbox);
  } finally {
    process.chdir(previous.cwd);
    if (previous.home === undefined) delete process.env.HOME;
    else process.env.HOME = previous.home;
    if (previous.cache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = previous.cache;
    rmSync(sandbox.root, { recursive: true, force: true });
  }
}

function assertSentinelIntact(sandbox) {
  assert.equal(readFileSync(sandbox.sentinel, "utf8"), SENTINEL);
}

function expectRunError(run, expected) {
  assert.throws(run, (error) => {
    assert.ok(
      error instanceof RunError,
      `expected RunError, received ${String(error)}`,
    );
    assert.match(error.message, expected);
    return true;
  });
}

test("cleanup safety: an unset cache home falls back to the documented default", async () => {
  await withSandbox(async (sandbox) => {
    assert.equal(
      cacheRoot(),
      path.join(sandbox.home, ".cache", "facetheory-examples-local"),
    );
    assert.ok(path.isAbsolute(cacheRoot()));
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: a blank cache home never resolves against the working directory", async () => {
  await withSandbox(async (sandbox) => {
    process.chdir(sandbox.work);
    for (const blank of ["", "   "]) {
      process.env.XDG_CACHE_HOME = blank;
      const root = cacheRoot();
      assert.ok(
        path.isAbsolute(root),
        `cache root is absolute for ${JSON.stringify(blank)}`,
      );
      assert.notEqual(root, path.resolve("facetheory-examples-local"));
      assert.equal(
        root,
        path.join(
          path.resolve(sandbox.home, ".cache"),
          "facetheory-examples-local",
        ),
      );
    }
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: a relative cache home is refused instead of resolved", async () => {
  await withSandbox(async (sandbox) => {
    for (const relative of ["relative-cache", "./cache", "../cache"]) {
      process.env.XDG_CACHE_HOME = relative;
      expectRunError(
        () => cacheRoot(),
        /XDG_CACHE_HOME must be an absolute path/,
      );
    }
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: teardown leaves working-directory state alone", async () => {
  await withSandbox(async (sandbox) => {
    // The canary sits where the pre-fix cache root resolved: <cwd>/facetheory-examples-local.
    const id = checkoutId(sandbox.checkout);
    const strayRoot = path.join(sandbox.work, "facetheory-examples-local");
    const strayLogs = path.join(strayRoot, `logs-${id}`);
    mkdirSync(strayLogs, { recursive: true });
    writeFileSync(path.join(strayLogs, "run.log"), "unowned state\n");
    const strayState = path.join(strayRoot, `state-${id}.json`);
    writeFileSync(strayState, "{}\n");

    process.chdir(sandbox.work);
    process.env.XDG_CACHE_HOME = "";
    await stopRecordedProcesses(sandbox.checkout);

    assert.ok(
      existsSync(path.join(strayLogs, "run.log")),
      "unowned log state was deleted",
    );
    assert.ok(existsSync(strayState), "unowned state file was deleted");
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: teardown deletes the owned cache state it created", async () => {
  await withSandbox(async (sandbox) => {
    process.env.XDG_CACHE_HOME = sandbox.cache;
    mkdirSync(logDirectory(sandbox.checkout), { recursive: true });
    writeFileSync(
      path.join(logDirectory(sandbox.checkout), "run.log"),
      "owned state\n",
    );
    writeFileSync(stateFile(sandbox.checkout), "{}\n");

    await stopRecordedProcesses(sandbox.checkout);

    assert.equal(existsSync(logDirectory(sandbox.checkout)), false);
    assert.equal(existsSync(stateFile(sandbox.checkout)), false);
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: a removal target outside the owned root is refused", async () => {
  await withSandbox(async (sandbox) => {
    const ownedRoot = sandbox.cache;
    const outside = path.join(sandbox.root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "survivor.txt"), "outside state\n");

    expectRunError(
      () => removeOwnedTree(outside, ownedRoot),
      /is not a strict descendant of/,
    );
    expectRunError(
      () => removeOwnedTree(ownedRoot, ownedRoot),
      /must not be the owned root itself/,
    );
    expectRunError(
      () => removeOwnedTree(`../${path.basename(outside)}`, ownedRoot),
      /is not absolute/,
    );
    expectRunError(() => removeOwnedTree("", ownedRoot), /is empty/);

    assert.equal(
      readFileSync(path.join(outside, "survivor.txt"), "utf8"),
      "outside state\n",
    );
    assert.ok(existsSync(ownedRoot), "the owned root was deleted");
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: a symlinked removal target is refused and its target survives", async () => {
  await withSandbox(async (sandbox) => {
    const victim = path.join(sandbox.root, "victim");
    mkdirSync(victim, { recursive: true });
    writeFileSync(path.join(victim, "survivor.txt"), "victim state\n");
    const link = path.join(sandbox.cache, "link");
    symlinkSync(victim, link, "dir");

    expectRunError(() => removeOwnedTree(link, sandbox.cache), /is a symlink/);

    assert.equal(
      readFileSync(path.join(victim, "survivor.txt"), "utf8"),
      "victim state\n",
    );
    assert.ok(lstatSync(link).isSymbolicLink());
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: the redirected home and the working directory are protected targets", async () => {
  await withSandbox(async (sandbox) => {
    process.chdir(sandbox.work);
    expectRunError(
      () => assertRemovalTarget(sandbox.work, sandbox.root),
      /resolves to a protected path/,
    );
    expectRunError(
      () => assertRemovalTarget(sandbox.home, sandbox.root),
      /resolves to a protected path/,
    );
    assertSentinelIntact(sandbox);
  });
});

test("cleanup safety: an owned removal still deletes what it owns", async () => {
  await withSandbox(async (sandbox) => {
    const owned = path.join(sandbox.cache, "logs-owned");
    mkdirSync(owned, { recursive: true });
    writeFileSync(path.join(owned, "run.log"), "owned state\n");
    const ownedFile = path.join(sandbox.cache, "lock-owned");
    writeFileSync(ownedFile, "{}\n");

    removeOwnedTree(owned, sandbox.cache);
    removeOwnedFile(ownedFile, sandbox.cache);
    // A force removal of an already-absent owned path stays idempotent.
    removeOwnedFile(ownedFile, sandbox.cache);

    assert.equal(existsSync(owned), false);
    assert.equal(existsSync(ownedFile), false);
    assertSentinelIntact(sandbox);
  });
});
