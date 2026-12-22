/**
 * Runtime mount helpers for the P2-9 journey tests: React and Vue through
 * their real client renderers, Svelte through `svelte-client.ts`.
 *
 * Every mount happens in the shared jsdom document from `dom-env.ts`, and the
 * client runtimes are imported dynamically *after* that document exists —
 * `@vue/runtime-dom` captures `document` at module-evaluation time, so a
 * top-level `import 'vue'` in a test file would bind to no document at all.
 */
import { flushDomWork, getDomEnvironment } from './dom-env.js';
import { mountSvelteComponent, type SvelteMount } from './svelte-client.js';

/** A mounted component plus the operations a journey needs. */
export interface MountedSurface {
  document: Document;
  window: Window;
  container: HTMLElement;
  /** Re-renders with new props: in place for React/Vue, remounted for Svelte. */
  update: (props: Record<string, unknown>) => Promise<void>;
  unmount: () => Promise<void>;
}

/** Mounts a React element through `react-dom/client`. */
export async function mountReact(
  element: unknown,
  options: { rerender?: (props: Record<string, unknown>) => unknown } = {},
): Promise<MountedSurface> {
  const env = getDomEnvironment();
  const container = env.container();
  const { createRoot } = (await import('react-dom/client')) as {
    createRoot: (container: Element) => {
      render: (node: unknown) => void;
      unmount: () => void;
    };
  };
  const root = createRoot(container);
  root.render(element);
  await flushDomWork();
  return {
    document: env.document,
    window: env.window,
    container,
    update: async (props: Record<string, unknown>): Promise<void> => {
      if (options.rerender === undefined) return;
      root.render(options.rerender(props));
      await flushDomWork();
    },
    unmount: async (): Promise<void> => {
      root.unmount();
      await flushDomWork();
      container.remove();
    },
  };
}

/**
 * Mounts a Vue component through `createApp(...).mount(...)`, keeping its props
 * reactive so a host re-render is an ordinary prop update.
 */
export async function mountVue(
  component: unknown,
  props: Record<string, unknown>,
  slots?: Record<string, () => unknown>,
): Promise<MountedSurface> {
  const env = getDomEnvironment();
  const container = env.container();
  const vue = (await import('vue')) as {
    createApp: (root: unknown) => {
      mount: (target: Element) => unknown;
      unmount: () => void;
    };
    h: (
      component: unknown,
      props: Record<string, unknown>,
      slots?: Record<string, () => unknown>,
    ) => unknown;
    reactive: <T extends object>(value: T) => T;
  };
  const state = vue.reactive({ props: { ...props } });
  const app = vue.createApp({
    render: () => vue.h(component, { ...state.props }, slots),
  });
  app.mount(container);
  await flushDomWork();
  return {
    document: env.document,
    window: env.window,
    container,
    update: async (next: Record<string, unknown>): Promise<void> => {
      state.props = { ...next };
      await flushDomWork();
    },
    unmount: async (): Promise<void> => {
      app.unmount();
      await flushDomWork();
      container.remove();
    },
  };
}

/** Mounts a Svelte component from a repo path through the client compiler. */
export async function mountSvelte(
  componentPath: string,
  props: Record<string, unknown>,
): Promise<MountedSurface> {
  const env = getDomEnvironment();
  const mount: SvelteMount = await mountSvelteComponent(componentPath, props);
  return {
    document: env.document,
    window: env.window,
    container: mount.container,
    update: async (next: Record<string, unknown>): Promise<void> => {
      mount.remount(next);
      await flushDomWork();
    },
    unmount: async (): Promise<void> => {
      mount.unmount();
      await flushDomWork();
    },
  };
}

/** Adapter name of one mounted surface. */
export type AdapterName = 'react' | 'vue' | 'svelte';

/**
 * The three adapter renderings of one pattern, as functions of the same props.
 * A journey supplies the props once; each adapter builds its own element or
 * component call from them, so host handlers are shared across all three.
 */
export interface JourneySurface {
  react: (props: Record<string, unknown>) => unknown;
  vue: (props: Record<string, unknown>) => {
    component: unknown;
    props: Record<string, unknown>;
    slots?: Record<string, () => unknown>;
  };
  svelte: (props: Record<string, unknown>) => {
    path: string;
    props: Record<string, unknown>;
  };
}

/** The adapter order every journey walks. */
export const ADAPTER_NAMES: readonly AdapterName[] = ['react', 'vue', 'svelte'];

/** One adapter's mount, and the host operations a journey may call on it. */
export interface AdapterJourneyContext {
  adapter: AdapterName;
  mount: MountedSurface;
  document: Document;
  window: Window;
  /** Host-driven re-render with new props, for this adapter only. */
  update: (props: Record<string, unknown>) => Promise<void>;
}

/**
 * Mounts one adapter's surface. Exported for the reload journeys, which have to
 * unmount and remount on purpose rather than stay mounted for the whole pass.
 */
export async function mountAdapter(
  adapter: AdapterName,
  surface: JourneySurface,
  props: Record<string, unknown>,
): Promise<{
  mount: MountedSurface;
  update: (next: Record<string, unknown>) => Promise<void>;
}> {
  if (adapter === 'react') {
    const mount = await mountReact(surface.react(props), {
      rerender: (next) => surface.react(next),
    });
    return { mount, update: (next) => mount.update(next) };
  }
  if (adapter === 'vue') {
    const spec = surface.vue(props);
    const mount = await mountVue(spec.component, spec.props, spec.slots);
    return { mount, update: (next) => mount.update(surface.vue(next).props) };
  }
  const spec = surface.svelte(props);
  const mount = await mountSvelte(spec.path, spec.props);
  return { mount, update: (next) => mount.update(surface.svelte(next).props) };
}

/**
 * Runs one journey per adapter, each against a clean document.
 *
 * One adapter at a time, deliberately: the harness shares a single jsdom
 * document per process (Svelte latches its realm on first init), so three
 * simultaneously mounted adapters would put three copies of the same markup in
 * one query scope — a document-wide `querySelectorAll` count would then measure
 * the harness, not the adapter. Resetting the body and mounting one adapter per
 * pass keeps every assertion about the adapter it names.
 */
export async function forEachAdapter(
  surface: JourneySurface,
  props: Record<string, unknown>,
  run: (context: AdapterJourneyContext) => Promise<void>,
): Promise<void> {
  const env = getDomEnvironment();
  for (const adapter of ADAPTER_NAMES) {
    env.reset();
    const { mount, update } = await mountAdapter(adapter, surface, props);
    try {
      await run({
        adapter,
        mount,
        document: mount.document,
        window: mount.window,
        update,
      });
    } finally {
      await mount.unmount();
    }
  }
}
