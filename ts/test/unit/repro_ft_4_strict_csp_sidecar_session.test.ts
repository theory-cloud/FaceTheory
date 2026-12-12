// repro_FT-4 — the strict-CSP hydration sidecar must be bound to the session
// that rendered the document.
//
// A signed sidecar URL is a bearer credential: before this fix a second,
// cookieless client could replay it and receive the render payload as 200 JSON,
// and the examples shipped a literal in-tree signing secret. The transport now
// establishes a per-visitor session cookie, the request variant binds the token
// to it, and a replay without that cookie is a variant mismatch (404).
//
// This is the failing-first record for FT-4 on the React example; the Vue and
// Svelte examples are asserted to use the same shared transport by the source
// checks below and are exercised end to end by their own tests and by the local
// examples harness.

import assert from 'node:assert/strict';
import test from 'node:test';

import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { JSDOM } from 'jsdom';

import type { ViteManifest } from '@theory-cloud/facetheory';

import {
  EXAMPLE_HYDRATION_SESSION_COOKIE,
  handleWithExampleHydrationSession,
} from '../../examples/example-hydration-session.js';

const execFileAsync = promisify(execFile);

const EXAMPLE_ROOT = 'examples/vite-strict-csp-react';

function decodeBody(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

function hydrationHref(html: string): string {
  const dom = new JSDOM(html, { url: 'http://localhost/' });
  try {
    const href = dom.window.document
      .getElementById('__FACETHEORY_DATA_URL__')
      ?.getAttribute('href');
    assert.ok(href, 'expected a FaceTheory hydration link href');
    return href;
  } finally {
    dom.window.close();
  }
}

function setCookieValues(headers: Record<string, string[]>): string[] {
  return headers['set-cookie'] ?? [];
}

function hydrationSessionCookie(headers: Record<string, string[]>): string {
  const cookie = setCookieValues(headers).find((value) =>
    value.startsWith(`${EXAMPLE_HYDRATION_SESSION_COOKIE}=`),
  );
  assert.ok(cookie, `expected a ${EXAMPLE_HYDRATION_SESSION_COOKIE} cookie`);
  return cookie.split(';')[0] as string;
}

test(
  'repro_FT-4: a sidecar token replayed without the session cookie is refused',
  { concurrency: false },
  async () => {
    const cwd = path.resolve('.');
    await rm(path.resolve(EXAMPLE_ROOT, 'dist'), { recursive: true, force: true });
    await execFileAsync('npm', ['run', 'example:vite:react:strict-csp:build'], {
      cwd,
    });

    const manifest = JSON.parse(
      await readFile(
        path.resolve(EXAMPLE_ROOT, 'dist/client/.vite/manifest.json'),
        'utf8',
      ),
    ) as ViteManifest;
    const serverMod = (await import(
      pathToFileURL(path.resolve(EXAMPLE_ROOT, 'dist/server/entry-server.js')).href
    )) as {
      createViteStrictCspReactExampleApp: (
        manifest: ViteManifest,
      ) => Parameters<typeof handleWithExampleHydrationSession>[0];
    };
    const app = serverMod.createViteStrictCspReactExampleApp(manifest);

    const document = await handleWithExampleHydrationSession(app, {
      method: 'GET',
      path: '/',
    });
    assert.equal(document.status, 200);
    const cookiePair = hydrationSessionCookie(document.headers);
    const cookieValue = cookiePair.slice(
      cookiePair.indexOf('=') + 1,
    );
    const html = decodeBody(document.body as Uint8Array);
    const dataUrl = hydrationHref(html);

    // The initiating client repeats the cookie the document set.
    const sidecar = await handleWithExampleHydrationSession(app, {
      method: 'GET',
      path: dataUrl,
      cookies: { [EXAMPLE_HYDRATION_SESSION_COOKIE]: cookieValue },
    });
    assert.equal(sidecar.status, 200);
    assert.equal(
      sidecar.headers['content-type']?.[0],
      'application/json; charset=utf-8',
    );

    // A second, cookieless client replaying the same URL must not receive it.
    const replay = await handleWithExampleHydrationSession(app, {
      method: 'GET',
      path: dataUrl,
    });
    assert.equal(replay.status, 404);
    const replayBody = decodeBody(replay.body as Uint8Array);
    assert.ok(!replayBody.includes('strict external hydration home'), replayBody);

    // A third client that holds a different session must not receive it either.
    const otherSession = await handleWithExampleHydrationSession(app, {
      method: 'GET',
      path: '/',
    });
    const otherCookiePair = hydrationSessionCookie(otherSession.headers);
    const crossClient = await handleWithExampleHydrationSession(app, {
      method: 'GET',
      path: dataUrl,
      cookies: {
        [EXAMPLE_HYDRATION_SESSION_COOKIE]: otherCookiePair.slice(
          otherCookiePair.indexOf('=') + 1,
        ),
      },
    });
    assert.equal(crossClient.status, 404);
  },
);

test('repro_FT-4: every strict-CSP example binds the sidecar to the example session', async () => {
  const examples = [
    'vite-strict-csp-react/src/entry-server.tsx',
    'vite-strict-csp-vue/src/entry-server.ts',
    'vite-strict-csp-svelte/src/entry-server.ts',
  ];

  for (const relative of examples) {
    const source = await readFile(path.resolve('examples', relative), 'utf8');
    assert.ok(
      source.includes('exampleHydrationVariant'),
      `${relative} must bind the sidecar variant to the example session`,
    );
    assert.ok(
      source.includes('EXAMPLE_ONLY_STRICT_CSP_SIDECAR_SIGNING_SECRET'),
      `${relative} must use the watermarked example-only signing secret`,
    );
    assert.ok(
      !/-example-local-ssr-sidecar-signing-secret/.test(source),
      `${relative} must not keep an unusable in-tree secret literal`,
    );
  }

  for (const relative of [
    'vite-strict-csp-react/node-server.ts',
    'vite-strict-csp-vue/node-server.ts',
    'vite-strict-csp-svelte/node-server.ts',
  ]) {
    const source = await readFile(path.resolve('examples', relative), 'utf8');
    assert.ok(
      source.includes('handleWithExampleHydrationSession'),
      `${relative} must serve through the example session transport`,
    );
  }
});
