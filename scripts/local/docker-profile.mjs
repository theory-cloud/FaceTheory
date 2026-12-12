#!/usr/bin/env node
// Print the container daemon selection the pinned `apptheory-local` makes, for
// callers that are not the Node harness -- notably the shell collector in
// scripts/evidence/collect-in-container.sh.
//
// There is exactly one implementation of the selection rule (the released
// runner's `docker-profile` command) and exactly one place that applies it to a
// child environment (dockerChildEnv in ./lib/runtime.mjs). This file only makes
// that answer available to a shell, and it prints nothing else on stdout so a
// caller can consume it directly.
//
// Selection is per command, never global: nothing here runs `docker context
// use`, `colima start` or `colima stop`, so the host's ~/.docker/config.json
// and every colima profile are left exactly as they were.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureApptheoryLocal } from './lib/apptheory.mjs';
import { DOCKER_SELECTION_VARIABLES, loadDockerProfile } from './lib/runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MANIFEST_PATH = 'scripts/local/examples-local.json';
const FORMATS = new Set(['json', 'endpoint', 'env', 'describe']);

function usage() {
  console.log(`FaceTheory container daemon selection

Usage:
  node scripts/local/docker-profile.mjs [--format json|endpoint|env|describe] [--arch <arch>]

The selection is made by the released apptheory-local runner the manifest pins.
  json      the full selection document (default)
  endpoint  just the selected daemon endpoint
  env       shell assignments that export the selection and unset the stale
            steering variables, for a caller that sources or evals them
  describe  one human-readable line

Nothing here changes global state: no docker context is switched, no colima
profile is started or stopped.`);
}

function parseArgs(argv) {
  const options = { format: 'json', arch: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--format': {
        const value = argv[(index += 1)];
        if (!FORMATS.has(value)) throw new Error(`unknown --format: ${String(value)}`);
        options.format = value;
        break;
      }
      case '--arch':
        options.arch = argv[(index += 1)];
        if (!options.arch) throw new Error('--arch requires a value');
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

// Single-quote for POSIX shells: the only character that needs escaping inside
// single quotes is the single quote itself.
function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const manifest = JSON.parse(await readFile(path.join(ROOT, MANIFEST_PATH), 'utf8'));
  const runner = await ensureApptheoryLocal(ROOT, manifest);
  const profile = loadDockerProfile(runner.binary, { arch: options.arch });

  switch (options.format) {
    case 'endpoint':
      console.log(profile.endpoint);
      break;
    case 'env': {
      // `env` is deliberately the same shape the runner prints, so a caller that
      // already understands `apptheory-local docker-profile --format env` can
      // read it here too. DOCKER_HOST is exported, not assigned: a plain
      // assignment would not reach a child process.
      //
      // The leading line is a shell comment, which is a no-op for a caller that
      // evaluates this output, so the endpoint, architecture, mode and source
      // travel with the selection instead of being logged from a second call
      // that could disagree with it.
      //
      // The endpoint is read from the selection document and printed directly.
      // Deriving it through `dockerChildEnv(profile, {})` produced the same
      // string - that helper sets DOCKER_HOST to exactly `profile.endpoint` -
      // but the default parameter of that helper is the process environment, so
      // the emitted line read as a pass-through of ambient values rather than as
      // the selection this command just made.
      console.log(
        `# container daemon: ${profile.endpoint} (server ${profile.serverArch}, required ${profile.requiredArch}, mode ${profile.mode}, source ${profile.source})`,
      );
      console.log(`export DOCKER_HOST=${shellQuote(profile.endpoint)}`);
      console.log(`unset ${DOCKER_SELECTION_VARIABLES.join(' ')}`);
      break;
    }
    case 'describe':
      console.log(
        `${profile.endpoint} (server ${profile.serverArch}, required ${profile.requiredArch}, mode ${profile.mode}, source ${profile.source})`,
      );
      break;
    default:
      console.log(JSON.stringify(profile));
  }
}

main().catch((error) => {
  console.error(`docker-profile: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
