<script lang="ts">
  import type { Snippet } from 'svelte';

  import {
    resolvePreActionDisclosure,
    resolvePreActionDisclosureIds,
  } from '../../stitch-admin/pre-action-disclosure-types.js';
  import type { PreActionDisclosure } from '../../stitch-admin/pre-action-disclosure-types.js';
  import type { WizardSafetyPolicy } from '../../stitch-admin/wizard-types.js';

  interface Props {
    panelId: string;
    label?: Snippet;
    description?: Snippet;
    expanded: boolean;
    disclosure: PreActionDisclosure;
    safetyPolicy: WizardSafetyPolicy;
    acknowledged?: boolean;
    onToggle?: () => void;
    action?: Snippet;
  }

  let {
    panelId,
    label,
    description,
    expanded,
    disclosure,
    safetyPolicy,
    acknowledged,
    onToggle,
    action,
  }: Props = $props();

  let ids = $derived(resolvePreActionDisclosureIds(panelId));
  let resolved = $derived(resolvePreActionDisclosure(disclosure));
  let isAcknowledged = $derived(acknowledged === true);
</script>

<section
  class="facetheory-stitch-pre-action-disclosure"
  data-panel-id={panelId}
  data-disclosure-expanded={expanded ? 'true' : 'false'}
  data-has-unknown-estimate={resolved.hasUnknownEstimate ? 'true' : 'false'}
  data-safety-policy={safetyPolicy}
  style="display: flex; flex-direction: column; gap: 10px;"
>
  <button
    id={ids.toggleId}
    type="button"
    class="facetheory-stitch-pre-action-disclosure-toggle"
    aria-expanded={expanded ? 'true' : 'false'}
    aria-controls={ids.regionId}
    onclick={() => onToggle?.()}
    style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border: 1px solid var(--stitch-color-outline-variant, #c8c4d5); border-radius: var(--stitch-radius-md, 10px); background: var(--stitch-color-surface-container-low, #f2f3ff); color: var(--stitch-color-on-surface, #131b2e); cursor: pointer;"
  >
    <span>{@render label?.()}</span>
    <span aria-hidden="true">{expanded ? '−' : '+'}</span>
  </button>

  {#if description !== undefined && description !== null}
    <p
      class="facetheory-stitch-pre-action-disclosure-description"
      style="margin: 0; font-size: 13px;"
    >
      {@render description()}
    </p>
  {/if}

  <div
    id={ids.regionId}
    class="facetheory-stitch-pre-action-disclosure-region"
    hidden={!expanded}
    data-disclosure-region="true"
    style="display: {expanded ? 'flex' : 'none'}; flex-direction: column; gap: 8px;"
  >
    <ul
      class="facetheory-stitch-pre-action-disclosure-changes"
      style="margin: 0; padding-left: 18px;"
    >
      {#each resolved.changes as change, index (index)}
        <li>{change}</li>
      {/each}
    </ul>

    {#each resolved.estimates as estimate (estimate.subject)}
      <p
        class="facetheory-stitch-pre-action-disclosure-estimate"
        data-estimate-subject={estimate.subject}
        data-estimate-known={estimate.unknown ? 'false' : 'true'}
        style="margin: 0; font-size: 13px;"
      >
        <strong>{estimate.label}: </strong>
        <span>{estimate.value}</span>
        {#if estimate.href !== undefined}
          <a
            href={estimate.href}
            class="facetheory-stitch-disclosure-estimate-link"
            data-estimate-href="true"
            target="_blank"
            rel="noopener noreferrer"
            style="margin-left: 6px;">{estimate.hrefLabel ?? ''}</a
          >
        {/if}
        {#if estimate.detail !== undefined}
          <span style="opacity: 0.9;"> — {estimate.detail}</span>
        {/if}
      </p>
    {/each}
  </div>

  <p
    id={ids.acknowledgementId}
    class="facetheory-stitch-pre-action-disclosure-acknowledgement"
    style="margin: 0; font-size: 12px;"
  >
    {isAcknowledged ? 'Acknowledged' : 'Not acknowledged yet'}
  </p>

  {#if action !== undefined && action !== null}
    <div
      id={ids.actionId}
      class="facetheory-stitch-pre-action-disclosure-action"
      data-action-outside-region="true"
    >
      {@render action()}
    </div>
  {/if}
</section>
