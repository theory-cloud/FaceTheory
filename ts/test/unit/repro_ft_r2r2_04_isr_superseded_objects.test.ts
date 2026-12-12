// repro_FT-R2R2-04 — a superseded generation's objects are retired.
//
// The residual: `HtmlStore` had no delete, so every regeneration left the previous
// generation's HTML object and hydration sidecar in the store forever. They were
// unreadable (the pointer check is generation-scoped) but still storage residue
// whose only remedy was an operator's lifecycle rule.
//
// A successful commit now retires exactly the two objects the superseded
// generation owned — its HTML object and its sidecar — and nothing else. The
// controls below are as important as the deletion: the current generation, another
// cache key's objects, another prefix, and a nested key all stay, and a store that
// implements no `delete` simply keeps its objects.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createFaceApp } from '../../src/app.js';
import {
  InMemoryHtmlStore,
  InMemoryIsrMetaStore,
  S3HtmlStore,
  type S3HtmlStoreClient,
} from '../../src/isr.js';
import type { FaceResponse } from '../../src/types.js';

class RecordingHtmlStore extends InMemoryHtmlStore {
  readonly deleted: string[] = [];
  readonly written: string[] = [];

  override async write(
    input: Parameters<InMemoryHtmlStore['write']>[0],
  ): Promise<Awaited<ReturnType<InMemoryHtmlStore['write']>>> {
    this.written.push(input.key);
    return await super.write(input);
  }

  override async delete(key: string): Promise<void> {
    this.deleted.push(key);
    await super.delete(key);
  }

  async keys(): Promise<string[]> {
    // The in-memory store exposes no listing; a read of a key is the observable
    // "object exists" probe, so the tests read the keys they care about.
    return [...this.written];
  }
}

class NoDeleteHtmlStore implements Pick<InMemoryHtmlStore, 'read' | 'write'> {
  private readonly inner = new InMemoryHtmlStore();

  async read(key: string): Promise<Awaited<ReturnType<InMemoryHtmlStore['read']>>> {
    return await this.inner.read(key);
  }

  async write(
    input: Parameters<InMemoryHtmlStore['write']>[0],
  ): Promise<Awaited<ReturnType<InMemoryHtmlStore['write']>>> {
    return await this.inner.write(input);
  }
}

function isrState(response: FaceResponse): string | undefined {
  return response.headers['x-facetheory-isr']?.[0];
}

function decodeBody(body: Uint8Array): string {
  return new TextDecoder().decode(body);
}

function sidecarHref(html: string): string {
  const tag = /<link\b[^>]*__FACETHEORY_DATA_URL__[^>]*>/i.exec(html)?.[0];
  assert.ok(tag, 'expected an external hydration link tag');
  const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
  assert.ok(href, 'expected an external hydration href');
  return href.replace(/&amp;/g, '&');
}

/**
 * The sidecar object pointer a rendered body embeds: the `__facetheory_isr_hydration`
 * query parameter is the base64url of the pointer, so a response body names the
 * generation it belongs to without a test having to know the digest.
 */
function sidecarPointerFromBody(html: string): string {
  const href = sidecarHref(html);
  const token = new URL(href, 'http://localhost').searchParams.get(
    '__facetheory_isr_hydration',
  );
  assert.ok(token, 'expected an opaque hydration pointer');
  return Buffer.from(token, 'base64url').toString('utf8');
}

function htmlPointerFromBody(html: string): string {
  return sidecarPointerFromBody(html).replace(/\.hydration\.json$/, '.html');
}

interface Scenario {
  htmlStore: InMemoryHtmlStore;
  metaStore: InMemoryIsrMetaStore;
  route?: string;
  prefix?: string;
}

function hydrationApp(options: Scenario) {
  let nowMs = 1_000;
  let renderCount = 0;
  const app = createFaceApp({
    faces: [
      {
        route: options.route ?? '/accounts/{id}',
        mode: 'isr',
        revalidateSeconds: 1,
        render: () => {
          const seq = (renderCount += 1);
          return {
            csp: { inlineScripts: false, inlineStyles: false, rawHead: false },
            html: `<main>account-${seq}</main>`,
            hydration: { data: { seq }, bootstrapModule: '/assets/account-entry.js' },
          };
        },
      },
    ],
    isr: {
      htmlStore: options.htmlStore,
      metaStore: options.metaStore,
      now: () => nowMs,
      ...(options.prefix === undefined ? {} : { htmlPointerPrefix: options.prefix }),
    },
  });
  return {
    app,
    advance(ms: number) {
      nowMs += ms;
    },
  };
}

test('repro_FT-R2R2-04: a superseded HTML object and sidecar are deleted', async () => {
  const htmlStore = new RecordingHtmlStore();
  const metaStore = new InMemoryIsrMetaStore();
  const { app, advance } = hydrationApp({ htmlStore, metaStore });

  const first = await app.handle({ method: 'GET', path: '/accounts/42' });
  const firstSidecar = sidecarPointerFromBody(decodeBody(first.body as Uint8Array));
  const firstPointer = firstSidecar.replace(/\.hydration\.json$/, '.html');

  assert.equal(await htmlStore.read(firstPointer) !== null, true);
  assert.equal(await htmlStore.read(firstSidecar) !== null, true);
  assert.deepEqual(htmlStore.deleted, [], 'a first generation supersedes nothing');

  advance(2_000);
  const second = await app.handle({ method: 'GET', path: '/accounts/42' });
  assert.equal(isrState(second), 'miss');
  const secondPointer = htmlPointerFromBody(decodeBody(second.body as Uint8Array));
  assert.notEqual(secondPointer, firstPointer);

  // The superseded generation is gone — both of its objects — and the deletion was
  // scoped to exactly those two keys.
  assert.deepEqual(htmlStore.deleted.sort(), [firstSidecar, firstPointer].sort());
  assert.equal(await htmlStore.read(firstPointer), null);
  assert.equal(await htmlStore.read(firstSidecar), null);

  // The current generation is untouched and still serves.
  assert.notEqual(await htmlStore.read(secondPointer), null);
  const currentSidecar = secondPointer.replace(/\.html$/, '.hydration.json');
  assert.notEqual(await htmlStore.read(currentSidecar), null);
  const sidecarResponse = await app.handle({
    method: 'GET',
    path: sidecarHref(decodeBody(second.body as Uint8Array)),
  });
  assert.equal(sidecarResponse.status, 200);
});

test('repro_FT-R2R2-04: only the superseded generation of that cache key is touched', async () => {
  const htmlStore = new RecordingHtmlStore();
  const metaStore = new InMemoryIsrMetaStore();
  const { app, advance } = hydrationApp({ htmlStore, metaStore });

  const accountOne = await app.handle({ method: 'GET', path: '/accounts/1' });
  const accountTwo = await app.handle({ method: 'GET', path: '/accounts/2' });
  const onePointer = htmlPointerFromBody(decodeBody(accountOne.body as Uint8Array));
  const twoPointer = htmlPointerFromBody(decodeBody(accountTwo.body as Uint8Array));

  advance(2_000);
  const accountOneAgain = await app.handle({ method: 'GET', path: '/accounts/1' });
  const newOnePointer = htmlPointerFromBody(decodeBody(accountOneAgain.body as Uint8Array));

  // Only the regenerated key's superseded objects were deleted: the other cache
  // key's generation is untouched.
  assert.deepEqual(
    htmlStore.deleted.sort(),
    [onePointer, onePointer.replace(/\.html$/, '.hydration.json')].sort(),
  );
  assert.notEqual(await htmlStore.read(twoPointer), null);

  // The other key still serves its own sidecar, and the regenerated key serves the
  // new generation.
  const twoSidecar = await app.handle({
    method: 'GET',
    path: sidecarHref(decodeBody(accountTwo.body as Uint8Array)),
  });
  assert.equal(twoSidecar.status, 200);
  assert.notEqual(await htmlStore.read(newOnePointer), null);
});

test('repro_FT-R2R2-04: an object outside the generation directory is never deleted', async () => {
  const htmlStore = new RecordingHtmlStore();
  const metaStore = new InMemoryIsrMetaStore();

  // Objects that must survive a regeneration: a sibling prefix, a nested key, and
  // a key that resolves upward out of the generation directory.
  const foreign = 'other-prefix/keep-me.html';
  const nested = 'isr/nested/keep-me.html';
  await htmlStore.write({ key: foreign, body: new TextEncoder().encode('x') });
  await htmlStore.write({ key: nested, body: new TextEncoder().encode('y') });

  const { app, advance } = hydrationApp({ htmlStore, metaStore });
  await app.handle({ method: 'GET', path: '/accounts/42' });
  advance(2_000);
  await app.handle({ method: 'GET', path: '/accounts/42' });

  for (const key of htmlStore.deleted) {
    assert.match(
      key,
      /^isr\/[a-f0-9]{24}\/[^/]+$/,
      `a deleted key must be one object inside its generation directory: ${key}`,
    );
  }
  assert.notEqual(await htmlStore.read(foreign), null);
  assert.notEqual(await htmlStore.read(nested), null);
});

test('repro_FT-R2R2-04: a store with no delete keeps its objects and the request still succeeds', async () => {
  const htmlStore = new NoDeleteHtmlStore();
  const metaStore = new InMemoryIsrMetaStore();
  const { app, advance } = hydrationApp({
    htmlStore: htmlStore as unknown as InMemoryHtmlStore,
    metaStore,
  });

  const first = await app.handle({ method: 'GET', path: '/accounts/42' });
  const firstPointer = htmlPointerFromBody(decodeBody(first.body as Uint8Array));
  advance(2_000);
  const second = await app.handle({ method: 'GET', path: '/accounts/42' });

  assert.equal(isrState(second), 'miss');
  assert.equal(second.status, 200);
  // The old object is retained: without a `delete` the lifecycle policy remains the
  // only retirement path, which is exactly what the store contract now says.
  assert.notEqual(await htmlStore.read(firstPointer), null);
});

test('repro_FT-R2R2-04: a failing delete is reported and never fails the regeneration', async () => {
  const inner = new InMemoryHtmlStore();
  const failures: Array<{ phase?: string }> = [];
  const metaStore = new InMemoryIsrMetaStore();
  let nowMs = 1_000;
  let renderCount = 0;

  const app = createFaceApp({
    faces: [
      {
        route: '/accounts/{id}',
        mode: 'isr',
        revalidateSeconds: 1,
        render: () => {
          const seq = (renderCount += 1);
          return { html: `<main>account-${seq}</main>` };
        },
      },
    ],
    observability: {
      onError: (_err, ctx) => {
        failures.push({ phase: ctx.phase });
      },
    },
    isr: {
      htmlStore: {
        read: (key) => inner.read(key),
        write: (input) => inner.write(input),
        delete: async () => {
          throw new Error('delete refused by the store');
        },
      },
      metaStore,
      now: () => nowMs,
    },
  });

  await app.handle({ method: 'GET', path: '/accounts/42' });
  nowMs += 2_000;
  const second = await app.handle({ method: 'GET', path: '/accounts/42' });

  assert.equal(second.status, 200);
  assert.equal(isrState(second), 'miss');
  assert.equal(renderCount, 2);
  assert.deepEqual(failures, [{ phase: 'isr-supersede' }, { phase: 'isr-supersede' }]);
});

test('repro_FT-R2R2-04: the S3-shaped store deletes through the client contract', async () => {
  const deleted: Array<{ bucket: string; key: string }> = [];
  const stored = new Map<string, Uint8Array>();
  const client: S3HtmlStoreClient = {
    getObject: async ({ key }) => {
      const body = stored.get(key);
      return body ? { body } : null;
    },
    putObject: async ({ key, body }) => {
      stored.set(key, body);
      return {};
    },
    deleteObject: async ({ bucket, key }) => {
      deleted.push({ bucket, key });
      stored.delete(key);
    },
  };
  const store = new S3HtmlStore({ client, bucket: 'isr-bucket', keyPrefix: 'isr/' });

  await store.write({ key: 'isr/abc/1.html', body: new TextEncoder().encode('page') });
  assert.notEqual(await store.read('isr/abc/1.html'), null);

  const deleteMethod = store.delete;
  assert.equal(typeof deleteMethod, 'function');
  await deleteMethod.call(store, 'isr/abc/1.html');

  assert.deepEqual(deleted, [{ bucket: 'isr-bucket', key: 'isr/isr/abc/1.html' }]);
  assert.equal(await store.read('isr/abc/1.html'), null);
});
