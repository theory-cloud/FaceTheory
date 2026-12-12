#!/usr/bin/env node
// Unit tests for the per-command container daemon selection.
//
// What is pinned here is the rule, not the host: which daemon a proof runs on is
// decided once, by the released `apptheory-local docker-profile` the manifest
// pins, and applied to the child environment of every docker and
// apptheory-local process as an *exported* DOCKER_HOST with DOCKER_CONTEXT,
// DOCKER_TLS_VERIFY and DOCKER_CERT_PATH removed.
//
// The failure modes these cases exist for are the ones that make a proof claim
// an architecture it never ran on:
//
//   1. an ambient DOCKER_CONTEXT (or a currentContext in DOCKER_CONFIG) that
//      steers docker somewhere other than the selected endpoint;
//   2. a stale DOCKER_TLS_VERIFY / DOCKER_CERT_PATH left behind by a different
//      workload, which makes a child docker fail against a unix socket; and
//   3. a caller that assumes selection happened instead of proving it, so the
//      first docker command runs against whatever the host happens to have.
//
// Host-safety rule for this file: nothing here touches a real daemon. The
// "runner" is a local script that prints a fixture document, and the assertions
// are about the environment objects handed to children.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DOCKER_SELECTION_VARIABLES,
  describeDockerProfile,
  dockerChildEnv,
  dockerEnv,
  loadDockerProfile,
  parseDockerProfile,
  runnerChildEnv,
  selectDockerProfile,
} from './lib/runtime.mjs';

const PROFILE = {
  schema: 'apptheory_local_docker_profile.v1',
  hostArch: 'arm64',
  requiredArch: 'arm64',
  mode: 'discovered',
  source: 'context',
  endpoint: 'unix:///run/user/501/selected-arm64.sock',
  serverArch: 'arm64',
};

function profileDocument(overrides = {}) {
  return JSON.stringify({ ...PROFILE, ...overrides });
}

// A hostile ambient environment: steered at a different daemon by DOCKER_CONTEXT
// and by a DOCKER_CONFIG whose currentContext names that daemon, plus stale TLS
// state pointing at a path that does not exist.
const HOSTILE_ENV = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/proof',
  DOCKER_CONTEXT: 'colima-ck-amd64-evidence',
  DOCKER_CONFIG: '/scratch/docker-config-steered-at-amd64',
  DOCKER_TLS_VERIFY: '1',
  DOCKER_CERT_PATH: '/nonexistent',
};

test('the child environment names the selected daemon and drops every steering variable', () => {
  const profile = parseDockerProfile(profileDocument());
  const env = dockerChildEnv(profile, HOSTILE_ENV);

  assert.equal(env.DOCKER_HOST, PROFILE.endpoint);
  for (const name of DOCKER_SELECTION_VARIABLES) {
    assert.equal(
      Object.hasOwn(env, name),
      false,
      `${name} must be removed from the child environment, not inherited`,
    );
  }
  // Nothing unrelated is dropped: the child still gets the base environment
  // minus the three variables that would override the selection.
  assert.equal(env.PATH, HOSTILE_ENV.PATH);
  assert.equal(env.HOME, HOSTILE_ENV.HOME);
});

test('an inherited DOCKER_CONTEXT cannot survive into a docker or apptheory-local child', () => {
  const profile = parseDockerProfile(profileDocument());
  const env = dockerChildEnv(profile, { ...HOSTILE_ENV, DOCKER_CONTEXT: 'colima-amd64' });
  assert.equal(env.DOCKER_CONTEXT, undefined);
  assert.equal(env.DOCKER_HOST, PROFILE.endpoint);
});

test('a stale DOCKER_TLS_VERIFY and DOCKER_CERT_PATH do not reach the child', () => {
  const profile = parseDockerProfile(profileDocument());
  const env = dockerChildEnv(profile, {
    ...HOSTILE_ENV,
    DOCKER_TLS_VERIFY: '1',
    DOCKER_CERT_PATH: '/nonexistent',
  });
  assert.equal(env.DOCKER_TLS_VERIFY, undefined);
  assert.equal(env.DOCKER_CERT_PATH, undefined);
});

test('DOCKER_CONFIG is left alone, because the selection no longer depends on it', () => {
  // DOCKER_CONFIG is deliberately NOT removed: it also carries registry
  // credentials, and the selected endpoint is named explicitly, so a steered
  // currentContext inside it can no longer redirect a command.
  const profile = parseDockerProfile(profileDocument());
  const env = dockerChildEnv(profile, HOSTILE_ENV);
  assert.equal(env.DOCKER_CONFIG, HOSTILE_ENV.DOCKER_CONFIG);
  assert.equal(env.DOCKER_HOST, PROFILE.endpoint);
});

test('dockerEnv refuses to guess when no selection has been made', () => {
  // A fresh module selection state is simulated by clearing it through the
  // public setter; reading dockerEnv without a selection must throw rather than
  // fall through to whatever the host has current.
  const previous = dockerEnv;
  selectDockerProfile(null);
  assert.throws(() => previous(), /selection has not been made/);
  // Restore a selection so later cases in this file start from a known state.
  selectDockerProfile(parseDockerProfile(profileDocument()));
});

test('a document with no endpoint is refused, not defaulted', () => {
  assert.throws(
    () => parseDockerProfile(profileDocument({ endpoint: '' })),
    /selected no usable endpoint/,
  );
  assert.throws(
    () => parseDockerProfile(profileDocument({ endpoint: 'SomeSocket' })),
    /selected no usable endpoint/,
  );
});

test('a document whose daemon serves a different architecture than required is refused', () => {
  assert.throws(
    () => parseDockerProfile(profileDocument({ serverArch: 'amd64' })),
    /serving AMD64|serves amd64|selected .* serving amd64/,
  );
});

test('a document from a different schema is refused', () => {
  assert.throws(
    () => parseDockerProfile(profileDocument({ schema: 'apptheory_local_docker_profile.v0' })),
    /requires apptheory_local_docker_profile\.v1/,
  );
});

test('a document that does not state its architecture or mode is refused', () => {
  for (const field of ['hostArch', 'requiredArch', 'serverArch', 'mode', 'source']) {
    assert.throws(
      () => parseDockerProfile(profileDocument({ [field]: '' })),
      new RegExp(`printed no ${field}`),
      `${field} must be required`,
    );
  }
});

test('non-JSON output is refused with the parse error, not silently ignored', () => {
  assert.throws(() => parseDockerProfile('not json'), /did not print JSON/);
});

test('loadDockerProfile asks the runner for json and passes --arch through', () => {
  const calls = [];
  const run = (binary, args) => {
    calls.push({ binary, args });
    return { status: 0, stdout: profileDocument(), stderr: '' };
  };
  const profile = loadDockerProfile('/cache/apptheory-local', { arch: 'arm64', run });
  assert.deepEqual(calls, [
    {
      binary: '/cache/apptheory-local',
      args: ['docker-profile', '--arch', 'arm64', '--format', 'json'],
    },
  ]);
  assert.equal(profile.endpoint, PROFILE.endpoint);
});

test('loadDockerProfile refuses a failed selection instead of continuing unselected', () => {
  const run = () => ({
    status: 1,
    stdout: '',
    stderr:
      'apptheory-local: refuse to select a container daemon: the DOCKER_CONTEXT selection serves amd64, but this proof needs arm64',
  });
  assert.throws(() => loadDockerProfile('/cache/apptheory-local', { run }), /refuse to select/);
});

test('the description names endpoint, architecture, mode and source', () => {
  const described = describeDockerProfile(parseDockerProfile(profileDocument()));
  assert.match(described, new RegExp(PROFILE.endpoint.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(described, /server arm64/);
  assert.match(described, /required arm64/);
  assert.match(described, /mode discovered/);
  assert.match(described, /source context/);
});

test('a selection is applied identically for every base environment it is given', () => {
  const profile = parseDockerProfile(profileDocument());
  selectDockerProfile(profile);
  for (const base of [
    HOSTILE_ENV,
    { ...HOSTILE_ENV, DOCKER_CONTEXT: undefined },
    { PATH: '/usr/bin' },
    {},
  ]) {
    const env = dockerEnv(base);
    assert.equal(env.DOCKER_HOST, PROFILE.endpoint);
    for (const name of DOCKER_SELECTION_VARIABLES) {
      assert.equal(Object.hasOwn(env, name), false);
    }
  }
});

test('an apptheory-local child inherits no daemon steering at all', () => {
  // The runner selects per command, because the architecture depends on what it
  // is about to run: the evidence profiles are linux/arm64 while the official
  // Lambda Node images are linux/amd64. Handing it the arm64 evidence endpoint
  // made it refuse ("serves arm64, but this proof needs amd64"), so the harness
  // removes every steering variable including DOCKER_HOST and lets the runner
  // decide. What must never happen is an inherited value deciding for it.
  const env = runnerChildEnv({
    ...HOSTILE_ENV,
    DOCKER_HOST: 'unix:///run/user/501/inherited.sock',
  });
  assert.equal(Object.hasOwn(env, 'DOCKER_HOST'), false);
  for (const name of DOCKER_SELECTION_VARIABLES) {
    assert.equal(Object.hasOwn(env, name), false);
  }
  // The rest of the environment is untouched: this is a scrub, not a rebuild.
  assert.equal(env.PATH, HOSTILE_ENV.PATH);
  assert.equal(env.DOCKER_CONFIG, HOSTILE_ENV.DOCKER_CONFIG);
});

test('the harness never mutates the host docker configuration', () => {
  // A structural control: the selection layer and every caller of it must not
  // contain a context switch or a colima lifecycle command. This is asserted
  // against the source, because the mistake is a line somebody adds later.
  //
  // Comment lines are stripped first: the rule is about code that runs, and the
  // documentation that explains the rule names the commands it forbids.
  const scriptsRoot = path.resolve(import.meta.dirname, '..');
  const forbidden = [
    /docker\s+context\s+use/,
    /colima\s+start/,
    /colima\s+stop/,
    /(['"])context\1\s*,\s*(['"])use\2/,
  ];
  const offenders = [];
  // Directory entries carry their own type, so nothing here stats a path and then
  // opens it: the check and the read are the same entry, and a name swapped
  // between them cannot be read as a different kind of file than the one judged.
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '__pycache__') continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(sh|mjs|js)$/.test(entry.name)) continue;
      const code = readFileSync(full, 'utf8')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#'));
        })
        .join('\n');
      for (const pattern of forbidden) {
        if (pattern.test(code)) offenders.push(`${path.relative(scriptsRoot, full)}: ${pattern}`);
      }
    }
  };
  walk(scriptsRoot);
  assert.deepEqual(offenders, [], 'no script may switch docker context or start/stop colima');
});
