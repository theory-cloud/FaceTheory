import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { FaceApp, HtmlStore, ViteManifest } from '@theory-cloud/facetheory';

import { handleWithExampleHydrationSession } from '../example-hydration-session.js';
import { createExampleIsrStores } from '../local-storage.js';

async function loadManifest(): Promise<ViteManifest> {
  const manifestPath = path.resolve(
    'examples/vite-strict-csp-svelte/dist/client/.vite/manifest.json',
  );
  const raw = await readFile(manifestPath, 'utf8');
  return JSON.parse(raw) as ViteManifest;
}

function contentTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

function decodeUrlPath(urlPath: string): string | null {
  try {
    return decodeURIComponent(urlPath);
  } catch {
    return null;
  }
}

function parseRequestTarget(
  requestTarget: string,
): { path: string; appPath: string } | null {
  try {
    const parsed = new URL(requestTarget, 'http://localhost');
    return {
      path: parsed.pathname,
      appPath: `${parsed.pathname}${parsed.search}`,
    };
  } catch {
    return null;
  }
}

async function readStaticFile(
  root: string,
  urlPath: string,
): Promise<{ body: Uint8Array; type: string } | null> {
  const decoded = decodeUrlPath(urlPath);
  if (!decoded?.startsWith('/')) return null;
  if (decoded.includes('\0')) return null;

  const safePath = decoded.replaceAll('\\', '/');
  if (safePath.includes('..')) return null;

  const filePath = path.resolve(root, `.${safePath}`);
  const rootPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (!filePath.startsWith(rootPrefix)) return null;

  try {
    const body = await readFile(filePath);
    return { body, type: contentTypeForPath(filePath) };
  } catch {
    return null;
  }
}

async function main() {
  const manifest = await loadManifest();
  const serverEntryPath = path.resolve(
    'examples/vite-strict-csp-svelte/dist/server/entry-server.js',
  );
  const serverMod = (await import(pathToFileURL(serverEntryPath).href)) as {
    createViteStrictCspSvelteExampleApp: (
      manifest: ViteManifest,
      options?: { htmlStore?: HtmlStore },
    ) => FaceApp;
  };

  const exampleStores = createExampleIsrStores();
  const app = serverMod.createViteStrictCspSvelteExampleApp(
    manifest,
    exampleStores ? { htmlStore: exampleStores.htmlStore } : {},
  );

  const server = http.createServer(async (req, res) => {
    if (!req.url) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const requestTarget = parseRequestTarget(req.url);
    if (!requestTarget) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const requestPath = requestTarget.path;

    const clientRoot = path.resolve(
      'examples/vite-strict-csp-svelte/dist/client',
    );
    if (
      requestPath.startsWith('/assets/') ||
      requestPath.startsWith('/.vite/')
    ) {
      const staticFile = await readStaticFile(clientRoot, requestPath);
      if (!staticFile) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'content-type': staticFile.type });
      res.end(staticFile.body);
      return;
    }

    // The strict-CSP sidecar is bound to a per-visitor session: the transport
    // establishes (or accepts) it, hands the app a request that carries it, and
    // emits the Set-Cookie. A replay without the cookie cannot match the token's
    // request variant, so the framework answers 404 instead of the payload.
    const resp = await handleWithExampleHydrationSession(app, {
      method: req.method ?? 'GET',
      path: requestTarget.appPath,
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([name, value]) => [
          name,
          Array.isArray(value) ? value.map(String) : value ? [String(value)] : [],
        ]),
      ),
    });
    res.writeHead(
      resp.status,
      Object.fromEntries(
        Object.entries(resp.headers).map(([k, v]) => [
          k,
          v.length === 1 ? (v[0] as string) : v,
        ]),
      ),
    );

    if (resp.body instanceof Uint8Array) {
      res.end(resp.body);
      return;
    }

    for await (const chunk of resp.body) {
      res.write(chunk);
    }
    res.end();
  });

  const port = Number(process.env.PORT ?? 4178);
  server.listen(port, '127.0.0.1', () => {
    console.log(`listening on http://localhost:${port}/`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
