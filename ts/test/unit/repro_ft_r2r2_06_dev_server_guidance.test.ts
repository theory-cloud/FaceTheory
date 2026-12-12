// repro_FT-R2R2-06 — the published dev-server guidance matches the code.
//
// The residual: the 1 MiB request-body cap and the loopback bind default were
// documented only in source and tests. `docs/getting-started.md`, the API
// reference, and `facetheory-dev --help` described neither, so an adopter could not
// learn the bound or the interface from the public surfaces.
//
// This is the control that keeps them honest: the numbers are read from the
// constants the server is built from — not restated here — and the docs must state
// them. Change `DEV_MAX_REQUEST_BODY_BYTES` or `DEFAULT_DEV_SERVER_HOST` and this
// test fails until the guidance is corrected. It also drives the behaviours the
// guidance claims, so the prose cannot describe a server that does not exist.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createConnection, type AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { createFaceApp } from '../../src/app.js';
import {
  DEFAULT_DEV_SERVER_HOST,
  DEV_CLI_HELP,
  DEV_MAX_REQUEST_BODY_BYTES,
  createViteMiddlewareDevServer,
  type ViteMiddlewareDevServerLike,
} from '../../src/dev.js';

const REPO_ROOT = path.resolve('..');
const DOCS = ['docs/getting-started.md', 'docs/api-reference.md'];

function fakeViteServer(): ViteMiddlewareDevServerLike {
  return {
    middlewares: (_req, _res, next) => next(),
    ssrLoadModule: async () => ({}),
    close: async () => {},
  };
}

function createDevServer() {
  return createViteMiddlewareDevServer({
    entry: 'src/entry-server.tsx',
    createServer: async () => fakeViteServer(),
    createApp: () =>
      createFaceApp({
        faces: [
          {
            route: '/',
            mode: 'ssr',
            render: (ctx) => {
              const body = ctx.request.body as Uint8Array | undefined;
              return { html: `<main>dev-${String(body?.byteLength ?? 0)}</main>` };
            },
          },
        ],
      }),
  });
}

/** Sends one raw HTTP request and reports the status line plus headers. */
function rawRequest(
  url: URL,
  headers: string[],
  body: Buffer[] = [],
): Promise<{ status: number; raw: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: url.hostname, port: Number(url.port) });
    let raw = '';
    let settled = false;
    const finish = (status?: number, err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve({ status: status ?? 0, raw });
    };
    socket.setTimeout(10_000, () => finish(undefined, new Error('timed out')));
    socket.on('error', (err) => finish(undefined, err));
    socket.on('close', () => {
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(raw);
      finish(status ? Number(status[1]) : undefined);
    });
    socket.on('data', (chunk) => {
      raw += chunk.toString('latin1');
    });
    socket.write(headers.join('\r\n') + '\r\n\r\n');
    for (const part of body) socket.write(part);
    socket.end();
  });
}

test('repro_FT-R2R2-06: the guidance states the numbers the server is built from', async () => {
  const expected = String(DEV_MAX_REQUEST_BODY_BYTES);
  assert.equal(DEV_MAX_REQUEST_BODY_BYTES, 1024 * 1024, 'the cap is one mebibyte');

  // The CLI help is the public surface an adopter reads first.
  assert.match(DEV_CLI_HELP, new RegExp(`--host ${DEFAULT_DEV_SERVER_HOST.replaceAll('.', '\\.')}`));
  assert.ok(DEV_CLI_HELP.includes(expected), 'the help states the body cap in bytes');
  assert.match(DEV_CLI_HELP, /1 MiB/);
  assert.match(DEV_CLI_HELP, /413/);
  assert.match(DEV_CLI_HELP, /loopback/);

  for (const relative of DOCS) {
    const content = await readFile(path.join(REPO_ROOT, relative), 'utf8');
    const normalized = content.replaceAll(/\s+/g, ' ');
    if (relative.endsWith('getting-started.md')) {
      assert.ok(
        normalized.includes(`caps the request body at 1 MiB`) ||
          normalized.includes(expected),
        `${relative} must state the request-body cap`,
      );
      assert.ok(
        normalized.includes(DEFAULT_DEV_SERVER_HOST),
        `${relative} must state the loopback bind default`,
      );
      assert.ok(normalized.includes('413'), `${relative} must state the refusal status`);
    } else {
      assert.ok(
        normalized.includes('DEV_MAX_REQUEST_BODY_BYTES') &&
          normalized.includes('DEFAULT_DEV_SERVER_HOST'),
        `${relative} must name the published constants`,
      );
      assert.ok(
        normalized.includes(DEFAULT_DEV_SERVER_HOST),
        `${relative} must state the loopback bind default`,
      );
    }
  }
});

test('repro_FT-R2R2-06: the server behaves as the guidance states', async () => {
  const server = await createDevServer();
  let url: URL;
  try {
    const listened = await server.listen();
    const address = listened.address as AddressInfo;
    // The bind default is loopback, exactly as documented.
    assert.equal(address.address, DEFAULT_DEV_SERVER_HOST);
    url = new URL(listened.url);
  } catch (error) {
    await server.close();
    throw error;
  }

  try {
    // A body at the cap is ingested…
    const atCap = await rawRequest(url, [
      'POST / HTTP/1.1',
      `Host: ${url.host}`,
      'content-type: application/octet-stream',
      `content-length: ${String(DEV_MAX_REQUEST_BODY_BYTES)}`,
    ], [Buffer.alloc(DEV_MAX_REQUEST_BODY_BYTES, 0x61)]);
    assert.equal(atCap.status, 200, atCap.raw.split('\r\n')[0]);

    // …and one byte over it is refused with the documented status, and the
    // connection is closed rather than buffered.
    const overCap = await rawRequest(url, [
      'POST / HTTP/1.1',
      `Host: ${url.host}`,
      'content-type: application/octet-stream',
      `content-length: ${String(DEV_MAX_REQUEST_BODY_BYTES + 1)}`,
    ], [Buffer.alloc(4096, 0x61)]);
    assert.equal(overCap.status, 413, overCap.raw.split('\r\n')[0]);
    assert.match(overCap.raw, /connection:\s*close/i);
  } finally {
    await server.close();
  }
});
