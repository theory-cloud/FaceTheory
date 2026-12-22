export type CreateAdapter = 'react' | 'vue' | 'svelte';

export interface CreateTemplateContext {
  adapter: CreateAdapter;
  appName: string;
  packageName: string;
  nodeEngine: string;
  facetheoryTarball: string;
  appTheoryTarball: string;
  appTheoryCdkTarball: string;
  tableTheoryTarball: string;
  dependencyVersions: Readonly<Record<string, string>>;
}

export interface CreateTemplateFile {
  path: string;
  content: string;
}

const CLIENT_BOOTSTRAP_MODULE = '/assets/client.js';

const NPMRC_POLICY = `# npm 12 defaults allow-remote=none, which refuses the pinned FaceTheory,
# AppTheory, AppTheory CDK, and TableTheory GitHub Release tarballs with
# EALLOWREMOTE. Keep the narrow root policy: npm may fetch only URL
# dependencies declared by this package.json.
allow-remote=root`;

function withFinalNewline(content: string): string {
  return content.endsWith('\n') ? content : `${content}\n`;
}

function renderJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// The peers `@theory-cloud/apptheory-cdk` declares, and the floor a generated
// starter has to meet. The generator is the only party that can refuse a version
// below it: `facetheory create` passes the package manifest's own devDependencies
// through as `dependencyVersions`, so a manifest that drifted below the floor
// would render a starter that advertises a CDK deploy path `npm install` refuses
// with `ERESOLVE` - the same defect one layer up, with no gate between them.
//
// The floors are minimums under *semver precedence*, which is not numeric-tuple
// order: `2.279.0-beta.1` and `2.279.0-rc.1` rank below `2.279.0`, so a starter
// pinned to one would miss the peer while looking equal to it. Only an exact
// version is judged; a range, tag, path, URL, or git spec is refused outright
// because the generator cannot prove what it resolves to.
export const APP_THEORY_CDK_PEER_FLOORS: Readonly<Record<string, string>> = {
  'aws-cdk-lib': '2.279.0',
  constructs: '10.8.1',
};

// Semver 2.0.0 §9, as both the version and the prerelease grammar allow.
// Anything this pattern rejects is a range (`^2.279.0`, `>=2.279.0`, `2.x`, `*`),
// a tag (`latest`), a path (`file:`, `workspace:*`), or a URL/git spec, none of
// which the generator can prove resolves to a version at or above the floor.
const EXACT_SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

interface ExactVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

function parseExactVersion(spec: string): ExactVersion | null {
  const match = EXACT_SEMVER.exec(spec.trim());
  if (!match) return null;
  const [, major = '', minor = '', patch = '', prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease === undefined ? [] : prerelease.split('.'),
  };
}

function comparePrerelease(
  left: readonly string[],
  right: readonly string[],
): number {
  // Semver 2.0.0 §11.3: a release outranks every prerelease of the same
  // `major.minor.patch`, which is exactly why `2.279.0-beta.1` is below the
  // `2.279.0` floor even though its numeric triple is equal.
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;

  // §11.4: identifiers compare left to right; numeric identifiers compare
  // numerically and rank below alphanumeric ones; a longer list that shares
  // every earlier identifier wins.
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;

    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const difference = Number(a) - Number(b);
      if (difference !== 0) return difference < 0 ? -1 : 1;
      continue;
    }
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function compareVersions(left: ExactVersion, right: ExactVersion): number {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

function assertFloorMet(name: string, declared: string, floor: string): void {
  const floorVersion = parseExactVersion(floor);
  if (floorVersion === null) {
    throw new Error(
      `generator peer floor ${name}@${floor} is not an exact semver version`,
    );
  }

  const declaredVersion = parseExactVersion(declared);
  if (declaredVersion === null) {
    // Fail closed: a range, tag, path, URL, or git spec is refused rather than
    // guessed at, and the refusal names the spec it refused.
    throw new Error(
      `starter dependency ${name}@${declared} is not an exact version, so the generator cannot prove it meets the ` +
        `@theory-cloud/apptheory-cdk peer floor ${floor}; declare the exact ${name} version the starter should install`,
    );
  }

  if (compareVersions(declaredVersion, floorVersion) < 0) {
    const prereleaseNote =
      declaredVersion.prerelease.length > 0
        ? ' (semver ranks a prerelease below the release it precedes)'
        : '';
    throw new Error(
      `starter dependency ${name}@${declared} is below the @theory-cloud/apptheory-cdk peer floor ${floor}${prereleaseNote}; ` +
        'a starter that misses it renders a CDK deploy path npm refuses with ERESOLVE',
    );
  }

  if (declaredVersion.prerelease.length > 0) {
    // Above the floor by precedence, but still a prerelease: npm resolves a
    // starter pinned to one outside the release the CDK peer contract names.
    throw new Error(
      `starter dependency ${name}@${declared} is a prerelease, and the generator refuses a prerelease for the ` +
        `@theory-cloud/apptheory-cdk peer floor ${floor}; declare the exact released ${name} version`,
    );
  }
}

function dependencyVersion(
  ctx: CreateTemplateContext,
  name: string,
  fallback: string,
): string {
  const declared = ctx.dependencyVersions[name] ?? fallback;
  const floor = APP_THEORY_CDK_PEER_FLOORS[name];
  if (floor !== undefined) assertFloorMet(name, declared, floor);
  return declared;
}

function renderPackageJson(ctx: CreateTemplateContext): string {
  const dependencies: Record<string, string> = {
    '@theory-cloud/apptheory': ctx.appTheoryTarball,
    '@theory-cloud/apptheory-cdk': ctx.appTheoryCdkTarball,
    '@theory-cloud/facetheory': ctx.facetheoryTarball,
    '@theory-cloud/tabletheory-ts': ctx.tableTheoryTarball,
  };

  if (ctx.adapter === 'react') {
    dependencies.react = dependencyVersion(ctx, 'react', '^19');
    dependencies['react-dom'] = dependencyVersion(ctx, 'react-dom', '^19');
  } else if (ctx.adapter === 'vue') {
    dependencies.vue = dependencyVersion(ctx, 'vue', '^3');
    dependencies['@vue/server-renderer'] = dependencyVersion(
      ctx,
      '@vue/server-renderer',
      '^3',
    );
  } else {
    dependencies.svelte = dependencyVersion(ctx, 'svelte', '^5.55.7');
  }

  // `@theory-cloud/apptheory-cdk` declares an *exact* `aws-cdk-lib` peer and a
  // `constructs` range; these fallbacks must satisfy those peers or a starter
  // renders a manifest npm refuses to install (`ERESOLVE`) while advertising a
  // working CDK deploy path. They are the only version claims the generator
  // owns, and `create-templates-peer-dependencies.test.ts` holds them to the
  // pinned tarball's declared peers.
  const devDependencies: Record<string, string> = {
    '@types/node': dependencyVersion(ctx, '@types/node', '^26'),
    'aws-cdk-lib': dependencyVersion(ctx, 'aws-cdk-lib', '2.279.0'),
    constructs: dependencyVersion(ctx, 'constructs', '10.8.1'),
    esbuild: dependencyVersion(ctx, 'esbuild', '^0.28.1'),
    tsx: dependencyVersion(ctx, 'tsx', '^4.22.3'),
    typescript: dependencyVersion(ctx, 'typescript', '^6.0.3'),
    vite: dependencyVersion(ctx, 'vite', '^8'),
  };

  if (ctx.adapter === 'react') {
    devDependencies['@types/react'] = dependencyVersion(
      ctx,
      '@types/react',
      '^19',
    );
    devDependencies['@types/react-dom'] = dependencyVersion(
      ctx,
      '@types/react-dom',
      '^19',
    );
  } else if (ctx.adapter === 'svelte') {
    devDependencies.rollup = dependencyVersion(ctx, 'rollup', '4.70.2');
    devDependencies['rollup-plugin-svelte'] = dependencyVersion(
      ctx,
      'rollup-plugin-svelte',
      '7.2.3',
    );
  }

  return renderJson({
    name: ctx.packageName,
    version: '0.1.0',
    private: true,
    type: 'module',
    engines: {
      node: ctx.nodeEngine,
    },
    scripts: {
      'build:client': 'vite build --config vite.config.ts',
      'cdk:synth': 'tsx infra/app.ts',
      typecheck: 'tsc -p tsconfig.json --noEmit',
      check: 'npm run typecheck',
      build: 'npm run build:client && npm run typecheck',
    },
    dependencies,
    devDependencies,
    overrides: {
      '@theory-cloud/apptheory': {
        '@theory-cloud/tabletheory-ts': ctx.tableTheoryTarball,
      },
      // The same single-version pin both real manifests carry, so a starter
      // resolves one `aws-cdk-lib` instead of a nested copy that disagrees with
      // the peer `@theory-cloud/apptheory-cdk` requires.
      '@theory-cloud/apptheory-cdk': {
        'aws-cdk-lib': dependencyVersion(ctx, 'aws-cdk-lib', '2.279.0'),
      },
    },
  });
}

function renderTsconfig(ctx: CreateTemplateContext): string {
  return renderJson({
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      forceConsistentCasingInFileNames: true,
      skipLibCheck: true,
      resolveJsonModule: true,
      ...(ctx.adapter === 'react' ? { jsx: 'react-jsx' } : {}),
      types: ['node'],
    },
    include: ['src', 'infra', 'vite.config.ts'],
  });
}

function renderReadme(ctx: CreateTemplateContext): string {
  return withFinalNewline(`# ${ctx.appName}

Generated by \`facetheory create --adapter ${ctx.adapter}\`.

## Install

This starter stays pinned to the immutable FaceTheory GitHub Release tarball that generated it:

\`\`\`bash
npm install --save-exact \\
  "${ctx.facetheoryTarball}"

npm install
\`\`\`

The generated \`package.json\` also pins AppTheory, AppTheory CDK, and TableTheory through GitHub Release tarballs and keeps the npm \`overrides\` block aligned so AppTheory resolves the same TableTheory runtime.

## Develop locally

\`\`\`bash
npm run check
npm run build:client
\`\`\`

The server Face uses \`${CLIENT_BOOTSTRAP_MODULE}\` as its hydration bootstrap module. The Vite build emits that deterministic client entry into \`dist/client\`, and the CDK stack deploys that directory under the AppTheorySsrSite \`assets\` prefix.

## AWS deployment shape

\`infra/stack.ts\` is an \`AppTheorySsrSite\`-based CDK stack. It creates an S3 assets bucket, bundles \`src/handler.ts\` as the SSR Lambda, and routes CloudFront to the Lambda Function URL through AppTheory's OAC/IAM path.

Do not deploy from the starter until an operator has reviewed the account, domain, retention, WAF, and removal-policy settings for your environment.
`);
}

function renderViteConfig(ctx: CreateTemplateContext): string {
  const entry = ctx.adapter === 'react' ? 'src/client.tsx' : 'src/client.ts';
  const pluginImport =
    ctx.adapter === 'svelte'
      ? "import svelte from 'rollup-plugin-svelte';\n"
      : '';
  const plugins =
    ctx.adapter === 'svelte'
      ? "  plugins: [svelte({ emitCss: true, compilerOptions: { generate: 'client' } })],\n"
      : '';

  return withFinalNewline(`${pluginImport}import { defineConfig } from 'vite';

export default defineConfig({
${plugins}  build: {
    manifest: true,
    outDir: 'dist/client',
    emptyOutDir: true,
    rolldownOptions: {
      input: '${entry}',
      output: {
        entryFileNames: 'client.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
`);
}

function renderHandler(): string {
  return withFinalNewline(`import {
  createApp,
  createLambdaFunctionURLStreamingHandler,
} from '@theory-cloud/apptheory';
import { createAppTheoryFaceHandler } from '@theory-cloud/facetheory/apptheory';

import { app as faceApp } from './face-app.js';

const runtime = createApp();
const faceHandler = createAppTheoryFaceHandler({ app: faceApp });

runtime.get('/', faceHandler);
runtime.get('/{proxy+}', faceHandler);
runtime.handle('HEAD', '/', faceHandler);
runtime.handle('HEAD', '/{proxy+}', faceHandler);

export const handler = createLambdaFunctionURLStreamingHandler(runtime);
`);
}

function renderInfraApp(): string {
  return withFinalNewline(`import { App } from 'aws-cdk-lib';

import { FaceTheoryStarterStack } from './stack.js';

const app = new App();

new FaceTheoryStarterStack(app, 'FaceTheoryStarter');
`);
}

function renderInfraStack(): string {
  return withFinalNewline(`import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { AppTheorySsrSite } from '@theory-cloud/apptheory-cdk';
import { Construct } from 'constructs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export class FaceTheoryStarterStack extends Stack {
  public readonly site: AppTheorySsrSite;

  constructor(scope: Construct, id: string, props: StackProps = {}) {
    super(scope, id, props);

    const assetsBucket = new s3.Bucket(this, 'AssetsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const ssrFunction = new NodejsFunction(this, 'SsrFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.resolve(projectRoot, 'src/handler.ts'),
      handler: 'handler',
      timeout: Duration.seconds(10),
      memorySize: 512,
      bundling: {
        minify: false,
        sourceMap: false,
      },
    });

    new s3deploy.BucketDeployment(this, 'ClientAssetsDeployment', {
      sources: [s3deploy.Source.asset(path.resolve(projectRoot, 'dist/client'))],
      destinationBucket: assetsBucket,
      destinationKeyPrefix: 'assets',
      prune: true,
      cacheControl: [s3deploy.CacheControl.fromString('public,max-age=31536000,immutable')],
    });

    this.site = new AppTheorySsrSite(this, 'Site', {
      ssrFunction,
      ssrUrlAuthType: lambda.FunctionUrlAuthType.AWS_IAM,
      assetsBucket,
      assetsKeyPrefix: 'assets',
      assetsManifestKey: '.vite/manifest.json',
      directS3PathPatterns: ['/.vite/*'],
      enableLogging: true,
    });

    new CfnOutput(this, 'CloudFrontDomainName', {
      value: this.site.distribution.distributionDomainName,
    });
  }
}
`);
}

function renderReactFiles(): CreateTemplateFile[] {
  return [
    {
      path: 'src/types.ts',
      content: withFinalNewline(`export type HomeData = {
  message: string;
};
`),
    },
    {
      path: 'src/app.tsx',
      content: withFinalNewline(`import type { HomeData } from './types.js';

export function App({ message }: HomeData) {
  return (
    <main>
      <h1>FaceTheory React starter</h1>
      <p>{message}</p>
    </main>
  );
}
`),
    },
    {
      path: 'src/face-app.tsx',
      content: withFinalNewline(`import { createFaceApp } from '@theory-cloud/facetheory';
import { createReactFace } from '@theory-cloud/facetheory/react';

import { App } from './app.js';
import type { HomeData } from './types.js';

const CLIENT_BOOTSTRAP_MODULE = '${CLIENT_BOOTSTRAP_MODULE}';

export const app = createFaceApp({
  faces: [
    createReactFace<HomeData>({
      route: '/',
      mode: 'ssr',
      load: async () => ({ message: 'Hello from a FaceTheory React Face.' }),
      render: (_ctx, data) => (
        <div id="root">
          <App message={data.message} />
        </div>
      ),
      renderOptions: (_ctx, data) => ({
        headTags: [
          { type: 'title', text: 'FaceTheory React starter' },
          { type: 'meta', attrs: { name: 'viewport', content: 'width=device-width,initial-scale=1' } },
        ],
        hydration: {
          data,
          bootstrapModule: CLIENT_BOOTSTRAP_MODULE,
        },
      }),
    }),
  ],
});
`),
    },
    {
      path: 'src/client.tsx',
      content: withFinalNewline(`import { loadFaceHydrationData } from '@theory-cloud/facetheory/client';
import { hydrateRoot } from 'react-dom/client';

import { App } from './app.js';
import type { HomeData } from './types.js';

const data = (await loadFaceHydrationData<HomeData>()) ?? {
  message: 'Hello from the client fallback.',
};
const root = document.getElementById('root');

if (!root) {
  throw new Error('FaceTheory React starter could not find #root to hydrate');
}

hydrateRoot(root, <App message={data.message} />);
`),
    },
  ];
}

function renderVueFiles(): CreateTemplateFile[] {
  return [
    {
      path: 'src/types.ts',
      content: withFinalNewline(`export type HomeData = {
  message: string;
};
`),
    },
    {
      path: 'src/app.ts',
      content: withFinalNewline(`import { defineComponent, h } from 'vue';

export const App = defineComponent({
  name: 'FaceTheoryStarterApp',
  props: {
    message: {
      type: String,
      required: true,
    },
  },
  setup(props) {
    return () =>
      h('main', [
        h('h1', 'FaceTheory Vue starter'),
        h('p', props.message),
      ]);
  },
});
`),
    },
    {
      path: 'src/face-app.ts',
      content: withFinalNewline(`import { createFaceApp } from '@theory-cloud/facetheory';
import { createVueFace, h } from '@theory-cloud/facetheory/vue';

import { App } from './app.js';
import type { HomeData } from './types.js';

const CLIENT_BOOTSTRAP_MODULE = '${CLIENT_BOOTSTRAP_MODULE}';

export const app = createFaceApp({
  faces: [
    createVueFace<HomeData>({
      route: '/',
      mode: 'ssr',
      load: async () => ({ message: 'Hello from a FaceTheory Vue Face.' }),
      render: (_ctx, data) =>
        h('div', { id: 'root' }, [h(App, { message: data.message })]),
      renderOptions: (_ctx, data) => ({
        headTags: [
          { type: 'title', text: 'FaceTheory Vue starter' },
          { type: 'meta', attrs: { name: 'viewport', content: 'width=device-width,initial-scale=1' } },
        ],
        hydration: {
          data,
          bootstrapModule: CLIENT_BOOTSTRAP_MODULE,
        },
      }),
    }),
  ],
});
`),
    },
    {
      path: 'src/client.ts',
      content: withFinalNewline(`import { loadFaceHydrationData } from '@theory-cloud/facetheory/client';
import { createSSRApp, h } from 'vue';

import { App } from './app.js';
import type { HomeData } from './types.js';

const data = (await loadFaceHydrationData<HomeData>()) ?? {
  message: 'Hello from the client fallback.',
};
const root = document.getElementById('root');

if (!root) {
  throw new Error('FaceTheory Vue starter could not find #root to hydrate');
}

createSSRApp({
  render: () => h(App, { message: data.message }),
}).mount(root);
`),
    },
  ];
}

function renderSvelteFiles(): CreateTemplateFile[] {
  return [
    {
      path: 'src/types.ts',
      content: withFinalNewline(`export type HomeData = {
  message: string;
};
`),
    },
    {
      path: 'src/svelte.d.ts',
      content: withFinalNewline(`declare module '*.svelte' {
  import type { Component } from 'svelte';

  const component: Component<Record<string, unknown>>;
  export default component;
}

// rollup-plugin-svelte is a CommonJS package (main: index.js, module.exports =
// svelte) whose shipped index.d.ts is written ESM-style (export default
// function). Under module: NodeNext TypeScript resolves the package as
// CommonJS, so that ambient declaration makes the import a namespace object
// instead of a callable: "TS2349: This expression is not callable".
//
// This shim states the runtime truth (export = svelte) and mirrors the real
// option interface of rollup-plugin-svelte 7, so a starter config can pass any
// documented option - include, exclude, extensions, preprocess, onwarn, emitCss,
// compilerOptions - without the shim rejecting it as an unknown property.
declare module 'rollup-plugin-svelte' {
  import type { Plugin, RollupLog } from 'rollup';
  import type { CompileOptions, PreprocessorGroup } from 'svelte/compiler';

  type Arrayable<T> = T | T[];
  type WarningHandler = (warning: RollupLog | string) => void;

  interface Options {
    /** One or more minimatch patterns. */
    include: Arrayable<string>;
    /** One or more minimatch patterns. */
    exclude: Arrayable<string>;
    /** File extensions to compile. Defaults to ['.svelte']. */
    extensions: string[];
    /** Optionally preprocess components with svelte.preprocess. */
    preprocess: Arrayable<PreprocessorGroup>;
    /** Emit Svelte styles as virtual CSS files for other plugins to process. */
    emitCss: boolean;
    /** Options passed to svelte.compile. */
    compilerOptions: CompileOptions;
    /** Custom warnings handler; defers to Rollup as default. */
    onwarn(warning: RollupLog, handler: WarningHandler): void;
  }

  function svelte(options?: Partial<Options>): Plugin;
  export = svelte;
}
`),
    },
    {
      path: 'src/App.svelte',
      content: withFinalNewline(`<script lang="ts">
  let { message }: { message: string } = $props();
</script>

<main>
  <h1>FaceTheory Svelte starter</h1>
  <p>{message}</p>
</main>
`),
    },
    {
      path: 'src/face-app.ts',
      content: withFinalNewline(`import { createFaceApp } from '@theory-cloud/facetheory';
import { createSvelteFace } from '@theory-cloud/facetheory/svelte';

import App from './App.svelte';
import type { HomeData } from './types.js';

const CLIENT_BOOTSTRAP_MODULE = '${CLIENT_BOOTSTRAP_MODULE}';

export const app = createFaceApp({
  faces: [
    createSvelteFace<HomeData, HomeData>({
      route: '/',
      mode: 'ssr',
      load: async () => ({ message: 'Hello from a FaceTheory Svelte Face.' }),
      render: (_ctx, data) => ({
        component: App,
        props: { message: data.message },
      }),
      renderOptions: (_ctx, data) => ({
        headTags: [
          { type: 'title', text: 'FaceTheory Svelte starter' },
          { type: 'meta', attrs: { name: 'viewport', content: 'width=device-width,initial-scale=1' } },
        ],
        hydration: {
          data,
          bootstrapModule: CLIENT_BOOTSTRAP_MODULE,
        },
      }),
    }),
  ],
});
`),
    },
    {
      path: 'src/client.ts',
      content: withFinalNewline(`import { loadFaceHydrationData } from '@theory-cloud/facetheory/client';
import { hydrate } from 'svelte';

import App from './App.svelte';
import type { HomeData } from './types.js';

const data = (await loadFaceHydrationData<HomeData>()) ?? {
  message: 'Hello from the client fallback.',
};
hydrate(App, {
  target: document.body,
  props: { message: data.message },
});
`),
    },
  ];
}

function renderNpmrc(): string {
  return withFinalNewline(NPMRC_POLICY);
}

export function renderCreateTemplate(ctx: CreateTemplateContext): CreateTemplateFile[] {
  const adapterFiles =
    ctx.adapter === 'react'
      ? renderReactFiles()
      : ctx.adapter === 'vue'
        ? renderVueFiles()
        : renderSvelteFiles();

  return [
    { path: 'package.json', content: renderPackageJson(ctx) },
    { path: '.npmrc', content: renderNpmrc() },
    { path: 'tsconfig.json', content: renderTsconfig(ctx) },
    { path: 'README.md', content: renderReadme(ctx) },
    { path: 'vite.config.ts', content: renderViteConfig(ctx) },
    { path: 'src/handler.ts', content: renderHandler() },
    { path: 'infra/app.ts', content: renderInfraApp() },
    { path: 'infra/stack.ts', content: renderInfraStack() },
    ...adapterFiles,
  ];
}
