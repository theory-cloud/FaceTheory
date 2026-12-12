import assert from 'node:assert/strict';
import test from 'node:test';

import { JSDOM } from 'jsdom';

import {
  applyFaceNavigationSnapshot,
  DEFAULT_FACE_VIEW_SELECTOR,
  fetchFaceNavigationSnapshot,
  loadFaceNavigationHydrationData,
  loadFaceNavigationModule,
  parseFaceNavigationSnapshot,
  readFaceHydrationData,
  readFaceHydrationDataUrl,
  startFaceNavigation,
} from '../../src/spa.js';

async function flushEventLoop(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('spa helpers: parse FaceTheory documents into navigation snapshots', () => {
  const html = `<!doctype html>
    <html data-theme="night" lang="fr">
      <head>
        <title>Next</title>
        <meta content="next page" name="description">
        <script id="__FACETHEORY_DATA__" type="application/json">{"page":"next"}</script>
        <script src="/assets/entry-client.js" type="module"></script>
      </head>
      <body class="page-shell">
        <main data-facetheory-view><h1>Next Page</h1></main>
      </body>
    </html>`;

  const dom = new JSDOM(html, { url: 'http://localhost/next' });

  try {
    assert.deepEqual(readFaceHydrationData(dom.window.document), { page: 'next' });

    const snapshot = parseFaceNavigationSnapshot(html, {
      parser: new dom.window.DOMParser(),
      url: 'http://localhost/next',
      viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    });

    assert.equal(snapshot.url, 'http://localhost/next');
    assert.equal(snapshot.title, 'Next');
    assert.deepEqual(snapshot.htmlAttrs, { 'data-theme': 'night', lang: 'fr' });
    assert.deepEqual(snapshot.bodyAttrs, { class: 'page-shell' });
    assert.equal(snapshot.viewHtml?.trim(), '<h1>Next Page</h1>');
    assert.deepEqual(snapshot.hydration, {
      bootstrapModule: '/assets/entry-client.js',
      data: { page: 'next' },
    });
  } finally {
    dom.window.close();
  }
});

test('spa helpers: parse external hydration metadata without inline data', () => {
  const html = `<!doctype html>
    <html lang="en">
      <head>
        <title>External</title>
        <link id="__FACETHEORY_DATA_URL__" rel="facetheory-hydration" href="/_facetheory/hydration/next.json" type="application/json">
        <script src="/assets/entry-client.js" type="module"></script>
      </head>
      <body>
        <main data-facetheory-view><h1>External Page</h1></main>
      </body>
    </html>`;

  const dom = new JSDOM(html, { url: 'http://localhost/next' });

  try {
    assert.equal(readFaceHydrationData(dom.window.document), null);
    assert.equal(
      readFaceHydrationDataUrl(dom.window.document),
      '/_facetheory/hydration/next.json',
    );

    const snapshot = parseFaceNavigationSnapshot(html, {
      parser: new dom.window.DOMParser(),
      url: 'http://localhost/next',
      viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    });

    assert.deepEqual(snapshot.hydration, {
      type: 'external',
      data: undefined,
      dataUrl: '/_facetheory/hydration/next.json',
      bootstrapModule: '/assets/entry-client.js',
    });
  } finally {
    dom.window.close();
  }
});

test('spa helpers: treats spoofed inline hydration markers as absent', async () => {
  for (const marker of [
    '<div id="__FACETHEORY_DATA__">{"page":"spoofed-div"}</div>',
    '<script id="__FACETHEORY_DATA__" type="text/plain">{"page":"spoofed-type"}</script>',
  ]) {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>External</title>
          ${marker}
          <link id="__FACETHEORY_DATA_URL__" rel="facetheory-hydration" href="/_facetheory/hydration/next.json" type="application/json">
          <script src="/assets/entry-client.js" type="module"></script>
        </head>
        <body>
          <main data-facetheory-view><h1>External Page</h1></main>
        </body>
      </html>`;
    const dom = new JSDOM(html, { url: 'http://localhost/next' });

    try {
      assert.equal(readFaceHydrationData(dom.window.document), null);

      const snapshot = parseFaceNavigationSnapshot(html, {
        parser: new dom.window.DOMParser(),
        url: 'http://localhost/next',
        viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
      });

      assert.deepEqual(snapshot.hydration, {
        type: 'external',
        data: undefined,
        dataUrl: '/_facetheory/hydration/next.json',
        bootstrapModule: '/assets/entry-client.js',
      });

      const fetched: string[] = [];
      const loaded = await loadFaceNavigationHydrationData(snapshot, {
        allowedOrigin: 'http://localhost',
        fetcher: async (input) => {
          fetched.push(String(input));
          return new Response(JSON.stringify({ page: 'external-next' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      assert.deepEqual(fetched, ['http://localhost/_facetheory/hydration/next.json']);
      assert.deepEqual(loaded.hydration, {
        type: 'external',
        data: { page: 'external-next' },
        dataUrl: '/_facetheory/hydration/next.json',
        bootstrapModule: '/assets/entry-client.js',
      });
    } finally {
      dom.window.close();
    }
  }
});

test('spa helpers: load external hydration data before module hydration', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    const snapshot = parseFaceNavigationSnapshot(
      `<!doctype html>
        <html lang="en">
          <head>
            <title>External</title>
            <link rel="facetheory-hydration" href="/_facetheory/hydration/next.json" type="application/json">
            <script src="/assets/entry-client.js" type="module"></script>
          </head>
          <body>
            <main data-facetheory-view><h1>External Page</h1></main>
          </body>
        </html>`,
      {
        parser: new dom.window.DOMParser(),
        url: 'http://localhost/next',
        viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
      },
    );

    await assert.rejects(
      loadFaceNavigationModule(snapshot, { document: dom.window.document }),
      /external hydration data must be loaded/,
    );

    const fetched: string[] = [];
    const loaded = await loadFaceNavigationHydrationData(snapshot, {
      allowedOrigin: 'http://localhost',
      fetcher: async (input) => {
        fetched.push(String(input));
        return new Response(JSON.stringify({ page: 'external' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    assert.deepEqual(fetched, ['http://localhost/_facetheory/hydration/next.json']);
    assert.deepEqual(loaded.hydration, {
      type: 'external',
      data: { page: 'external' },
      dataUrl: '/_facetheory/hydration/next.json',
      bootstrapModule: '/assets/entry-client.js',
    });
  } finally {
    dom.window.close();
  }
});

test('spa helpers: apply snapshots preserves the shell when a view container exists', () => {
  const currentDom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head>
          <title>Home</title>
          <meta content="home" name="description">
        </head>
        <body class="home-shell">
          <nav id="nav">Persistent Nav</nav>
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  try {
    const nextSnapshot = parseFaceNavigationSnapshot(
      `<!doctype html>
        <html data-theme="night" lang="fr">
          <head>
            <title>Next</title>
            <link href="/assets/next.css" rel="stylesheet">
            <script id="__FACETHEORY_DATA__" type="application/json">{"page":"next"}</script>
            <script src="/assets/entry-client.js" type="module"></script>
          </head>
          <body class="next-shell">
            <header>Fresh shell that should not replace current nav</header>
            <main data-facetheory-view><p>Next</p></main>
          </body>
        </html>`,
      {
        // The fixture stands in for a destination that declared no
        // Content-Security-Policy; the snapshot records that verdict and stays
        // injectable.
        contentSecurityPolicy: null,
        parser: new currentDom.window.DOMParser(),
        url: 'http://localhost/next',
        viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
      },
    );

    applyFaceNavigationSnapshot(nextSnapshot, {
      document: currentDom.window.document,
      viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    });

    assert.equal(currentDom.window.document.title, 'Next');
    assert.equal(currentDom.window.document.documentElement.getAttribute('data-theme'), 'night');
    assert.equal(currentDom.window.document.body.getAttribute('class'), 'next-shell');
    assert.equal(currentDom.window.document.getElementById('nav')?.textContent, 'Persistent Nav');
    assert.equal(
      currentDom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Next',
    );
    assert.ok(currentDom.window.document.head.innerHTML.includes('/assets/next.css'));
    assert.ok(
      currentDom.window.document.getElementById('__FACETHEORY_DATA__')?.textContent?.includes(
        '"page":"next"',
      ),
    );
    assert.ok(!currentDom.window.document.head.innerHTML.includes('/assets/entry-client.js'));
  } finally {
    currentDom.window.close();
  }
});

test('spa helpers: startFaceNavigation intercepts links and invokes hydration hooks', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <nav><a href="/next" id="next-link">Next</a></nav>
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );
  dom.window.scrollTo = (() => {}) as typeof dom.window.scrollTo;

  const fetched: string[] = [];
  const hydrated: Array<{ data: unknown; text: string | null; url: string }> = [];

  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    fetcher: async (input) => {
      fetched.push(String(input));
      return new Response(
        `<!doctype html>
          <html data-theme="night" lang="en">
            <head>
              <title>Next</title>
              <script id="__FACETHEORY_DATA__" type="application/json">{"page":"next"}</script>
              <script src="/assets/entry-client.js" type="module"></script>
            </head>
            <body class="shell-next">
              <nav><a href="/next" id="next-link">Next</a></nav>
              <main data-facetheory-view><p>Next Page</p></main>
            </body>
          </html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
    importModule: async () => ({
      hydrateFaceNavigation: async (context) => {
        hydrated.push({
          data: context.data,
          text: context.view?.textContent?.trim() ?? null,
          url: context.url.toString(),
        });
      },
    }),
  });

  try {
    const link = dom.window.document.getElementById('next-link');
    assert.ok(link instanceof dom.window.HTMLAnchorElement);

    link.dispatchEvent(
      new dom.window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
      }),
    );

    await flushEventLoop();

    assert.deepEqual(fetched, ['http://localhost/next']);
    assert.equal(dom.window.location.pathname, '/next');
    assert.equal(dom.window.document.title, 'Next');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Next Page',
    );
    assert.deepEqual(hydrated, [
      {
        data: { page: 'next' },
        text: 'Next Page',
        url: 'http://localhost/next',
      },
    ]);
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation loads external hydration before DOM mutation', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <nav><a href="/next" id="next-link">Next</a></nav>
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );
  dom.window.scrollTo = (() => {}) as typeof dom.window.scrollTo;

  const fetched: Array<{ init: RequestInit | undefined; input: string }> = [];
  const hydrated: Array<{ data: unknown; text: string | null; url: string }> = [];

  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    hydrationRequestInit: {
      credentials: 'include',
      headers: { 'x-hydration': 'custom' },
    },
    fetcher: async (input, init) => {
      fetched.push({ input: String(input), init });
      if (String(input).endsWith('/_facetheory/hydration/next.json')) {
        return new Response(JSON.stringify({ page: 'external-next' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        `<!doctype html>
          <html data-theme="night" lang="en">
            <head>
              <title>Next</title>
              <link rel="facetheory-hydration" href="/_facetheory/hydration/next.json" type="application/json">
              <script src="/assets/entry-client.js" type="module"></script>
            </head>
            <body class="shell-next">
              <nav><a href="/next" id="next-link">Next</a></nav>
              <main data-facetheory-view><p>Next Page</p></main>
            </body>
          </html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
    importModule: async () => ({
      hydrateFaceNavigation: async (context) => {
        hydrated.push({
          data: context.data,
          text: context.view?.textContent?.trim() ?? null,
          url: context.url.toString(),
        });
      },
    }),
  });

  try {
    const link = dom.window.document.getElementById('next-link');
    assert.ok(link instanceof dom.window.HTMLAnchorElement);

    link.dispatchEvent(
      new dom.window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
      }),
    );

    await flushEventLoop();

    assert.deepEqual(
      fetched.map((entry) => entry.input),
      ['http://localhost/next', 'http://localhost/_facetheory/hydration/next.json'],
    );
    assert.equal(
      (fetched[0]?.init?.headers as Record<string, string> | undefined)?.accept,
      'text/html,application/xhtml+xml',
    );
    assert.equal(fetched[1]?.init?.credentials, 'include');
    assert.equal(
      (fetched[1]?.init?.headers as Record<string, string> | undefined)?.accept,
      'application/json',
    );
    assert.equal(
      (fetched[1]?.init?.headers as Record<string, string> | undefined)?.['x-hydration'],
      'custom',
    );
    assert.equal(dom.window.location.pathname, '/next');
    assert.equal(dom.window.document.title, 'Next');
    assert.deepEqual(hydrated, [
      {
        data: { page: 'external-next' },
        text: 'Next Page',
        url: 'http://localhost/next',
      },
    ]);
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation can opt out of external hydration loading', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );
  dom.window.scrollTo = (() => {}) as typeof dom.window.scrollTo;

  const fetched: string[] = [];
  const rendered: Array<{ data: unknown; hydrationData: unknown }> = [];
  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    loadExternalHydration: false,
    fetcher: async (input) => {
      fetched.push(String(input));
      return new Response(
        `<!doctype html>
          <html lang="en">
            <head>
              <title>Next</title>
              <link rel="facetheory-hydration" href="/_facetheory/hydration/next.json" type="application/json">
              <script src="/assets/entry-client.js" type="module"></script>
            </head>
            <body class="shell-next">
              <main data-facetheory-view><p>Next Page</p></main>
            </body>
          </html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
    render: (snapshot, context) => {
      rendered.push({
        data: context.data,
        hydrationData: snapshot.hydration?.data,
      });
    },
  });

  try {
    await controller.navigate('/next');

    assert.deepEqual(fetched, ['http://localhost/next']);
    assert.deepEqual(rendered, [
      {
        data: null,
        hydrationData: undefined,
      },
    ]);
    assert.equal(dom.window.location.pathname, '/next');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation rejects cross-origin programmatic navigation', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  let fetchCalls = 0;
  const errors: string[] = [];
  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    fetcher: async () => {
      fetchCalls += 1;
      return new Response('<!doctype html><html><head><title>Ignored</title></head><body></body></html>');
    },
    onError: (error) => {
      errors.push(error instanceof Error ? error.message : String(error));
    },
  });

  try {
    await assert.rejects(
      controller.navigate('https://evil.example/next'),
      /FaceTheory SPA navigation requires same-origin URLs/,
    );

    assert.equal(fetchCalls, 0);
    assert.equal(errors.length, 1);
    assert.equal(dom.window.location.href, 'http://localhost/');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation rejects redirected cross-origin snapshots before DOM mutation', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    onError: () => {},
    fetcher: async () =>
      ({
        ok: true,
        status: 200,
        url: 'https://evil.example/next',
        text: async () =>
          '<!doctype html><html><head><title>Redirected</title></head><body><main data-facetheory-view><p>Bad</p></main></body></html>',
      }) as Response,
  });

  try {
    await assert.rejects(
      controller.navigate('/next'),
      /FaceTheory SPA navigation fetch resolved cross-origin/,
    );

    assert.equal(dom.window.location.href, 'http://localhost/');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation rejects remote hydration modules before DOM mutation', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    onError: () => {},
    fetcher: async () =>
      new Response(
        `<!doctype html>
          <html lang="en">
            <head>
              <title>Next</title>
              <script id="__FACETHEORY_DATA__" type="application/json">{"page":"next"}</script>
              <script src="https://evil.example/assets/entry-client.js" type="module"></script>
            </head>
            <body class="shell-next">
              <main data-facetheory-view><p>Next Page</p></main>
            </body>
          </html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      ),
  });

  try {
    await assert.rejects(
      controller.navigate('/next'),
      /FaceTheory SPA hydration module resolved cross-origin/,
    );

    assert.equal(dom.window.location.href, 'http://localhost/');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation rejects cross-origin hydration data before DOM mutation', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  const fetched: string[] = [];
  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    onError: () => {},
    fetcher: async (input) => {
      fetched.push(String(input));
      return new Response(
        `<!doctype html>
          <html lang="en">
            <head>
              <title>Next</title>
              <link rel="facetheory-hydration" href="https://evil.example/data.json" type="application/json">
              <script src="/assets/entry-client.js" type="module"></script>
            </head>
            <body class="shell-next">
              <main data-facetheory-view><p>Next Page</p></main>
            </body>
          </html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
  });

  try {
    await assert.rejects(
      controller.navigate('/next'),
      /FaceTheory SPA hydration data resolved cross-origin/,
    );

    assert.deepEqual(fetched, ['http://localhost/next']);
    assert.equal(dom.window.location.href, 'http://localhost/');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation fails closed on invalid external hydration data', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    onError: () => {},
    fetcher: async (input) => {
      if (String(input).endsWith('/_facetheory/hydration/bad.json')) {
        return new Response('not-json', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        `<!doctype html>
          <html lang="en">
            <head>
              <title>Next</title>
              <link rel="facetheory-hydration" href="/_facetheory/hydration/bad.json" type="application/json">
              <script src="/assets/entry-client.js" type="module"></script>
            </head>
            <body class="shell-next">
              <main data-facetheory-view><p>Next Page</p></main>
            </body>
          </html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    },
  });

  try {
    await assert.rejects(
      controller.navigate('/next'),
      /hydration data response was not valid JSON/,
    );

    assert.equal(dom.window.location.href, 'http://localhost/');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: loadFaceNavigationModule rejects cross-origin bootstrap modules', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );

  try {
    const snapshot = parseFaceNavigationSnapshot(
      `<!doctype html>
        <html lang="en">
          <head>
            <title>Next</title>
            <script id="__FACETHEORY_DATA__" type="application/json">{"page":"next"}</script>
            <script src="https://evil.example/assets/entry-client.js" type="module"></script>
          </head>
          <body class="shell-next">
            <main data-facetheory-view><p>Next Page</p></main>
          </body>
        </html>`,
      {
        // The fixture stands in for a destination that declared no
        // Content-Security-Policy; the snapshot records that verdict and stays
        // injectable.
        contentSecurityPolicy: null,
        parser: new dom.window.DOMParser(),
        url: 'http://localhost/next',
        viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
      },
    );

    await assert.rejects(
      loadFaceNavigationModule(snapshot, { document: dom.window.document }),
      /FaceTheory SPA hydration module resolved cross-origin/,
    );
  } finally {
    dom.window.close();
  }
});

test('spa helpers: head sync drops id-only hydration markers and never revives live scripts', async () => {
  const currentDom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body><main data-facetheory-view><p>Home</p></main></body>
      </html>`,
    { runScripts: 'dangerously', url: 'http://localhost/' },
  );
  const win = currentDom.window as unknown as Window & {
    __facetheoryHeadSyncExecuted?: string[];
  };
  win.__facetheoryHeadSyncExecuted = [];

  try {
    const nextSnapshot = parseFaceNavigationSnapshot(
      `<!doctype html>
        <html lang="en">
          <head>
            <title>Next</title>
            <script id="__FACETHEORY_DATA__">window.__facetheoryHeadSyncExecuted.push('id-only')</script>
            <script type="text/javascript">window.__facetheoryHeadSyncExecuted.push('classic')</script>
            <script type="application/ld+json">{"@type":"WebPage","name":"Next"}</script>
            <meta content="next" name="description">
          </head>
          <body><main data-facetheory-view><p>Next</p></main></body>
        </html>`,
      {
        // The fixture stands in for a destination that declared no
        // Content-Security-Policy; the snapshot records that verdict and stays
        // injectable.
        contentSecurityPolicy: null,
        parser: new currentDom.window.DOMParser(),
        url: 'http://localhost/next',
        viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
      },
    );

    applyFaceNavigationSnapshot(nextSnapshot, {
      document: currentDom.window.document,
      viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    });
    await flushEventLoop();

    const doc = currentDom.window.document;
    assert.deepEqual(win.__facetheoryHeadSyncExecuted, []);
    assert.equal(doc.getElementById('__FACETHEORY_DATA__'), null);
    assert.equal(readFaceHydrationData(doc), null);
    assert.equal(doc.head.querySelectorAll('script').length, 1);
    assert.equal(
      doc.head.querySelector('script')?.getAttribute('type'),
      'application/ld+json',
    );
    assert.equal(doc.title, 'Next');
    assert.equal(
      doc.head.querySelector('meta[name="description"]')?.getAttribute('content'),
      'next',
    );
    assert.equal(doc.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent, 'Next');
  } finally {
    currentDom.window.close();
  }
});

test('spa helpers: head sync keeps typed JSON hydration markers readable and inert', async () => {
  const currentDom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body><main data-facetheory-view><p>Home</p></main></body>
      </html>`,
    { runScripts: 'dangerously', url: 'http://localhost/' },
  );

  try {
    const nextSnapshot = parseFaceNavigationSnapshot(
      `<!doctype html>
        <html lang="en">
          <head>
            <title>Typed</title>
            <script id="__FACETHEORY_DATA__" type="application/json; charset=utf-8">{"page":"typed"}</script>
          </head>
          <body><main data-facetheory-view><p>Typed</p></main></body>
        </html>`,
      {
        // The fixture stands in for a destination that declared no
        // Content-Security-Policy; the snapshot records that verdict and stays
        // injectable.
        contentSecurityPolicy: null,
        parser: new currentDom.window.DOMParser(),
        url: 'http://localhost/typed',
        viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
      },
    );

    applyFaceNavigationSnapshot(nextSnapshot, {
      document: currentDom.window.document,
      viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    });
    await flushEventLoop();

    const doc = currentDom.window.document;
    assert.deepEqual(readFaceHydrationData(doc), { page: 'typed' });
    assert.equal(doc.title, 'Typed');
    assert.equal(doc.querySelector(DEFAULT_FACE_VIEW_SELECTOR)?.textContent, 'Typed');
  } finally {
    currentDom.window.close();
  }
});

const STRICT_DESTINATION_CSP = "default-src 'self'; script-src 'self'; style-src 'self'";

function cspProtectedFetcher(
  html: string,
  csp: string,
): (input: string | URL | Request) => Promise<Response> {
  return async () =>
    new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': csp,
      },
    });
}

function navigationDocument(body: string, head = ''): string {
  return `<!doctype html>
    <html lang="en">
      <head><title>Next</title>${head}</head>
      <body><main data-facetheory-view>${body}</main></body>
    </html>`;
}

test('spa helpers: destination CSP is carried on the snapshot and a compliant page navigates', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    const snapshot = await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: cspProtectedFetcher(
        navigationDocument('<p>Cached-safe content</p>'),
        STRICT_DESTINATION_CSP,
      ),
      loadExternalHydration: false,
    });

    assert.deepEqual(snapshot.csp, {
      inlineScriptsAllowed: false,
      inlineEventHandlersAllowed: false,
      inlineStylesAllowed: false,
      // The destination names no nonce, so it permits no inline script at all.
      scriptNonceSources: [],
    });
    assert.equal(snapshot.viewHtml?.trim(), '<p>Cached-safe content</p>');
  } finally {
    dom.window.close();
  }
});

test('spa helpers: destination CSP blocks injecting inline event handlers', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    await assert.rejects(
      fetchFaceNavigationSnapshot('http://localhost/next', {
        allowedOrigin: 'http://localhost',
        parser: new dom.window.DOMParser(),
        fetcher: cspProtectedFetcher(
          navigationDocument('<button onclick="alert(1)">Go</button>'),
          STRICT_DESTINATION_CSP,
        ),
        loadExternalHydration: false,
      }),
      /refused to inject inline event handler attribute "onclick"/,
    );
  } finally {
    dom.window.close();
  }
});

test('spa helpers: destination CSP allows unsafe-inline event handlers unchanged', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    const snapshot = await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: cspProtectedFetcher(
        navigationDocument('<button onclick="alert(1)">Go</button>'),
        "default-src 'self'; script-src 'self' 'unsafe-inline'",
      ),
      loadExternalHydration: false,
    });

    assert.equal(snapshot.csp?.inlineScriptsAllowed, true);
    assert.equal(snapshot.viewHtml?.trim(), '<button onclick="alert(1)">Go</button>');
  } finally {
    dom.window.close();
  }
});

test('spa helpers: destination CSP blocks executable URLs and srcdoc documents', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    for (const [body, expected] of [
      [
        '<a href=" JaVaScRiPt:alert(1)">Open</a>',
        /refused to inject executable URL attribute "href"/,
      ],
      [
        '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
        /refused to inject an iframe srcdoc document/,
      ],
    ] as const) {
      await assert.rejects(
        fetchFaceNavigationSnapshot('http://localhost/next', {
          allowedOrigin: 'http://localhost',
          parser: new dom.window.DOMParser(),
          fetcher: cspProtectedFetcher(
            navigationDocument(body),
            STRICT_DESTINATION_CSP,
          ),
          loadExternalHydration: false,
        }),
        expected,
      );
    }
  } finally {
    dom.window.close();
  }
});

test('spa helpers: destination CSP blocks injecting inline styles it would not allow', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    for (const [html, expected] of [
      [
        navigationDocument('<div style="color:red">Styled</div>'),
        /refused to inject an inline style attribute/,
      ],
      [
        navigationDocument('<p>Body</p>', '<style>body{display:none}</style>'),
        /refused to inject an inline style element/,
      ],
    ] as const) {
      await assert.rejects(
        fetchFaceNavigationSnapshot('http://localhost/next', {
          allowedOrigin: 'http://localhost',
          parser: new dom.window.DOMParser(),
          fetcher: cspProtectedFetcher(html, STRICT_DESTINATION_CSP),
          loadExternalHydration: false,
        }),
        expected,
      );
    }
  } finally {
    dom.window.close();
  }
});

test('spa helpers: startFaceNavigation refuses a CSP-protected injection without mutating the DOM', async () => {
  const dom = new JSDOM(
    `<!doctype html>
      <html lang="en">
        <head><title>Home</title></head>
        <body class="shell">
          <nav><a href="/next" id="next-link">Next</a></nav>
          <main data-facetheory-view><p>Home</p></main>
        </body>
      </html>`,
    { url: 'http://localhost/' },
  );
  dom.window.scrollTo = (() => {}) as typeof dom.window.scrollTo;

  const errors: unknown[] = [];
  const controller = startFaceNavigation({
    document: dom.window.document,
    window: dom.window as unknown as Window,
    viewSelector: DEFAULT_FACE_VIEW_SELECTOR,
    fetcher: cspProtectedFetcher(
      navigationDocument('<button onclick="alert(1)">Go</button>'),
      STRICT_DESTINATION_CSP,
    ),
    onError: (error) => {
      errors.push(error);
    },
  });

  try {
    const link = dom.window.document.getElementById('next-link');
    assert.ok(link instanceof dom.window.HTMLAnchorElement);

    link.dispatchEvent(
      new dom.window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
      }),
    );
    await flushEventLoop();

    assert.equal(errors.length, 1);
    assert.match(
      String((errors[0] as Error).message),
      /inline event handler attribute "onclick"/,
    );
    assert.equal(dom.window.location.pathname, '/');
    assert.equal(dom.window.document.title, 'Home');
    assert.equal(
      dom.window.document
        .querySelector(DEFAULT_FACE_VIEW_SELECTOR)
        ?.textContent?.trim(),
      'Home',
    );
  } finally {
    controller.stop();
    dom.window.close();
  }
});

test('spa helpers: destination CSP refuses script-capable data URLs but keeps image data URLs', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });

  try {
    for (const body of [
      '<iframe src="data:text/html,<script>alert(1)</script>"></iframe>',
      '<a href="data:image/svg+xml,<svg onload=alert(1)></svg>">Open</a>',
    ]) {
      await assert.rejects(
        fetchFaceNavigationSnapshot('http://localhost/next', {
          allowedOrigin: 'http://localhost',
          parser: new dom.window.DOMParser(),
          fetcher: cspProtectedFetcher(
            navigationDocument(body),
            STRICT_DESTINATION_CSP,
          ),
          loadExternalHydration: false,
        }),
        /refused to inject executable URL attribute/,
      );
    }

    const snapshot = await fetchFaceNavigationSnapshot('http://localhost/next', {
      allowedOrigin: 'http://localhost',
      parser: new dom.window.DOMParser(),
      fetcher: cspProtectedFetcher(
        navigationDocument(
          '<img src="data:image/png;base64,iVBORw0KGgo=" alt="dot"><img src="data:image/svg+xml,<svg></svg>" alt="icon">',
        ),
        STRICT_DESTINATION_CSP,
      ),
      loadExternalHydration: false,
    });

    assert.ok(snapshot.viewHtml);
    const injected = new dom.window.DOMParser().parseFromString(
      snapshot.viewHtml,
      'text/html',
    );
    const images = Array.from(injected.body.querySelectorAll('img'));
    assert.deepEqual(
      images.map((img) => ({
        src: img.getAttribute('src'),
        alt: img.getAttribute('alt'),
      })),
      [
        { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'dot' },
        { src: 'data:image/svg+xml,<svg></svg>', alt: 'icon' },
      ],
    );
    for (const img of images) {
      assert.deepEqual([...img.getAttributeNames()].sort(), ['alt', 'src']);
    }
  } finally {
    dom.window.close();
  }
});
