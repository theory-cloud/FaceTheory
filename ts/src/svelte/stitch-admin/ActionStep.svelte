<script lang="ts">
  import type { Snippet } from 'svelte';

  import { resolveBlockedActionDescriptor } from '../../responsive-primitives/index.js';
  import type { BlockedActionReason } from '../../responsive-primitives/index.js';
  import { resolveActionStepIds } from '../../stitch-admin/action-step-types.js';
  import type { ActionStepInspection } from '../../stitch-admin/action-step-types.js';
  import type { WizardSafetyPolicy } from '../../stitch-admin/wizard-types.js';
  import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';

  let {
    stepKey,
    heading,
    description = undefined,
    forward,
    exit,
    inspection = undefined,
    safetyPolicy = undefined,
    onForward = undefined,
    onExit = undefined,
    class: className = '',
  }: {
    stepKey: string;
    heading?: Snippet;
    description?: Snippet;
    forward: {
      label?: Snippet;
      blocked?: boolean;
      reason?: BlockedActionReason | string | null;
      additionalReasons?: ReadonlyArray<BlockedActionReason | string>;
      id?: string;
    };
    exit: { label?: Snippet; href?: string; description?: Snippet };
    inspection?: ActionStepInspection | undefined;
    safetyPolicy?: WizardSafetyPolicy | undefined;
    onForward?: (() => void) | undefined;
    onExit?: (() => void) | undefined;
    class?: string;
  } = $props();

  const ids = $derived(resolveActionStepIds(stepKey, forward.id, inspection));
  const blockedDescriptor = $derived(
    resolveBlockedActionDescriptor({
      blocked: forward.blocked === true,
      ...(forward.reason === undefined ? {} : { blockedReason: forward.reason }),
      ...(forward.additionalReasons === undefined
        ? {}
        : { blockedReasons: forward.additionalReasons }),
      id: ids.forwardId,
    }),
  );
  const reasonNodeId = $derived(blockedDescriptor.reasonId ?? ids.reasonId);
  const exitHref = $derived(safeNavHref(exit.href));
  const inspectionHref = $derived(safeNavHref(inspection?.href));

  function handleForward(event: MouseEvent): void {
    if (blockedDescriptor.blocked) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onForward?.();
  }
</script>

<section
  class={['facetheory-action-step', className].filter(Boolean).join(' ')}
  aria-labelledby={ids.headingId}
  data-action-step={stepKey}
  data-forward-blocked={blockedDescriptor.blocked ? 'true' : 'false'}
  data-safety-policy={safetyPolicy}
>
  <h2 id={ids.headingId} class="facetheory-action-step__heading">
    {@render heading?.()}
  </h2>

  {#if description}
    <p class="facetheory-action-step__description">{@render description()}</p>
  {/if}

  {#if blockedDescriptor.blocked}
    <div
      id={reasonNodeId}
      class="facetheory-action-step__reason"
      data-blocked-reason="true"
    >
      <p class="facetheory-action-step__reason-label">{blockedDescriptor.reasonLabel}</p>
      {#if blockedDescriptor.reasonDetail !== undefined}
        <p class="facetheory-action-step__reason-detail">{blockedDescriptor.reasonDetail}</p>
      {/if}
      {#if blockedDescriptor.extraReasonLabels.length > 0}
        <ul class="facetheory-action-step__reason-list">
          {#each blockedDescriptor.extraReasonLabels as label, index (`${reasonNodeId}-${index}`)}
            <li>{label}</li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}

  <button
    type="button"
    id={ids.forwardId}
    class="facetheory-action-step__forward"
    aria-disabled={blockedDescriptor.blocked ? 'true' : undefined}
    aria-describedby={blockedDescriptor.blocked ? reasonNodeId : undefined}
    data-blocked={blockedDescriptor.blocked ? 'true' : undefined}
    onclick={handleForward}
  >
    {@render forward.label?.()}
  </button>

  {#if inspection !== undefined}
    <div class="facetheory-action-step__inspection" id={ids.inspectionId}>
      {#if inspectionHref === undefined}
        <span>{inspection.label}</span>
      {:else}
        <a href={inspectionHref} rel="noopener noreferrer">{inspection.label}</a>
      {/if}
      {#if inspection.detail !== undefined}
        <p class="facetheory-action-step__inspection-detail">{inspection.detail}</p>
      {/if}
    </div>
  {/if}

  <div class="facetheory-action-step__exit">
    {#if exitHref === undefined}
      <button
        type="button"
        id={ids.exitId}
        class="facetheory-action-step__exit-control"
        onclick={() => onExit?.()}
      >
        {@render exit.label?.()}
      </button>
    {:else}
      <a
        id={ids.exitId}
        class="facetheory-action-step__exit-link"
        href={exitHref}
        rel="noopener noreferrer"
      >
        {@render exit.label?.()}
      </a>
    {/if}
    {#if exit.description}
      <p class="facetheory-action-step__exit-description">{@render exit.description()}</p>
    {/if}
  </div>
</section>
