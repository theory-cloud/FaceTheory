/**
 * Svelte 5 client-mount harness for unit tests.
 *
 * The committed SSR tests compile Svelte with `generate: 'server'` and render
 * to a string. A keyboard journey or a clipboard-failure regression is about
 * what the hydrated DOM does, so those tests need the *client* compilation
 * mounted into a jsdom document — this helper is that path, in one place, so
 * the a11y, parity and journey tests all mount the same way.
 *
 * Two environment facts this helper owns (both discovered the hard way):
 *
 *  - The DOM globals must exist on `globalThis` *before* the compiled client
 *    module is imported, because Svelte 5 reads `document` at module scope.
 *    The realm comes from `dom-env.ts`, which keeps one document per process
 *    for exactly this reason.
 *  - Svelte 5.60 made its DOM traversal lazy: compiled client output opens with
 *    a side-effect import of `svelte/internal/init-operations`, and that
 *    specifier resolves through package.json export conditions. Node's default
 *    conditions select the no-op server stub, so a harness that imports
 *    compiled output directly has to run the browser variant itself or every
 *    DOM read throws `invalid_bundler_config`. Resolving the file the `browser`
 *    condition points at is exactly what a bundler does for the same import.
 *
 * Sibling `.svelte` imports are compiled transitively into the same temp dir
 * and rewritten to `.mjs`, so a component that embeds (for example)
 * `MetadataBadgeGroup.svelte` mounts as a whole rather than failing to resolve
 * under the temp dir.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { compile } from 'svelte/compiler';

import { getDomEnvironment } from './dom-env.js';

/** Shape of the `svelte` client runtime entry this harness needs. */
export interface SvelteClientRuntime {
  mount: (
    component: unknown,
    options: { target: Element; props: Record<string, unknown> },
  ) => unknown;
  unmount: (component: unknown) => void;
  flushSync: (fn: () => void) => void;
}

/** A mounted Svelte component inside the shared jsdom document. */
export interface SvelteMount {
  document: Document;
  container: HTMLElement;
  runtime: SvelteClientRuntime;
  /**
   * Tears the component down and mounts it again with new props.
   *
   * Svelte 5's `mount()` takes a plain props object, not a live binding, so a
   * host-driven re-render (expansion toggled, status advanced) is modelled the
   * way SSR models it: the same component rendered from the new inputs. Tests
   * that assert "the component never changes its own expansion" assert that
   * *before* calling this, which is the honest version of the claim.
   */
  remount: (props: Record<string, unknown>) => void;
  unmount: () => void;
}

const SIBLING_IMPORT = /from\s+['"](\.\/[A-Za-z0-9_-]+\.svelte)['"]/g;

/** Rewrites compiled output so a temp-dir module can resolve its imports. */
function rewriteRelativeImports(code: string, componentDir: string): string {
  return code
    .replace(/(['"])(\.\/[A-Za-z0-9_-]+)\.svelte\1/g, '$1$2.mjs$1')
    .replace(
      /from\s+(['"])(\.{1,4}\/[^'"]+\.js)\1/g,
      (full, quote: string, specifier: string) => {
        const tsPath = path
          .resolve(componentDir, specifier)
          .replace(/\.js$/, '.ts');
        return existsSync(tsPath)
          ? `from ${quote}${pathToFileURL(tsPath).href}${quote}`
          : (full as string);
      },
    );
}

/**
 * Compiles `componentPath` (and every surviving sibling `.svelte` import) into
 * `dir`, returning the path of the entry module.
 *
 * Sibling modules are written as `<Name>.mjs`, the name a rewritten
 * `./<Name>.svelte` import resolves to; only the entry module is suffixed, so
 * repeated mounts in one process do not share a module instance.
 */
async function emitCompiledComponent(
  componentPath: string,
  dir: string,
  suffix: string,
  seen: Set<string>,
): Promise<string> {
  const source = await readFile(componentPath, 'utf8');
  const compiled = compile(source, {
    generate: 'client',
    filename: path.basename(componentPath),
  } as never);
  const componentDir = path.dirname(componentPath);
  const code = rewriteRelativeImports(compiled.js.code, componentDir);

  for (const match of source.matchAll(SIBLING_IMPORT)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const depPath = path.resolve(componentDir, specifier);
    if (seen.has(depPath)) continue;
    seen.add(depPath);
    await emitCompiledComponent(depPath, dir, suffix, seen);
  }

  const baseName = path.basename(componentPath, '.svelte');
  const entry = path.join(dir, `${baseName}-${suffix}.mjs`);
  const siblingTarget = path.join(dir, `${baseName}.mjs`);
  await writeFile(entry, code, 'utf8');
  if (siblingTarget !== entry) {
    await writeFile(siblingTarget, code, 'utf8');
  }
  return entry;
}

let clientRuntimePromise: Promise<SvelteClientRuntime> | undefined;
let clientInitPromise: Promise<unknown> | undefined;

async function loadSvelteClientRuntime(): Promise<SvelteClientRuntime> {
  if (clientRuntimePromise === undefined) {
    clientRuntimePromise = import(
      pathToFileURL(path.resolve('node_modules/svelte/src/index-client.js')).href
    ) as Promise<SvelteClientRuntime>;
  }
  return await clientRuntimePromise;
}

/**
 * Runs the browser variant of Svelte's lazy DOM initialisation once per
 * process, after the jsdom globals are installed. See the header comment.
 */
async function ensureSvelteClientInit(): Promise<void> {
  if (clientInitPromise === undefined) {
    clientInitPromise = import(
      pathToFileURL(
        path.resolve('node_modules/svelte/src/internal/init-operations.js'),
      ).href
    );
  }
  await clientInitPromise;
}

// Per process: `node --test` runs one child per file, and a shared directory
// would let one file's cleanup delete another file's freshly compiled module
// mid-write. The pid also keeps a crashed run's leftovers from being adopted.
const tempDir = path.resolve(`.tmp-facetheory-svelte-client-${process.pid}`);

/**
 * Mounts a Svelte component from `src/svelte/**` into a fresh container in the
 * shared jsdom document.
 */
export async function mountSvelteComponent(
  componentPath: string,
  props: Record<string, unknown>,
): Promise<SvelteMount> {
  const env = getDomEnvironment();
  await mkdir(tempDir, { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const entry = await emitCompiledComponent(
    path.resolve(componentPath),
    tempDir,
    suffix,
    new Set([path.resolve(componentPath)]),
  );

  await ensureSvelteClientInit();
  const mod = (await import(pathToFileURL(entry).href)) as { default: unknown };
  const runtime = await loadSvelteClientRuntime();

  const container = env.container();
  let instance = runtime.mount(mod.default, { target: container, props });
  let unmounted = false;

  return {
    document: env.document,
    container,
    runtime,
    remount: (next: Record<string, unknown>): void => {
      runtime.flushSync(() => {
        runtime.unmount(instance);
      });
      container.replaceChildren();
      instance = runtime.mount(mod.default, { target: container, props: next });
    },
    unmount: (): void => {
      if (unmounted) return;
      unmounted = true;
      runtime.unmount(instance);
      container.remove();
    },
  };
}

/** Removes the temp dir the mount helper writes compiled modules into. */
export async function cleanupSvelteClientDir(): Promise<void> {
  await rm(tempDir, { recursive: true, force: true });
}

interface SvelteSnippetRuntime {
  createRawSnippet: (fn: () => {
    render: () => string;
  }) => unknown;
}

/**
 * A factory for Svelte 5 `Snippet` values.
 *
 * The Svelte adapters type their copy slots as `Snippet` (not `string`), because
 * that is what a Svelte consumer passes: `<Comp>text</Comp>` becomes a snippet.
 * A journey written in TypeScript has to supply the same shape, so it wraps the
 * copy in a raw snippet — the runtime's own equivalent of that inline snippet.
 */
export interface SvelteSnippetFactory {
  text: (value: string) => unknown;
  raw: (html: string) => unknown;
}

export async function svelteSnippetFactory(): Promise<SvelteSnippetFactory> {
  await ensureSvelteClientInit();
  const runtime = (await loadSvelteClientRuntime()) as SvelteClientRuntime &
    SvelteSnippetRuntime;
  const raw = (html: string): unknown =>
    runtime.createRawSnippet(() => ({ render: () => html }));
  return {
    raw,
    text: (value: string): unknown =>
      raw(`<span>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</span>`),
  };
}
