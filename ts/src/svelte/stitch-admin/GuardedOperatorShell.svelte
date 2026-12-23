<script lang="ts">
  import type { Snippet } from 'svelte';

  import HelpLink from './HelpLink.svelte';
  import { operatorEmptyStateIntentLabel as intentLabel } from './operator-empty-intent.js';
  import { resolveOperatorGuardView } from '../../stitch-admin/operator-visibility-types.js';
  import type {
    OperatorGuardStatus,
    OperatorPlaceholderDataPolicy,
  } from './types.js';

  let {
    guard,
    authorized = undefined,
    unauthorized = undefined,
    loading = undefined,
    error = undefined,
    unknown = undefined,
    placeholderDataPolicy = 'no-production-like-data',
    children,
  }: {
    guard: OperatorGuardStatus;
    authorized?: unknown;
    unauthorized?: unknown;
    loading?: unknown;
    error?: unknown;
    /** "We could not check" replacement (pattern G3), distinct from unauthorized. */
    unknown?: unknown;
    placeholderDataPolicy?: OperatorPlaceholderDataPolicy;
    children?: Snippet;
  } = $props();

  const guardView = $derived(
    resolveOperatorGuardView(guard, placeholderDataPolicy),
  );

  const fallbackConfig = $derived(guardView.config);
</script>

<section
  class={`facetheory-stitch-guarded-operator-shell facetheory-stitch-guarded-operator-shell-${guard.state}`}
  data-operator-guard-state={guard.state}
  data-operator-guard-unverified={guardView.unverified ? 'true' : undefined}
  style="display:flex;flex-direction:column;gap:16px;min-width:0;"
>
  {#if guard.state === 'authorized'}
    {#if children}{@render children()}{:else}{authorized}{/if}
  {:else if guard.state === 'unauthorized' && unauthorized !== undefined}
    {unauthorized}
  {:else if guard.state === 'unknown' && unknown !== undefined}
    {unknown}
  {:else if guard.state === 'loading' && loading !== undefined}
    {loading}
  {:else if guard.state === 'error' && error !== undefined}
    {error}
  {:else}
    <section
      class={`facetheory-stitch-operator-empty-state facetheory-stitch-operator-empty-state-${fallbackConfig.intent}`}
      data-empty-intent={fallbackConfig.intent}
      data-placeholder-policy={fallbackConfig.placeholderDataPolicy}
      role={fallbackConfig.intent === 'error' ? 'alert' : 'status'}
      style="display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:24px;border-radius:var(--stitch-radius-lg, 12px);background:var(--stitch-color-surface-container-low, #f2f3ff);color:var(--stitch-color-on-surface, #131b2e);"
    >
      <span
        class="facetheory-stitch-operator-empty-state-intent"
        style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:var(--stitch-color-on-surface-variant, #464553);"
      >
        {intentLabel(fallbackConfig.intent)}
      </span>
      <strong style="font-size:16px;">{fallbackConfig.title}</strong>
      {#if fallbackConfig.description !== undefined}
        <p
          style="margin:0;font-size:14px;line-height:1.5;color:var(--stitch-color-on-surface-variant, #464553);"
        >
          {fallbackConfig.description}
        </p>
      {/if}
      {#if fallbackConfig.helpRoute !== undefined}
        <HelpLink route={fallbackConfig.helpRoute} />
      {/if}
    </section>
  {/if}
</section>
