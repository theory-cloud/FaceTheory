import assert from 'node:assert/strict';
import test from 'node:test';

import {
  canonical,
  jsonLd,
  metaTag,
  openGraph,
  renderFaceHead,
  titleTag,
  twitterCard,
} from '../../src/head.js';
import { renderHTMLDocument } from '../../src/html.js';
import { validateStrictCspDocument } from '../../src/security.js';
import type { FaceCspPolicy, FaceHydration, FaceRenderResult } from '../../src/types.js';

test('head contracts: strict CSP policy and hydration shapes are additive', () => {
  const strictPolicy = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } satisfies FaceCspPolicy;

  const legacyHydration = {
    data: { page: 'legacy' },
    bootstrapModule: '/assets/legacy.js',
  } satisfies FaceHydration;

  const explicitInlineHydration = {
    type: 'inline',
    data: { page: 'inline' },
    bootstrapModule: '/assets/inline.js',
  } satisfies FaceHydration;

  const externalHydration = {
    type: 'external',
    data: { page: 'external' },
    dataUrl: '/_facetheory/hydration/external.json',
    bootstrapModule: '/assets/external.js',
  } satisfies FaceHydration;

  const renderResult = {
    html: '<main>ok</main>',
    csp: strictPolicy,
    hydration: externalHydration,
  } satisfies FaceRenderResult;

  assert.equal(legacyHydration.bootstrapModule, '/assets/legacy.js');
  assert.equal(explicitInlineHydration.type, 'inline');
  assert.equal(renderResult.csp.inlineScripts, false);
});

test('head: charset meta then title, with dedupe (last wins)', () => {
  const head = renderFaceHead({
    html: '<div>ok</div>',
    headTags: [
      { type: 'meta', attrs: { name: 'description', content: 'a' } },
      { type: 'title', text: 'First' },
      { type: 'meta', attrs: { charset: 'utf-8' } },
      { type: 'meta', attrs: { charset: 'utf-8' } },
      { type: 'title', text: 'Second' },
      { type: 'meta', attrs: { name: 'description', content: 'b' } },
    ],
  });

  assert.ok(
    head.startsWith(
      '<meta charset="utf-8"><title>Second</title><meta content="b" name="description">',
    ),
  );
});

test('head helpers: emit typed tags through deterministic primitive ordering', () => {
  const head = renderFaceHead({
    html: '<main>ok</main>',
    headTags: [
      metaTag('description', 'Helper-first page'),
      ...openGraph({
        title: 'Open Graph title',
        type: 'article',
        url: 'https://app.example/articles/1',
        image: '/assets/card.png',
        additional: { 'image:alt': 'Alt text' },
      }),
      ...twitterCard({
        card: 'summary_large_image',
        title: 'Twitter title',
        description: 'Twitter description',
        image: '/assets/twitter.png',
      }),
      canonical('/articles/1'),
      titleTag('Article', { template: '%s · FaceTheory' }),
    ],
  });

  assert.ok(head.startsWith('<title>Article · FaceTheory</title>'));
  assert.match(head, /<meta content="Helper-first page" name="description">/);
  assert.match(head, /<meta content="Open Graph title" property="og:title">/);
  assert.match(head, /<meta content="article" property="og:type">/);
  assert.match(head, /<meta content="\/assets\/card.png" property="og:image">/);
  assert.match(head, /<meta content="Alt text" property="og:image:alt">/);
  assert.match(head, /<meta content="summary_large_image" name="twitter:card">/);
  assert.match(head, /<meta content="Twitter title" name="twitter:title">/);
  assert.match(head, /<link href="\/articles\/1" rel="canonical">/);
});

test('head helpers: title template requires an explicit placeholder', () => {
  assert.throws(
    () => titleTag('Article', { template: 'FaceTheory' }),
    /title template must include a %s placeholder/,
  );
});

test('head helpers: title template treats dollar sequences as literal title text', () => {
  const dollarMatchTitle = titleTag('Rock $& Roll', {
    template: '%s · FaceTheory',
  });
  const dollarEscapeTitle = titleTag('Save $$ now', {
    template: '%s · FaceTheory',
  });

  assert.deepEqual(dollarMatchTitle, {
    type: 'title',
    text: 'Rock $& Roll · FaceTheory',
  });
  assert.deepEqual(dollarEscapeTitle, {
    type: 'title',
    text: 'Save $$ now · FaceTheory',
  });
  assert.equal(
    renderFaceHead({
      html: '<main>ok</main>',
      headTags: [dollarMatchTitle],
    }),
    '<title>Rock $&amp; Roll · FaceTheory</title>',
  );
  assert.equal(
    renderFaceHead({
      html: '<main>ok</main>',
      headTags: [dollarEscapeTitle],
    }),
    '<title>Save $$ now · FaceTheory</title>',
  );
});

test('head helpers: reject attribute names that break out of the tag', () => {
  assert.throws(
    () =>
      renderFaceHead({
        html: '<main>ok</main>',
        headTags: [
          { type: 'meta', attrs: { 'data-x onload=alert(1)': 'y' } },
        ],
      }),
    /attribute name is unsafe/,
  );
});

test('head helpers: JSON-LD carries request nonce through strict CSP', () => {
  const strictCsp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;
  const head = renderFaceHead(
    {
      html: '<main>jsonld</main>',
      csp: strictCsp,
      headTags: [
        jsonLd({ '@context': 'https://schema.org', name: '</script><b>safe</b>' }),
      ],
    },
    { cspNonce: 'nonce-jsonld' },
  );

  assert.ok(
    head.includes(
      '<script nonce="nonce-jsonld" type="application/ld+json">',
    ),
  );
  assert.ok(head.includes('\\u003c/script\\u003e'));
  assert.equal(head.includes('</script><b>safe</b>'), false);

  const documentHtml = renderHTMLDocument({
    head,
    body: '<main>jsonld</main>',
  });
  assert.doesNotThrow(() =>
    validateStrictCspDocument(documentHtml, {
      policy: strictCsp,
      cspNonce: 'nonce-jsonld',
    }),
  );
});

test('head helpers: strict JSON-LD fails closed without matching request nonce', () => {
  const strictCsp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  assert.throws(
    () =>
      renderFaceHead({
        html: '<main>jsonld</main>',
        csp: strictCsp,
        headTags: [jsonLd({ name: 'missing nonce' })],
      }),
    /strict CSP rejects inline script tags/,
  );

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<main>jsonld</main>',
          csp: strictCsp,
          headTags: [jsonLd({ name: 'wrong nonce' }, { nonce: 'nonce-a' })],
        },
        { cspNonce: 'nonce-b' },
      ),
    /strict CSP rejects inline script tags/,
  );
});

test('head helpers: structurally dedupe identical keyless JSON-LD tags', () => {
  const firstJsonLd = jsonLd({ '@type': 'BreadcrumbList', position: 1 });
  const head = renderFaceHead({
    html: '<main>jsonld</main>',
    headTags: [
      firstJsonLd,
      jsonLd({ '@type': 'BreadcrumbList', position: 1 }),
      jsonLd({ '@type': 'NewsArticle', headline: 'Two' }),
    ],
  });

  assert.equal((firstJsonLd as { body?: string }).body, undefined);
  assert.equal(
    (head.match(/type="application\/ld\+json"/g) ?? []).length,
    2,
  );
});

test('head: structurally dedupes keyless meta link script and style tags', () => {
  const head = renderFaceHead({
    html: '<main>keyless</main>',
    headTags: [
      { type: 'meta', attrs: { content: 'one' } },
      { type: 'meta', attrs: { content: 'one' } },
      { type: 'link', attrs: { title: 'preconnect' } },
      { type: 'link', attrs: { title: 'preconnect' } },
      { type: 'script', attrs: { type: 'application/json' }, body: '{"a":1}' },
      { type: 'script', attrs: { type: 'application/json' }, body: '{"a":1}' },
      { type: 'style', cssText: '.a{color:red}' },
      { type: 'style', cssText: '.a{color:red}' },
    ],
  });

  assert.equal((head.match(/<meta content="one">/g) ?? []).length, 1);
  assert.equal((head.match(/<link title="preconnect">/g) ?? []).length, 1);
  assert.equal((head.match(/<script type="application\/json">/g) ?? []).length, 1);
  assert.equal((head.match(/<style>/g) ?? []).length, 1);
});

test('head: applies CSP nonce to inline styles and hydration scripts', () => {
  const head = renderFaceHead(
    {
      html: '<div>ok</div>',
      styleTags: [{ cssText: 'body{color:red}' }],
      hydration: {
        data: { a: '<script>&</script>' },
        bootstrapModule: '/assets/entry.js',
      },
    },
    { cspNonce: 'nonce123' },
  );

  assert.ok(head.includes('<style nonce="nonce123">body{color:red}</style>'));

  assert.ok(
    head.includes(
      '<script id="__FACETHEORY_DATA__" nonce="nonce123" type="application/json">',
    ),
  );
  assert.ok(head.includes('\\u003c'));

  assert.ok(
    head.includes(
      '<script nonce="nonce123" src="/assets/entry.js" type="module"></script>',
    ),
  );
});

test('head: external hydration emits metadata without inline JSON', () => {
  const head = renderFaceHead({
    html: '<div>ok</div>',
    hydration: {
      type: 'external',
      data: { a: '<script>&</script>' },
      dataUrl: '/_facetheory/hydration/page.json',
      bootstrapModule: '/assets/entry.js',
    },
  });

  assert.ok(
    head.includes(
      '<link href="/_facetheory/hydration/page.json" id="__FACETHEORY_DATA_URL__" rel="facetheory-hydration" type="application/json">',
    ),
  );
  assert.ok(head.includes('<script src="/assets/entry.js" type="module"></script>'));
  assert.equal(head.includes('__FACETHEORY_DATA__'), false);
  assert.equal(head.includes('\\u003cscript'), false);
});

test('head: strict CSP rejects inline script, style, raw head, and unsafe attributes', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        hydration: { data: { page: 'inline' }, bootstrapModule: '/assets/entry.js' },
      }),
    /strict CSP rejects inline script tags/,
  );

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        styleTags: [{ cssText: 'body{color:red}' }],
      }),
    /strict CSP rejects inline style tags/,
  );

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        headTags: [{ type: 'raw', html: '<meta name="unsafe" content="1">' }],
      }),
    /strict CSP rejects raw head HTML/,
  );

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        headTags: [{ type: 'meta', attrs: { onclick: 'alert(1)' } }],
      }),
    /inline event handler attribute/,
  );

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        headTags: [{ type: 'meta', attrs: { style: 'color:red' } }],
      }),
    /inline style attributes/,
  );
});

test('head: strict CSP allows external hydration with same-origin URLs', () => {
  const head = renderFaceHead(
    {
      html: '<div>ok</div>',
      csp: {
        inlineScripts: false,
        inlineStyles: false,
        rawHead: false,
      },
      head: {
        title: 'Strict',
      },
      headTags: [{ type: 'link', attrs: { rel: 'stylesheet', href: '/assets/app.css' } }],
      hydration: {
        type: 'external',
        data: { page: 'strict' },
        dataUrl: '/_facetheory/hydration/strict.json',
        bootstrapModule: '/assets/entry.js',
      },
    },
    { allowedOrigin: 'https://app.example' },
  );

  assert.ok(head.includes('<title>Strict</title>'));
  assert.ok(head.includes('href="/_facetheory/hydration/strict.json"'));
  assert.equal(head.includes('__FACETHEORY_DATA__'), false);
});

test('head: strict CSP rejects cross-origin bootstrap and data URLs', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp,
          hydration: {
            type: 'external',
            data: { page: 'strict' },
            dataUrl: '/_facetheory/hydration/strict.json',
            bootstrapModule: 'https://evil.example/entry.js',
          },
        },
        { allowedOrigin: 'https://app.example' },
      ),
    /script src URL resolved cross-origin/,
  );

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp,
          hydration: {
            type: 'external',
            data: { page: 'strict' },
            dataUrl: 'https://evil.example/data.json',
            bootstrapModule: '/assets/entry.js',
          },
        },
        { allowedOrigin: 'https://app.example' },
      ),
    /link href URL resolved cross-origin/,
  );
});

test('head: strict CSP allows same-origin relative and absolute script src/link href URLs', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  const relativeHead = renderFaceHead({
    html: '<div>ok</div>',
    csp,
    headTags: [
      { type: 'script', attrs: { type: 'module', src: '/assets/entry.js' } },
      { type: 'link', attrs: { rel: 'stylesheet', href: 'assets/app.css' } },
    ],
  });

  assert.ok(relativeHead.includes('src="/assets/entry.js"'));
  assert.ok(relativeHead.includes('href="assets/app.css"'));

  const absoluteHead = renderFaceHead(
    {
      html: '<div>ok</div>',
      csp,
      headTags: [
        {
          type: 'script',
          attrs: { type: 'module', src: 'https://app.example/assets/entry.js' },
        },
        {
          type: 'link',
          attrs: { rel: 'stylesheet', href: 'https://app.example/assets/app.css' },
        },
      ],
    },
    { allowedOrigin: 'https://app.example' },
  );

  assert.ok(absoluteHead.includes('src="https://app.example/assets/entry.js"'));
  assert.ok(absoluteHead.includes('href="https://app.example/assets/app.css"'));
});

test('head: strict CSP rejects a URL carrying a trailing DNS root dot', () => {
  // Deliberate behavior reversal of a526684: the dotted URL used to be accepted
  // and rendered verbatim, so the validated string differed from the rendered
  // string. The rendered byte sequence must now equal the validated one.
  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp: {
            inlineScripts: false,
            inlineStyles: false,
            rawHead: false,
          },
          headTags: [
            {
              type: 'script',
              attrs: { src: 'https://real.example./assets/entry.js' },
            },
          ],
        },
        { allowedOrigin: 'https://real.example.' },
      ),
    /must not carry a trailing DNS root dot/,
  );

  const head = renderFaceHead(
    {
      html: '<div>ok</div>',
      csp: {
        inlineScripts: false,
        inlineStyles: false,
        rawHead: false,
      },
      headTags: [
        {
          type: 'script',
          attrs: { src: 'https://real.example/assets/entry.js' },
        },
      ],
    },
    { allowedOrigin: 'https://real.example.' },
  );

  assert.ok(head.includes('src="https://real.example/assets/entry.js"'));
});

test('head: strict CSP normalizes a dotted allowed origin for dotless URLs', () => {
  const head = renderFaceHead(
    {
      html: '<div>ok</div>',
      csp: {
        inlineScripts: false,
        inlineStyles: false,
        rawHead: false,
      },
      headTags: [
        {
          type: 'link',
          attrs: {
            rel: 'canonical',
            href: 'https://real.example/articles/canonical',
          },
        },
      ],
    },
    { allowedOrigin: 'https://real.example.' },
  );

  assert.ok(
    head.includes('href="https://real.example/articles/canonical"'),
    head,
  );

  // Behavior reversal (was accepted and rendered verbatim before this change):
  // a dotted URL is no longer accepted, so the validated URL always equals the
  // rendered URL byte-for-byte.
  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp: {
            inlineScripts: false,
            inlineStyles: false,
            rawHead: false,
          },
          headTags: [
            {
              type: 'link',
              attrs: {
                rel: 'canonical',
                href: 'https://real.example./articles/canonical',
              },
            },
          ],
        },
        { allowedOrigin: 'https://real.example.' },
      ),
    /must not carry a trailing DNS root dot/,
  );
});

test('head: strict CSP rejects a second trailing DNS root dot on both origins', () => {
  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp: {
            inlineScripts: false,
            inlineStyles: false,
            rawHead: false,
          },
          headTags: [
            {
              type: 'link',
              attrs: {
                rel: 'canonical',
                href: 'https://real.example../x',
              },
            },
          ],
        },
        { allowedOrigin: 'https://real.example..' },
      ),
    /link href URL is invalid/,
  );
});

test('head: strict CSP rejects unsafe and canonical cross-origin script src/link href URLs', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp,
          headTags: [
            { type: 'script', attrs: { type: 'module', src: 'javascript:alert(1)' } },
          ],
        },
        { allowedOrigin: 'https://app.example' },
      ),
    /script src URL must be http\(s\) or same-origin/,
  );

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp,
          headTags: [
            { type: 'link', attrs: { rel: 'stylesheet', href: '//evil.example/app.css' } },
          ],
        },
        { allowedOrigin: 'https://app.example' },
      ),
    /link href URL resolved cross-origin/,
  );

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        headTags: [
          {
            type: 'script',
            attrs: { type: 'module', src: 'https://app.example/assets/entry.js' },
          },
        ],
      }),
    /script src URL must be same-origin or relative/,
  );
});

test('head: strict CSP rejects backslash and control-normalized cross-origin head URLs', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  for (const src of [
    '/\\evil.example/entry.js',
    '/\\\\evil.example/entry.js',
    '/\t/evil.example/entry.js',
  ]) {
    assert.throws(
      () =>
        renderFaceHead(
          {
            html: '<div>ok</div>',
            csp,
            headTags: [{ type: 'script', attrs: { type: 'module', src } }],
          },
          { allowedOrigin: 'https://app.example' },
        ),
      /script src URL resolved cross-origin/,
    );
  }

  for (const href of [
    '/\\evil.example/app.css',
    '/\\\\evil.example/app.css',
    '/\n/evil.example/app.css',
  ]) {
    assert.throws(
      () =>
        renderFaceHead(
          {
            html: '<div>ok</div>',
            csp,
            headTags: [{ type: 'link', attrs: { rel: 'stylesheet', href } }],
          },
          { allowedOrigin: 'https://app.example' },
        ),
      /link href URL resolved cross-origin/,
    );
  }
});

test('head: strict CSP fails closed for browser-cross-origin URLs without allowed origin', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        headTags: [
          { type: 'script', attrs: { type: 'module', src: '/\\evil.example/entry.js' } },
        ],
      }),
    /script src URL must be same-origin or relative/,
  );

  assert.throws(
    () =>
      renderFaceHead({
        html: '<div>ok</div>',
        csp,
        headTags: [
          { type: 'link', attrs: { rel: 'stylesheet', href: '/\t/evil.example/app.css' } },
        ],
      }),
    /link href URL must be same-origin or relative/,
  );
});

test('head: strict CSP rejects backslash-normalized external hydration URLs', () => {
  const csp = {
    inlineScripts: false,
    inlineStyles: false,
    rawHead: false,
  } as const;

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp,
          hydration: {
            type: 'external',
            data: { page: 'strict' },
            dataUrl: '/_facetheory/hydration/strict.json',
            bootstrapModule: '/\\evil.example/entry.js',
          },
        },
        { allowedOrigin: 'https://app.example' },
      ),
    /script src URL resolved cross-origin/,
  );

  assert.throws(
    () =>
      renderFaceHead(
        {
          html: '<div>ok</div>',
          csp,
          hydration: {
            type: 'external',
            data: { page: 'strict' },
            dataUrl: '/\t/evil.example/data.json',
            bootstrapModule: '/assets/entry.js',
          },
        },
        { allowedOrigin: 'https://app.example' },
      ),
    /link href URL resolved cross-origin/,
  );
});

test('head: escapes title and blocks unsafe hydration module URLs', () => {
  const head = renderFaceHead({
    html: '<div>ok</div>',
    head: {
      title: '</title><script>alert("title")</script>',
      html: '<meta name="legacy" content="ignored">',
    } as unknown as { title?: string },
    hydration: {
      data: { safe: true },
      bootstrapModule: 'javascript:alert(1)',
    },
  });

  assert.ok(
    head.includes(
      '<title>&lt;/title&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;</title>',
    ),
  );
  assert.equal(head.includes('legacy'), false);
  assert.equal(head.includes('<script>alert("title")</script>'), false);
  assert.equal(head.includes('javascript:alert(1)'), false);
});

const strictValidationPolicy = {
  inlineScripts: false,
  inlineStyles: false,
  rawHead: false,
} as const;

// Counts the String primitives the strict-CSP scanner is built on so the
// validator's work can be compared across input sizes without relying on
// wall-clock timing alone.
function countStringScanCalls(run: () => void): number {
  const proto = String.prototype;
  const originalIndexOf = proto.indexOf;
  const originalCharCodeAt = proto.charCodeAt;
  let calls = 0;
  proto.indexOf = function (this: string, ...args: Parameters<string['indexOf']>) {
    calls += 1;
    return originalIndexOf.apply(this, args);
  };
  proto.charCodeAt = function (this: string, index: number) {
    calls += 1;
    return originalCharCodeAt.call(this, index);
  };
  try {
    run();
  } finally {
    proto.indexOf = originalIndexOf;
    proto.charCodeAt = originalCharCodeAt;
  }
  return calls;
}

function manyHeadScriptsDocument(count: number): string {
  const scripts = Array.from(
    { length: count },
    (_, index) => `<script src="/assets/s${index}.js"></script>`,
  ).join('');
  return (
    '<!doctype html><html><head>' +
    '<script nonce="nonce-many" type="application/ld+json">{"@type":"WebPage"}</script>' +
    scripts +
    '</head><body><main>ok</main></body></html>'
  );
}

test('security: strict CSP head-script validation work grows linearly with script count', () => {
  const validate = (html: string) =>
    validateStrictCspDocument(html, {
      policy: strictValidationPolicy,
      cspNonce: 'nonce-many',
    });

  const small = manyHeadScriptsDocument(1000);
  const large = manyHeadScriptsDocument(4000);
  assert.doesNotThrow(() => validate(small));
  assert.doesNotThrow(() => validate(large));

  const smallCalls = countStringScanCalls(() => validate(small));
  const largeCalls = countStringScanCalls(() => validate(large));
  assert.ok(
    largeCalls <= smallCalls * 6,
    `expected linear scan work, 4x scripts cost ${largeCalls / smallCalls}x`,
  );

  const startedAt = performance.now();
  validate(manyHeadScriptsDocument(16000));
  assert.ok(performance.now() - startedAt < 2000);
});

test('security: strict CSP head boundary still limits nonce JSON-LD to the document head', () => {
  const bodyJsonLd =
    '<!doctype html><html><head><title>x</title></head><body>' +
    '<script nonce="nonce-a" type="application/ld+json">{"@type":"WebPage"}</script>' +
    '</body></html>';
  assert.throws(
    () =>
      validateStrictCspDocument(bodyJsonLd, {
        policy: strictValidationPolicy,
        cspNonce: 'nonce-a',
      }),
    /inline script tags/,
  );

  const headJsonLd =
    '<!doctype html><html><head>' +
    '<script nonce="nonce-a" type="application/ld+json">{"@type":"WebPage"}</script>' +
    '</head><body><main>ok</main></body></html>';
  assert.doesNotThrow(() =>
    validateStrictCspDocument(headJsonLd, {
      policy: strictValidationPolicy,
      cspNonce: 'nonce-a',
    }),
  );
  assert.throws(
    () =>
      validateStrictCspDocument(headJsonLd, {
        policy: strictValidationPolicy,
        cspNonce: 'nonce-b',
      }),
    /inline script tags/,
  );
});

function incompleteClosingCandidatesDocument(count: number): string {
  // The incomplete `</head ` candidates are what the tag-end resolver has to walk
  // past; the `>` that ends the last one completes the head end tag.
  return (
    '<!doctype html><html><head>' +
    '</head '.repeat(count) +
    '><script src="/ok.js"></script></head><body></body></html>'
  );
}

function inlineScriptAfterIncompleteClosingCandidates(count: number): string {
  return (
    incompleteClosingCandidatesDocument(count).replace(
      '</body></html>',
      '<script>alert(1)</script></body></html>',
    )
  );
}

test('security: incomplete closing candidates are scanned in linear time and still fail closed', () => {
  const validate = (html: string) =>
    validateStrictCspDocument(html, { policy: strictValidationPolicy });

  // Fail closed is still the claim, on the code that runs: the src-less script
  // after the candidates is inline executable content.
  assert.throws(
    () => validate(inlineScriptAfterIncompleteClosingCandidates(1000)),
    /inline script tags/,
  );

  let smallCalls = 0;
  let largeCalls = 0;
  smallCalls = countStringScanCalls(() => {
    assert.throws(() => validate(inlineScriptAfterIncompleteClosingCandidates(2000)));
  });
  largeCalls = countStringScanCalls(() => {
    assert.throws(() => validate(inlineScriptAfterIncompleteClosingCandidates(8000)));
  });
  assert.ok(
    largeCalls <= smallCalls * 6,
    `expected linear scan work, 4x candidates cost ${largeCalls / smallCalls}x`,
  );

  const startedAt = performance.now();
  assert.throws(
    () => validate(inlineScriptAfterIncompleteClosingCandidates(40000)),
    /inline script tags/,
  );
  assert.ok(
    performance.now() - startedAt < 2000,
    'incomplete closing candidates must not trigger quadratic suffix rescans',
  );
  // The document without the inline script is accepted, so the measured work is
  // the scan's and not an early refusal.
  assert.doesNotThrow(() => validate(incompleteClosingCandidatesDocument(40000)));
});

test('security: parser-valid script closing tags remain recognized after incomplete candidates', () => {
  const validate = (html: string) =>
    validateStrictCspDocument(html, { policy: strictValidationPolicy });

  assert.doesNotThrow(() =>
    validate(
      '<!doctype html><html><head><script src="/a.js"></script data-x="a>b" ></head>' +
        '<body><script src="/b.js"></SCRIPT\t></body></html>',
    ),
  );
  // Incomplete candidates followed by a `>` form one parser-valid end tag, so
  // the script body is empty and the trailing text is inert body text.
  assert.doesNotThrow(() =>
    validate(
      '<!doctype html><html><head></head><body><script src="/a.js">' +
        '</script '.repeat(50) +
        '>after</body></html>',
    ),
  );
  // A body ahead of those candidates is the fallback body of a `src` script, so it
  // stays inert whether or not the candidates close the element first.
  assert.doesNotThrow(() =>
    validate(
      '<!doctype html><html><head></head><body><script src="/a.js">alert(1)' +
        '</script '.repeat(50) +
        '></body></html>',
    ),
  );
  // The same document without `src` is inline code and is refused, so the element
  // is still read in both directions.
  assert.throws(
    () =>
      validate(
        '<!doctype html><html><head></head><body><script>alert(1)' +
          '</script '.repeat(50) +
          '></body></html>',
      ),
    /inline script tags/,
  );
});
