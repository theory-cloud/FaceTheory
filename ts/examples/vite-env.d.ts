declare module '*.css' {
  const css: string;
  export default css;
}

declare module '*.svg' {
  const url: string;
  export default url;
}

// rollup-plugin-svelte is a CommonJS package (main: index.js, module.exports =
// svelte) whose shipped index.d.ts is written ESM-style (export default
// function). Under module: NodeNext TypeScript resolves the package as
// CommonJS, so that ambient declaration makes the import a namespace object
// instead of a callable: "TS2349: This expression is not callable".
//
// This shim states the runtime truth (export = svelte) and mirrors the real
// option interface of rollup-plugin-svelte 7, so a config can pass any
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
