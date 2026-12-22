<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    buttonClassName,
    resolveBlockedActionDescriptor,
    spinnerClassName,
    spinnerSvgSize,
    suppressButtonActivation,
    type BlockedActionReason,
    type ButtonSize,
    type ButtonVariant,
    type LoadingPlacement,
  } from '../../responsive-primitives/index.js';

  let {
    blockedReason = undefined,
    blockedReasons = undefined,
    reasonIdSeed = undefined,
    disabled = false,
    loading = false,
    loadingAnnouncement = 'Loading',
    loadingPlacement = 'replace-prefix',
    onclick = undefined,
    size = 'md',
    type = 'button',
    variant = 'primary',
    class: className = '',
    spinner,
    prefix,
    suffix,
    children,
    ...rest
  }: {
    /** Why this action cannot run yet (pattern G1). Must be `undefined` when the action is runnable. */
    blockedReason?: BlockedActionReason | string | null | undefined;
    blockedReasons?: ReadonlyArray<BlockedActionReason | string> | undefined;
    reasonIdSeed?: string | undefined;
    disabled?: boolean;
    loading?: boolean;
    loadingAnnouncement?: unknown;
    loadingPlacement?: LoadingPlacement;
    onclick?: ((event: MouseEvent) => void) | undefined;
    size?: ButtonSize;
    type?: 'button' | 'submit' | 'reset';
    variant?: ButtonVariant;
    class?: string;
    spinner?: Snippet;
    prefix?: Snippet;
    suffix?: Snippet;
    children?: Snippet;
    [key: string]: unknown;
  } = $props();

  const blocked = $derived(disabled || loading);
  const blockedDescriptor = $derived(
    resolveBlockedActionDescriptor({
      blocked: blockedReason !== undefined && blockedReason !== null,
      ...(blockedReason !== undefined && blockedReason !== null
        ? { blockedReason }
        : {}),
      ...(blockedReasons === undefined ? {} : { blockedReasons }),
      ...(reasonIdSeed === undefined ? {} : { id: reasonIdSeed }),
    }),
  );
  const describedBy = $derived(
    [
      rest['aria-describedby'],
      blockedDescriptor.describedBy,
    ]
      .filter(
        (value): value is string => typeof value === 'string' && value !== '',
      )
      .join(' '),
  );
  const resolvedClass = $derived(
    buttonClassName({
      blocked: blockedDescriptor.blocked,
      className,
      disabled,
      loading,
      loadingPlacement,
      size,
      variant,
    }),
  );
  const spinnerSize = $derived(size === 'lg' ? 'sm' : 'xs');
  const embeddedSpinnerClass = $derived(
    spinnerClassName({ size: spinnerSize, tone: 'current' }),
  );
  const pixelSize = $derived(spinnerSvgSize(spinnerSize));

  function handleClick(event: MouseEvent): void {
    if (blocked || blockedDescriptor.blocked) {
      suppressButtonActivation(event);
      return;
    }
    onclick?.(event);
  }
</script>


<button
  {...rest}
  class={resolvedClass}
  {type}
  disabled={blocked}
  aria-disabled={blocked || blockedDescriptor.blocked}
  aria-busy={loading ? 'true' : undefined}
  aria-describedby={describedBy === '' ? undefined : describedBy}
  data-blocked={blockedDescriptor.blocked ? 'true' : undefined}
  data-loading={loading ? 'true' : undefined}
  onclick={handleClick}
>
  {#if loading && loadingPlacement === 'prepend'}
    <span class="facetheory-rcp-button__spinner facetheory-rcp-button__spinner--prepend" aria-hidden="true">
      {#if spinner}
        {@render spinner()}
      {:else}
        <span class={embeddedSpinnerClass} role="status" aria-label="Loading" data-size={spinnerSize} data-tone="current">
          <svg
            class="facetheory-rcp-spinner__glyph"
            width={pixelSize}
            height={pixelSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
          <span class="facetheory-rcp-visually-hidden">Loading</span>
        </span>
      {/if}
    </span>
  {/if}

  {#if loading && loadingPlacement === 'replace-prefix'}
    <span class="facetheory-rcp-button__spinner facetheory-rcp-button__spinner--prefix" aria-hidden="true">
      {#if spinner}
        {@render spinner()}
      {:else}
        <span class={embeddedSpinnerClass} role="status" aria-label="Loading" data-size={spinnerSize} data-tone="current">
          <svg
            class="facetheory-rcp-spinner__glyph"
            width={pixelSize}
            height={pixelSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
          <span class="facetheory-rcp-visually-hidden">Loading</span>
        </span>
      {/if}
    </span>
  {:else if prefix}
    <span class="facetheory-rcp-button__prefix">{@render prefix()}</span>
  {/if}

  <span class="facetheory-rcp-button__content">{@render children?.()}</span>

  {#if loading && loadingPlacement === 'append'}
    <span class="facetheory-rcp-button__spinner facetheory-rcp-button__spinner--append" aria-hidden="true">
      {#if spinner}
        {@render spinner()}
      {:else}
        <span class={embeddedSpinnerClass} role="status" aria-label="Loading" data-size={spinnerSize} data-tone="current">
          <svg
            class="facetheory-rcp-spinner__glyph"
            width={pixelSize}
            height={pixelSize}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
          <span class="facetheory-rcp-visually-hidden">Loading</span>
        </span>
      {/if}
    </span>
  {:else if suffix}
    <span class="facetheory-rcp-button__suffix">{@render suffix()}</span>
  {/if}

  {#if loading}
    <span class="facetheory-rcp-visually-hidden" role="status" aria-live="polite">{loadingAnnouncement}</span>
  {/if}
</button>

{#if blockedDescriptor.blocked}
  <div
    id={blockedDescriptor.reasonId}
    class="facetheory-rcp-button-reason"
    data-blocked-reason="true"
  >
    <p class="facetheory-rcp-button-reason__label">{blockedDescriptor.reasonLabel}</p>
    {#if blockedDescriptor.reasonDetail !== undefined}
      <p class="facetheory-rcp-button-reason__detail">{blockedDescriptor.reasonDetail}</p>
    {/if}
    {#if blockedDescriptor.extraReasonLabels.length > 0}
      <ul class="facetheory-rcp-button-reason__list">
        {#each blockedDescriptor.extraReasonLabels as label, index (`${blockedDescriptor.reasonId}-${index}`)}
          <li>{label}</li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}
