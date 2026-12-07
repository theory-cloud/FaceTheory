import { createHash } from 'node:crypto';
import type { Dirent, Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createFaceApp } from './app.js';
import { renderHTMLDocument, safeJson } from './html.js';
import type {
  FaceBody,
  FaceHydration,
  FaceInlineHydration,
  FaceModule,
  FaceRenderResult,
  FaceHeaders,
} from './types.js';
import {
  normalizePath,
  trimLeadingSlashes,
  trimOuterSlashes,
} from './types.js';

export type SsgTrailingSlashPolicy = 'always' | 'never';

export interface BuildSsgSiteOptions {
  faces: FaceModule[];
  outDir: string;
  /** Public origin used to validate absolute head URLs during prerendering. */
  canonicalOrigin?: string | URL;
  clean?: boolean;
  concurrency?: number;
  incremental?: boolean;
  trailingSlash?: SsgTrailingSlashPolicy;
  write404Fallback?: boolean;
  emitHydrationData?: boolean;
  allowNetwork?: boolean;
  fetch?: typeof fetch;
  assetManifestPath?: string;
}

export interface SsgPageEntry {
  routePattern: string;
  path: string;
  file: string;
  status: number;
  contentType: string;
  hydrationDataFile?: string;
  contentHash?: string;
}

export interface SsgFailedRoute {
  routePattern: string;
  path: string;
  message: string;
  status?: number;
}

export interface SsgSkippedRoute {
  routePattern: string;
  path: string;
  file: string;
  reason: 'content-hash-match';
  contentHash: string;
  hydrationDataFile?: string;
}

export interface SsgManifest {
  version: 1;
  routePathPolicy: 'normalized';
  htmlOutputPolicy: 'index-or-html';
  trailingSlash: SsgTrailingSlashPolicy;
  assetManifest: {
    format: 'vite';
    path: string;
  };
  notFoundFile?: string;
  pages: SsgPageEntry[];
}

export interface BuildSsgSiteResult {
  outDir: string;
  manifestFile: string;
  pages: SsgPageEntry[];
  notFoundFile?: string;
  failedRoutes?: SsgFailedRoute[];
  skippedRoutes?: SsgSkippedRoute[];
}

interface SsgRouteSegment {
  kind: 'static' | 'param' | 'proxy_plus' | 'proxy_star';
  value: string;
}

interface PlannedPage {
  routePattern: string;
  path: string;
}

interface SsgHydrationSidecar {
  data: unknown;
}

type FaceApp = ReturnType<typeof createFaceApp>;

type SsgPageBuildOutcome =
  | {
      ok: true;
      entry: SsgPageEntry;
      html: string;
      skippedRoute?: SsgSkippedRoute;
    }
  | {
      ok: false;
      failure: SsgFailedRoute;
    };

class SsgRouteBuildError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'SsgRouteBuildError';
    if (status !== undefined) {
      this.status = status;
    }
  }
}

export class SsgBuildFailedError extends Error {
  readonly failedRoutes: SsgFailedRoute[];
  readonly result: BuildSsgSiteResult & { failedRoutes: SsgFailedRoute[] };

  constructor(result: BuildSsgSiteResult & { failedRoutes: SsgFailedRoute[] }) {
    super(formatSsgBuildFailureMessage(result.failedRoutes));
    this.name = 'SsgBuildFailedError';
    this.failedRoutes = result.failedRoutes;
    this.result = result;
  }
}

/**
 * Raised before a clean SSG build deletes anything, when the resolved output
 * directory is not a bounded build destination. `buildSsgSite({clean:true})`
 * recursively removes `outDir`, so an empty, root, home, working-directory,
 * ancestor, symlinked or checkout-root value is refused with an actionable
 * error instead of being deleted.
 */
export class SsgUnsafeOutDirError extends Error {
  /** The value the caller configured, before resolution. */
  readonly outDir: string;
  /** The absolute target that the refusal protected, when it was resolvable. */
  readonly resolvedOutDir?: string;

  constructor(outDir: string, reason: string, resolvedOutDir?: string) {
    const target =
      resolvedOutDir !== undefined && resolvedOutDir !== outDir
        ? `${JSON.stringify(outDir)} (resolved to ${JSON.stringify(resolvedOutDir)})`
        : JSON.stringify(outDir);
    super(`refusing to clean the SSG output directory ${target}: ${reason}`);
    this.name = 'SsgUnsafeOutDirError';
    this.outDir = outDir;
    if (resolvedOutDir !== undefined) {
      this.resolvedOutDir = resolvedOutDir;
    }
  }
}

const SSG_OUT_DIR_REFUSALS = {
  empty: 'the configured output directory is empty',
  root: 'the filesystem root cannot be an SSG output directory',
  home: 'the home directory cannot be an SSG output directory',
  homeAncestor: 'the output directory contains the home directory',
  homeUnresolved:
    'the home directory could not be resolved, so the output directory cannot be proven safe',
  workingDirectory:
    'the process working directory cannot be an SSG output directory',
  ancestor:
    'an ancestor of the process working directory cannot be an SSG output directory',
  checkout: 'a Git checkout root cannot be an SSG output directory',
  checkoutAncestor: 'the output directory contains a Git checkout',
  uninspectable:
    'the output directory could not be inspected for Git checkouts',
  symlink: 'a symlinked output directory is ambiguous',
  notDirectory: 'the output path exists and is not a directory',
} as const;

/**
 * The result of looking for a `.git` entry: present, absent, or impossible to
 * determine. Absence is only `ENOENT`/`ENOTDIR`; every other failure - an
 * unreadable parent, a loop, a device error - means the walk cannot prove what
 * it is about to delete, so it is reported instead of collapsing into absence.
 */
type EntryProbe =
  | { readonly kind: 'present'; readonly entry: Stats }
  | { readonly kind: 'absent' }
  | { readonly kind: 'uninspectable' };

function isAbsentEntry(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function probeEntry(candidate: string): Promise<EntryProbe> {
  try {
    return { kind: 'present', entry: await lstat(candidate) };
  } catch (error) {
    if (isAbsentEntry(error)) {
      return { kind: 'absent' };
    }
    return { kind: 'uninspectable' };
  }
}

/**
 * The home directories a clean build has to protect: the configured home and the
 * account home the platform reports independently of `HOME`.
 *
 * `os.homedir()` returns `HOME` verbatim, so an empty `HOME` resolves to an empty
 * string, and feeding that to `path.resolve()` silently produced the working
 * directory: the home comparisons then only re-tested the working directory and
 * the home directory was protected by nothing. An empty configured home is
 * refused for that reason instead of collapsing, and the passwd home is protected
 * as well, because a build started with a redirected `HOME` still must not delete
 * the account's own home.
 */
function protectedHomeDirectories():
  { readonly homes: string[] } | { readonly reason: string } {
  const configured = process.env.HOME;
  if (configured !== undefined && configured.trim() === '') {
    return { reason: SSG_OUT_DIR_REFUSALS.homeUnresolved };
  }
  const homes = new Set<string>();
  const add = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed === '') {
      return;
    }
    if (!path.isAbsolute(trimmed)) {
      return;
    }
    if (path.parse(trimmed).root === trimmed) {
      return;
    }
    homes.add(trimmed);
  };
  add(os.homedir());
  try {
    add(os.userInfo().homedir);
  } catch {
    // No account entry is available; the configured home is all there is.
  }
  if (homes.size === 0) {
    return { reason: SSG_OUT_DIR_REFUSALS.homeUnresolved };
  }
  return { homes: [...homes] };
}

/**
 * Every absolute form of `target`: the resolved path, plus its real target when
 * it already exists. A destination reached through a symlinked ancestor and the
 * same destination spelled physically both have to be compared, because the
 * recursive delete acts on the physical path.
 */
async function pathForms(target: string): Promise<string[]> {
  const resolved = path.resolve(target);
  const forms = new Set([resolved]);
  try {
    forms.add(await realpath(resolved));
  } catch {
    // A path that does not exist yet has no real form to compare.
  }
  return [...forms];
}

/** True when `outer` is a strict ancestor directory of `inner`. */
function isStrictAncestorOf(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

type CheckoutProbe =
  | { readonly kind: 'found'; readonly root: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'uninspectable'; readonly path: string };

/**
 * The nearest ancestor of `start` (inclusive) that holds a `.git` entry, or
 * `none` when the process is not inside a checkout. A clean SSG build must never
 * delete the checkout it is building from, whichever directory it runs in, so an
 * ancestor that cannot be inspected fails the build rather than reading as "no
 * checkout here".
 */
async function enclosingCheckoutRoot(start: string): Promise<CheckoutProbe> {
  let current = path.resolve(start);
  for (;;) {
    const probe = await probeEntry(path.join(current, '.git'));
    if (probe.kind === 'present') {
      return { kind: 'found', root: current };
    }
    if (probe.kind === 'uninspectable') {
      return { kind: 'uninspectable', path: current };
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return { kind: 'none' };
    }
    current = parent;
  }
}

type NestedCheckoutScan =
  | { readonly kind: 'none' }
  | { readonly kind: 'found'; readonly root: string }
  | { readonly kind: 'uninspectable'; readonly path: string };

/**
 * The shallowest Git checkout below `root`. A candidate that contains a
 * checkout deletes it, so the whole candidate tree is inspected rather than
 * only its own `.git` entry. Symlinks are not followed, so the walk cannot leave
 * the tree it is about to delete, and a directory that cannot be read is
 * reported instead of being assumed clean.
 */
async function scanForNestedCheckout(
  root: string,
): Promise<NestedCheckoutScan> {
  const pending: string[] = [root];
  for (;;) {
    const directory = pending.shift();
    if (directory === undefined) {
      return { kind: 'none' };
    }
    const probe = await probeEntry(path.join(directory, '.git'));
    if (probe.kind === 'present') {
      return { kind: 'found', root: directory };
    }
    if (probe.kind === 'uninspectable') {
      return { kind: 'uninspectable', path: directory };
    }
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return { kind: 'uninspectable', path: directory };
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        pending.push(path.join(directory, entry.name));
      }
    }
  }
}

/**
 * Fail closed unless `outDir` is a build destination a clean build may delete.
 *
 * The target is resolved, and its real target when it already exists, before
 * anything is removed: neither form may be the filesystem root, the home
 * directory, the working directory, an ancestor of the working directory, a Git
 * checkout root, or a directory that contains the home directory, the working
 * directory or a Git checkout, and the target may not be a symlink or a
 * non-directory. A home directory that cannot be named, and a `.git` inspection
 * that cannot be completed, refuse the build too: neither is evidence that the
 * destination is bounded.
 */
async function assertSafeSsgOutDir(rawOutDir: unknown): Promise<string> {
  const configured =
    typeof rawOutDir === 'string' ? rawOutDir : String(rawOutDir);
  if (typeof rawOutDir !== 'string' || rawOutDir.trim() === '') {
    throw new SsgUnsafeOutDirError(configured, SSG_OUT_DIR_REFUSALS.empty);
  }
  const resolved = path.resolve(rawOutDir);
  const candidates = await pathForms(resolved);
  const workingDirectory = path.resolve(process.cwd());
  const workingDirectoryForms = await pathForms(workingDirectory);

  const refuse = (reason: string): never => {
    throw new SsgUnsafeOutDirError(configured, reason, resolved);
  };

  const homeResolution = protectedHomeDirectories();
  if ('reason' in homeResolution) {
    throw new SsgUnsafeOutDirError(configured, homeResolution.reason, resolved);
  }
  const homeForms = (
    await Promise.all(homeResolution.homes.map((home) => pathForms(home)))
  ).flat();
  const checkoutProbe = await enclosingCheckoutRoot(workingDirectory);
  if (checkoutProbe.kind === 'uninspectable') {
    refuse(`${SSG_OUT_DIR_REFUSALS.uninspectable}: ${checkoutProbe.path}`);
  }
  const checkoutForms =
    checkoutProbe.kind === 'found' ? await pathForms(checkoutProbe.root) : [];

  for (const candidate of candidates) {
    if (candidate === path.parse(candidate).root) {
      refuse(SSG_OUT_DIR_REFUSALS.root);
    }
  }
  for (const candidate of candidates) {
    if (homeForms.includes(candidate)) {
      refuse(SSG_OUT_DIR_REFUSALS.home);
    }
  }
  for (const candidate of candidates) {
    if (workingDirectoryForms.includes(candidate)) {
      refuse(SSG_OUT_DIR_REFUSALS.workingDirectory);
    }
  }
  for (const candidate of candidates) {
    for (const protectedPath of workingDirectoryForms) {
      if (isStrictAncestorOf(candidate, protectedPath)) {
        refuse(SSG_OUT_DIR_REFUSALS.ancestor);
      }
    }
  }
  for (const candidate of candidates) {
    for (const protectedPath of homeForms) {
      if (isStrictAncestorOf(candidate, protectedPath)) {
        refuse(SSG_OUT_DIR_REFUSALS.homeAncestor);
      }
    }
  }
  for (const candidate of candidates) {
    for (const protectedPath of checkoutForms) {
      if (candidate === protectedPath) {
        refuse(SSG_OUT_DIR_REFUSALS.checkout);
      }
      if (isStrictAncestorOf(candidate, protectedPath)) {
        refuse(SSG_OUT_DIR_REFUSALS.checkoutAncestor);
      }
    }
  }

  const statsProbe = await probeEntry(resolved);
  if (statsProbe.kind === 'uninspectable') {
    refuse(`${SSG_OUT_DIR_REFUSALS.uninspectable}: ${resolved}`);
  }
  if (statsProbe.kind === 'present') {
    const stats = statsProbe.entry;
    if (stats.isSymbolicLink()) {
      refuse(SSG_OUT_DIR_REFUSALS.symlink);
    }
    if (!stats.isDirectory()) {
      refuse(SSG_OUT_DIR_REFUSALS.notDirectory);
    }
    const checkoutEntry = await probeEntry(path.join(resolved, '.git'));
    if (checkoutEntry.kind === 'uninspectable') {
      refuse(`${SSG_OUT_DIR_REFUSALS.uninspectable}: ${resolved}`);
    }
    if (checkoutEntry.kind === 'present') {
      refuse(SSG_OUT_DIR_REFUSALS.checkout);
    }
    const scan = await scanForNestedCheckout(resolved);
    if (scan.kind === 'uninspectable') {
      refuse(`${SSG_OUT_DIR_REFUSALS.uninspectable}: ${scan.path}`);
    }
    if (scan.kind === 'found') {
      refuse(`${SSG_OUT_DIR_REFUSALS.checkoutAncestor}: ${scan.root}`);
    }
  }
  return resolved;
}

const DEFAULT_ASSET_MANIFEST_PATH = '.vite/manifest.json';
const SSG_MANIFEST_FILE = '.facetheory/ssg-manifest.json';
const DEFAULT_404_HTML = renderHTMLDocument({
  head: '<title>Not Found</title>',
  body: '<h1>Not Found</h1><template data-facetheory-ssg-404="true"></template>',
});

export async function buildSsgSite(
  options: BuildSsgSiteOptions,
): Promise<BuildSsgSiteResult> {
  const incremental = options.incremental ?? false;
  const clean = incremental ? false : (options.clean ?? true);
  const outDir = clean
    ? await assertSafeSsgOutDir(options.outDir)
    : path.resolve(options.outDir);
  const trailingSlash = options.trailingSlash ?? 'always';
  const write404Fallback = options.write404Fallback ?? true;
  const emitHydrationData = options.emitHydrationData ?? false;
  const concurrency = normalizeSsgConcurrency(options.concurrency ?? 1);
  const assetManifestPath =
    options.assetManifestPath ?? DEFAULT_ASSET_MANIFEST_PATH;
  const allowNetwork = options.allowNetwork ?? false;
  const fetchImpl = options.fetch;

  if (clean) {
    await rm(outDir, { recursive: true, force: true });
  }
  const previousManifest = incremental
    ? await readPreviousSsgManifest(outDir)
    : null;
  const previousPagesByPath = new Map(
    (previousManifest?.pages ?? []).map((entry) => [entry.path, entry]),
  );
  await mkdir(outDir, { recursive: true });

  const strictHydrationSidecars = new Map<string, SsgHydrationSidecar>();
  const renderErrorsByPath = new Map<string, unknown>();
  const app = createFaceApp({
    faces: withSsgStrictHydrationSidecars(
      options.faces,
      strictHydrationSidecars,
    ),
    ...(options.canonicalOrigin !== undefined
      ? { canonicalOrigin: options.canonicalOrigin }
      : {}),
    observability: {
      onError: (error, context) => {
        if (context.mode === 'ssg' && context.phase === 'render') {
          renderErrorsByPath.set(context.path, error);
        }
      },
    },
  });
  const plannedPages = await planSsgPages(options.faces);

  const builtPages: SsgPageEntry[] = [];
  const failedRoutes: SsgFailedRoute[] = [];
  const skippedRoutes: SsgSkippedRoute[] = [];
  const htmlByPath = new Map<string, string>();

  const buildOutcomes = await withFetchGuard(
    {
      allowNetwork,
      ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
    },
    async () =>
      mapWithConcurrency(plannedPages, concurrency, (page) => {
        const previousEntry = previousPagesByPath.get(page.path);
        return buildSsgPage({
          app,
          page,
          outDir,
          trailingSlash,
          emitHydrationData,
          strictHydrationSidecars,
          incremental,
          ...(previousEntry !== undefined ? { previousEntry } : {}),
          allowNetwork,
          hasFetchOverride: fetchImpl !== undefined,
          takeRenderError: () => {
            const error = renderErrorsByPath.get(page.path);
            renderErrorsByPath.delete(page.path);
            return error;
          },
        });
      }),
  );

  for (const outcome of buildOutcomes) {
    if (outcome.ok) {
      builtPages.push(outcome.entry);
      if (outcome.skippedRoute !== undefined) {
        skippedRoutes.push(outcome.skippedRoute);
      }
      htmlByPath.set(outcome.entry.path, outcome.html);
      continue;
    }
    failedRoutes.push(outcome.failure);
  }

  builtPages.sort((left, right) => left.path.localeCompare(right.path));
  failedRoutes.sort((left, right) => left.path.localeCompare(right.path));
  skippedRoutes.sort((left, right) => left.path.localeCompare(right.path));

  let notFoundFile: string | undefined;
  if (write404Fallback) {
    const notFoundHtml = htmlByPath.get('/404') ?? DEFAULT_404_HTML;
    notFoundFile = '404.html';
    await writeOutFile(outDir, notFoundFile, notFoundHtml);
  }

  const manifest: SsgManifest = {
    version: 1,
    routePathPolicy: 'normalized',
    htmlOutputPolicy: 'index-or-html',
    trailingSlash,
    assetManifest: {
      format: 'vite',
      path: assetManifestPath,
    },
    pages: builtPages,
  };
  if (notFoundFile !== undefined) {
    manifest.notFoundFile = notFoundFile;
  }

  const manifestFile = SSG_MANIFEST_FILE;
  await writeOutFile(
    outDir,
    manifestFile,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  const result: BuildSsgSiteResult = {
    outDir,
    manifestFile,
    pages: builtPages,
    ...(notFoundFile !== undefined ? { notFoundFile } : {}),
    ...(skippedRoutes.length > 0 ? { skippedRoutes } : {}),
  };

  if (failedRoutes.length > 0) {
    const failedResult: BuildSsgSiteResult & {
      failedRoutes: SsgFailedRoute[];
    } = {
      ...result,
      failedRoutes,
    };
    throw new SsgBuildFailedError(failedResult);
  }

  return result;
}

export async function planSsgPages(
  faces: FaceModule[],
): Promise<PlannedPage[]> {
  const ssgFaces = faces
    .filter((face) => face.mode === 'ssg')
    .slice()
    .sort((left, right) =>
      normalizePath(left.route).localeCompare(normalizePath(right.route)),
    );

  const planned: PlannedPage[] = [];
  const seenPaths = new Set<string>();

  for (const face of ssgFaces) {
    const routePattern = normalizePath(face.route);
    const routeSegments = parseRouteSegments(routePattern);
    const hasDynamicSegments = routeSegments.some(
      (segment) => segment.kind !== 'static',
    );

    if (!hasDynamicSegments) {
      const pathForRoute = normalizePath(routePattern);
      if (seenPaths.has(pathForRoute)) {
        throw new Error(`duplicate SSG output path "${pathForRoute}"`);
      }
      seenPaths.add(pathForRoute);
      planned.push({ routePattern, path: pathForRoute });
      continue;
    }

    if (!face.generateStaticParams) {
      throw new Error(
        `SSG route "${routePattern}" has dynamic segments but no generateStaticParams()`,
      );
    }

    const paramsList = await face.generateStaticParams();
    const pathsForFace: string[] = [];
    for (const params of paramsList) {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new Error(
          `generateStaticParams() for route "${routePattern}" returned a non-object entry`,
        );
      }
      const resolvedPath = resolveRoutePath(
        routeSegments,
        params as Record<string, string>,
      );
      pathsForFace.push(resolvedPath);
    }

    pathsForFace.sort((left, right) => left.localeCompare(right));
    for (const pathForRoute of pathsForFace) {
      if (seenPaths.has(pathForRoute)) {
        throw new Error(`duplicate SSG output path "${pathForRoute}"`);
      }
      seenPaths.add(pathForRoute);
      planned.push({ routePattern, path: pathForRoute });
    }
  }

  return planned;
}

async function buildSsgPage(options: {
  app: FaceApp;
  page: PlannedPage;
  outDir: string;
  trailingSlash: SsgTrailingSlashPolicy;
  emitHydrationData: boolean;
  strictHydrationSidecars: Map<string, SsgHydrationSidecar>;
  incremental: boolean;
  previousEntry?: SsgPageEntry;
  allowNetwork: boolean;
  hasFetchOverride: boolean;
  takeRenderError: () => unknown;
}): Promise<SsgPageBuildOutcome> {
  const {
    app,
    page,
    outDir,
    trailingSlash,
    emitHydrationData,
    strictHydrationSidecars,
    incremental,
    previousEntry,
    allowNetwork,
    hasFetchOverride,
    takeRenderError,
  } = options;

  try {
    const response = await app.handle({ method: 'GET', path: page.path });
    if (response.status >= 500) {
      const renderError = takeRenderError();
      if (renderError !== undefined) {
        throw new SsgRouteBuildError(
          `SSG route "${page.path}" failed during render: ${errorMessage(renderError)}`,
          response.status,
        );
      }
      const networkHint =
        !allowNetwork && !hasFetchOverride
          ? ' Network access is disabled by default during SSG; mock fetch or set allowNetwork:true.'
          : '';
      throw new SsgRouteBuildError(
        `SSG route "${page.path}" returned status ${response.status}.${networkHint}`,
        response.status,
      );
    }
    if (response.isBase64) {
      throw new SsgRouteBuildError(
        `SSG route "${page.path}" returned isBase64=true; only text/html responses are supported`,
      );
    }

    const body = await collectBody(response.body);
    const html = new TextDecoder().decode(body);
    const file = ssgFilePathForRoute(page.path, trailingSlash);
    const contentType =
      firstHeaderValue(response.headers, 'content-type') ??
      'text/html; charset=utf-8';

    const strictHydrationSidecar = strictHydrationSidecars.get(page.path);
    let hydrationDataFile: string | undefined;
    let hydrationDataContent: string | undefined;
    if (strictHydrationSidecar !== undefined) {
      hydrationDataFile = ssgHydrationDataFilePathForRoute(page.path);
      hydrationDataContent = `${safeJson(strictHydrationSidecar.data)}\n`;
    } else if (emitHydrationData) {
      const hydrationJson = extractHydrationDataJson(html);
      if (hydrationJson !== null) {
        hydrationDataFile = ssgHydrationDataFilePathForRoute(page.path);
        hydrationDataContent = `${hydrationJson}\n`;
      }
    }

    const contentHash = hashSsgRenderedOutput(html, hydrationDataContent);
    const entry: SsgPageEntry = {
      routePattern: page.routePattern,
      path: page.path,
      file,
      status: response.status,
      contentType,
      contentHash,
    };
    if (hydrationDataFile !== undefined) {
      entry.hydrationDataFile = hydrationDataFile;
    }

    const skippedRoute = await ssgSkippedRouteIfUnchanged({
      incremental,
      outDir,
      entry,
      html,
      ...(hydrationDataContent !== undefined ? { hydrationDataContent } : {}),
      ...(previousEntry !== undefined ? { previousEntry } : {}),
    });

    if (skippedRoute === undefined) {
      await writeOutFile(outDir, file, html);
      if (
        hydrationDataFile !== undefined &&
        hydrationDataContent !== undefined
      ) {
        await writeOutFile(outDir, hydrationDataFile, hydrationDataContent);
      }
    }

    return {
      ok: true,
      entry,
      html,
      ...(skippedRoute !== undefined ? { skippedRoute } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      failure: failedRouteForError(page, error),
    };
  }
}

function withSsgStrictHydrationSidecars(
  faces: FaceModule[],
  sidecars: Map<string, SsgHydrationSidecar>,
): FaceModule[] {
  return faces.map((face) => {
    if (face.mode !== 'ssg') return face;

    return {
      ...face,
      render: async (ctx, data) => {
        const out = await face.render(ctx, data);
        if (!requiresSsgStrictHydrationSidecar(out)) return out;

        const routePath = normalizePath(ctx.request.path);
        const hydrationDataFile = ssgHydrationDataFilePathForRoute(routePath);
        sidecars.set(routePath, { data: out.hydration.data });

        return {
          ...out,
          hydration: externalizeSsgHydration(
            out.hydration,
            `/${hydrationDataFile}`,
          ),
        };
      },
    };
  });
}

function requiresSsgStrictHydrationSidecar(
  out: FaceRenderResult,
): out is FaceRenderResult & { hydration: FaceInlineHydration } {
  return (
    out.csp?.inlineScripts === false &&
    out.hydration !== undefined &&
    out.hydration.type !== 'external'
  );
}

function externalizeSsgHydration(
  hydration: FaceInlineHydration,
  dataUrl: string,
): FaceHydration {
  return {
    type: 'external',
    data: hydration.data,
    dataUrl,
    bootstrapModule: hydration.bootstrapModule,
  };
}

function failedRouteForError(
  page: PlannedPage,
  error: unknown,
): SsgFailedRoute {
  const failure: SsgFailedRoute = {
    routePattern: page.routePattern,
    path: page.path,
    message: errorMessage(error),
  };
  if (error instanceof SsgRouteBuildError && error.status !== undefined) {
    failure.status = error.status;
  }
  return failure;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function formatSsgBuildFailureMessage(failedRoutes: SsgFailedRoute[]): string {
  const routeWord = failedRoutes.length === 1 ? 'route' : 'routes';
  const routeList = failedRoutes.map((route) => route.path).join(', ');
  const routeMessages = failedRoutes
    .map((route) => `${route.path}: ${route.message}`)
    .join('\n');
  return `SSG build failed for ${failedRoutes.length} ${routeWord}: ${routeList}\n${routeMessages}`;
}

async function readPreviousSsgManifest(
  outDir: string,
): Promise<SsgManifest | null> {
  const manifestPath = path.resolve(outDir, SSG_MANIFEST_FILE);
  let raw: string;
  try {
    raw = await readFile(manifestPath, 'utf8');
  } catch (error) {
    if (errorHasCode(error, 'ENOENT')) return null;
    throw error;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<SsgManifest>;
    if (parsed.version !== 1 || !Array.isArray(parsed.pages)) return null;
    return parsed as SsgManifest;
  } catch {
    return null;
  }
}

function hashSsgRenderedOutput(
  html: string,
  hydrationDataContent: string | undefined,
): string {
  const hash = createHash('sha256');
  hash.update('facetheory:ssg-output:v1\0html\0');
  hash.update(html);
  hash.update('\0hydration-data\0');
  if (hydrationDataContent !== undefined) {
    hash.update(hydrationDataContent);
  }
  return `sha256-${hash.digest('hex')}`;
}

async function ssgSkippedRouteIfUnchanged(options: {
  incremental: boolean;
  outDir: string;
  entry: SsgPageEntry;
  html: string;
  hydrationDataContent?: string;
  previousEntry?: SsgPageEntry;
}): Promise<SsgSkippedRoute | undefined> {
  const {
    incremental,
    outDir,
    entry,
    html,
    hydrationDataContent,
    previousEntry,
  } = options;

  if (!incremental) return undefined;
  if (entry.contentHash === undefined) return undefined;
  if (previousEntry?.contentHash !== entry.contentHash) return undefined;
  if (previousEntry.file !== entry.file) return undefined;
  if (previousEntry.hydrationDataFile !== entry.hydrationDataFile) {
    return undefined;
  }
  if (!(await ssgOutputFileMatches(outDir, entry.file, html))) {
    return undefined;
  }
  if (entry.hydrationDataFile !== undefined) {
    if (hydrationDataContent === undefined) return undefined;
    if (
      !(await ssgOutputFileMatches(
        outDir,
        entry.hydrationDataFile,
        hydrationDataContent,
      ))
    ) {
      return undefined;
    }
  }

  const skippedRoute: SsgSkippedRoute = {
    routePattern: entry.routePattern,
    path: entry.path,
    file: entry.file,
    reason: 'content-hash-match',
    contentHash: entry.contentHash,
  };
  if (entry.hydrationDataFile !== undefined) {
    skippedRoute.hydrationDataFile = entry.hydrationDataFile;
  }
  return skippedRoute;
}

async function ssgOutputFileMatches(
  outDir: string,
  relativePath: string,
  expectedContent: string,
): Promise<boolean> {
  const absolutePath = path.resolve(outDir, relativePath);
  assertSafeSsgOutputPath(outDir, relativePath, absolutePath);
  try {
    return (await readFile(absolutePath, 'utf8')) === expectedContent;
  } catch (error) {
    if (errorHasCode(error, 'ENOENT')) return false;
    throw error;
  }
}

function errorHasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

export function ssgFilePathForRoute(
  routePath: string,
  trailingSlash: SsgTrailingSlashPolicy = 'always',
): string {
  const normalized = normalizePath(routePath);
  if (normalized === '/') return 'index.html';

  const stripped = trimOuterSlashes(normalized);
  if (!stripped) return 'index.html';
  if (trailingSlash === 'never') return `${stripped}.html`;
  return `${stripped}/index.html`;
}

export function ssgHydrationDataFilePathForRoute(routePath: string): string {
  const normalized = normalizePath(routePath);
  const stripped = trimOuterSlashes(normalized);
  if (!stripped) return '_facetheory/data/index.json';
  return `_facetheory/data/${stripped}.json`;
}

function parseRouteSegments(routePattern: string): SsgRouteSegment[] {
  const normalized = normalizePath(routePattern);
  if (normalized === '/') return [];

  const parts = trimLeadingSlashes(normalized).split('/');
  return parts.map((part) => {
    if (part.startsWith('{') && part.endsWith('}')) {
      const token = part.slice(1, -1);
      if (token.endsWith('+'))
        return { kind: 'proxy_plus', value: token.slice(0, -1) };
      if (token.endsWith('*'))
        return { kind: 'proxy_star', value: token.slice(0, -1) };
      return { kind: 'param', value: token };
    }
    assertSafeSsgPathSegment(part, `route "${routePattern}"`);
    return { kind: 'static', value: part };
  });
}

function resolveRoutePath(
  segments: SsgRouteSegment[],
  params: Record<string, string>,
): string {
  if (segments.length === 0) return '/';

  const pathParts: string[] = [];

  for (const segment of segments) {
    if (segment.kind === 'static') {
      pathParts.push(segment.value);
      continue;
    }

    const rawValue = params[segment.value];
    const value = rawValue === undefined ? '' : String(rawValue);

    if (segment.kind === 'proxy_plus') {
      if (!value) {
        throw new Error(`missing required proxy param "${segment.value}"`);
      }
      const proxyParts = value.split('/').filter((part) => part.length > 0);
      if (proxyParts.length === 0) {
        throw new Error(`missing required proxy param "${segment.value}"`);
      }
      proxyParts.forEach((part) =>
        assertSafeSsgPathSegment(part, `param "${segment.value}"`),
      );
      pathParts.push(...proxyParts.map((part) => encodeURIComponent(part)));
      continue;
    }

    if (segment.kind === 'proxy_star') {
      if (!value) continue;
      const proxyParts = value.split('/').filter((part) => part.length > 0);
      proxyParts.forEach((part) =>
        assertSafeSsgPathSegment(part, `param "${segment.value}"`),
      );
      pathParts.push(...proxyParts.map((part) => encodeURIComponent(part)));
      continue;
    }

    if (!value) {
      throw new Error(`missing required route param "${segment.value}"`);
    }
    assertSafeSsgPathSegment(value, `param "${segment.value}"`);
    pathParts.push(encodeURIComponent(value));
  }

  if (pathParts.length === 0) return '/';
  return `/${pathParts.join('/')}`;
}

async function collectBody(body: FaceBody): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;

  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    total += chunk.length;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function firstHeaderValue(headers: FaceHeaders, key: string): string | null {
  const values = headers[key] ?? headers[key.toLowerCase()] ?? [];
  if (!values.length) return null;
  return values[0] ?? null;
}

async function writeOutFile(
  outDir: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const absolutePath = path.resolve(outDir, relativePath);
  assertSafeSsgOutputPath(outDir, relativePath, absolutePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content);
}

function assertSafeSsgPathSegment(segment: string, source: string): void {
  if (segment === '.' || segment === '..') {
    throw new Error(
      `SSG ${source} contains prohibited dot-segment "${segment}"; generateStaticParams() values must not escape the output root`,
    );
  }
}

function assertSafeSsgOutputPath(
  outDir: string,
  relativePath: string,
  absolutePath: string,
): void {
  const normalizedRelative = relativePath.replaceAll('\\', '/');
  for (const segment of normalizedRelative.split('/')) {
    if (!segment) continue;
    assertSafeSsgPathSegment(segment, `output path "${relativePath}"`);
  }

  const relativeToOutDir = path.relative(outDir, absolutePath);
  if (
    !relativeToOutDir ||
    relativeToOutDir === '..' ||
    relativeToOutDir.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToOutDir)
  ) {
    throw new Error(
      `SSG output path "${relativePath}" escapes outDir "${outDir}"`,
    );
  }
}

function extractHydrationDataJson(html: string): string | null {
  const match = html.match(
    /<script[^>]*id=(?:"|')__FACETHEORY_DATA__(?:"|')[^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!match) return null;
  const json = match[1]?.trim() ?? '';
  return json.length > 0 ? json : null;
}

function normalizeSsgConcurrency(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('SSG concurrency must be a positive integer');
  }
  return value;
}

async function mapWithConcurrency<T, U>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  if (items.length === 0) return [];

  const results = new Array<U>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index] as T, index);
    }
  }

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      await worker();
    }),
  );
  return results;
}

async function withFetchGuard<T>(
  options: { allowNetwork: boolean; fetch?: typeof fetch },
  fn: () => Promise<T>,
): Promise<T> {
  const globalRef = globalThis as { fetch?: typeof fetch };
  const originalFetch = globalRef.fetch;

  const explicitFetch = options.fetch;
  const hasExplicitFetch = explicitFetch !== undefined;
  const shouldBlockNetwork = !options.allowNetwork && !hasExplicitFetch;

  if (explicitFetch !== undefined) {
    globalRef.fetch = explicitFetch;
  } else if (shouldBlockNetwork) {
    globalRef.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const target =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      throw new Error(
        `SSG network access is disabled. Mock fetch in buildSsgSite() or set allowNetwork:true (attempted "${target}")`,
      );
    };
  }

  try {
    return await fn();
  } finally {
    if (originalFetch !== undefined) {
      globalRef.fetch = originalFetch;
    } else {
      delete globalRef.fetch;
    }
  }
}
