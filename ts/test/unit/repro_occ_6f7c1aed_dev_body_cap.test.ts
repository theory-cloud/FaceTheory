// repro_occ_6f7c1aed6b0a69b45e09cde9 — the queued Vite-dev-server row, re-proved
// against this tree.
//
// The row: "Published Vite development server buffers request bodies without a
// size limit". The published `facetheory-dev` server now caps ingestion at 1 MiB
// and answers `413` with `connection: close` while draining the rest of the body,
// and it binds loopback unless a host is opted into explicitly. Both landed
// 2026-10-11/18 in `1cffcab` (loopback default), `731579d` (the cap) and
// `fc8d46e` (close on refusal) — all ancestors of the packet's recorded base
// `8f85e77`, so the row is stale rather than open.
//
// `test/unit/dev.test.ts` carries the wider matrix; this is the row-named record
// for the two halves the scanner named, with an under-cap control so a blanket
// refusal could not pass.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createConnection, type AddressInfo } from 'node:net';

import { createFaceApp } from '../../src/app.js';
import {
  createViteMiddlewareDevServer,
  type ViteMiddlewareDevServerLike,
} from '../../src/dev.js';

const DEV_BODY_LIMIT_BYTES = 1024 * 1024;

function fakeViteServer(): ViteMiddlewareDevServerLike {
  return {
    middlewares: (_req, _res, next) => {
      next();
    },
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
            render: () => ({ html: '<main>dev</main>' }),
          },
        ],
      }),
  });
}

function rawPost(
  url: URL,
  headers: string[],
  body: Buffer[] = [],
): Promise<{ status: number; head: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({
      host: url.hostname,
      port: Number(url.port),
    });
    let head = '';
    let settled = false;
    const finish = (status?: number, err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve({ status: status ?? 0, head });
    };

    socket.setTimeout(5_000, () => finish(undefined, new Error('timed out')));
    socket.on('error', (err) => finish(undefined, err));
    socket.on('close', () =>
      finish(undefined, new Error(`closed before responding: ${head.trim()}`)),
    );
    socket.on('connect', () => {
      socket.write(`POST / HTTP/1.1\r\nHost: ${url.host}\r\n${headers.join('\r\n')}\r\n\r\n`);
      for (const chunk of body) socket.write(chunk);
    });
    socket.on('data', (chunk) => {
      head += chunk.toString('utf8');
      const match = /^HTTP\/1\.1 (\d{3})/.exec(head);
      if (match) finish(Number(match[1]));
    });
  });
}

test('repro_occ_6f7c1aed6b0a69b45e09cde9: the dev server binds loopback by default', async () => {
  const devServer = await createDevServer();
  const result = await devServer.listen({ port: 0 });
  try {
    assert.equal(
      (result.address as AddressInfo).address,
      '127.0.0.1',
      'an unspecified host must not bind the wildcard address',
    );
    assert.match(result.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  } finally {
    await devServer.close();
  }
});

test('repro_occ_6f7c1aed6b0a69b45e09cde9: an oversized body is refused, not buffered', async () => {
  const devServer = await createDevServer();
  const { url } = await devServer.listen({ port: 0 });
  try {
    // Declared length over the cap: refused before the body is read.
    const declared = await rawPost(new URL(url), [
      'Content-Type: text/plain',
      `Content-Length: ${DEV_BODY_LIMIT_BYTES + 1}`,
      'Connection: close',
    ]);
    assert.equal(declared.status, 413);
    assert.match(declared.head, /connection: close/i);
    assert.match(declared.head, /Payload Too Large/);

    // Streamed without a declared length: refused once the running total passes
    // the cap, i.e. the buffering itself is bounded.
    const oversized = Buffer.alloc(DEV_BODY_LIMIT_BYTES + 1, 0x78);
    const streamed = await rawPost(
      new URL(url),
      ['Content-Type: text/plain', 'Transfer-Encoding: chunked', 'Connection: close'],
      [
        Buffer.from(`${oversized.byteLength.toString(16)}\r\n`),
        oversized,
        Buffer.from('\r\n0\r\n\r\n'),
      ],
    );
    assert.equal(streamed.status, 413);

    // Control: a body under the cap reaches the app instead of the cap.
    const underCap = await rawPost(new URL(url), [
      'Content-Type: text/plain',
      'Content-Length: 8',
      'Connection: close',
    ], [Buffer.from('12345678')]);
    assert.notEqual(underCap.status, 413, 'an under-cap body must not be refused by the limit');
  } finally {
    await devServer.close();
  }
});
