<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { WizardRecoveryState, WizardRecoveryStatus } from './types.js';
  import { WIZARD_LEAVING_BEHAVIOR_LABELS } from '../../stitch-admin/wizard-types.js';
  import MetadataBadgeGroup from './MetadataBadgeGroup.svelte';

  let {
    title = 'Wizard recovery',
    status,
    actions = undefined,
    emptyLabel = 'No recovery details available.',
  }: {
    title?: unknown;
    status: WizardRecoveryStatus;
    actions?: Snippet;
    emptyLabel?: unknown;
  } = $props();

  const RECOVERY_LABEL: Record<WizardRecoveryState, string> = {
    fresh: 'Fresh session',
    unsaved: 'Not saved yet',
    'in-flight': 'Work in progress',
    resumable: 'Resumable',
    expired: 'Expired',
    failed: 'Failed',
    unknown: 'Recovery unknown',
  };

  const role = $derived(
    status.state === 'failed' || status.state === 'unknown' ? 'alert' : 'status',
  );
  const chipLabel = $derived(status.label ?? RECOVERY_LABEL[status.state]);
  const leavingLabel = $derived(
    status.leavingBehavior === undefined
      ? undefined
      : WIZARD_LEAVING_BEHAVIOR_LABELS[status.leavingBehavior],
  );
  const hasSummary = $derived(
    status.label !== undefined ||
      status.description !== undefined ||
      status.ageLabel !== undefined,
  );
</script>

<section
  class={`facetheory-stitch-wizard-recovery facetheory-stitch-wizard-recovery-${status.state}`}
  data-recovery-state={status.state}
  data-leaving-behavior={status.leavingBehavior}
  {role}
>
  <header>
    <h2>{title}</h2>
    <span
      class={`facetheory-stitch-wizard-recovery-chip facetheory-stitch-wizard-recovery-chip-${status.state}`}
      data-recovery-chip={status.state}
    >{chipLabel}</span>
  </header>
  {#if status.description !== undefined}
    <p>{status.description}</p>
  {/if}
  {#if leavingLabel !== undefined}
    <p
      class="facetheory-stitch-wizard-recovery-leaving"
      data-leaving-behavior={status.leavingBehavior}
    >
      {leavingLabel}
    </p>
  {/if}
  {#if !hasSummary}
    <p class="facetheory-stitch-wizard-recovery-empty">{emptyLabel}</p>
  {/if}
  {#if status.lastSavedAt !== undefined || status.ageLabel !== undefined}
    <dl class="facetheory-stitch-wizard-recovery-metadata">
      {#if status.lastSavedAt !== undefined}
        <dt>Last saved</dt><dd>{status.lastSavedAt}</dd>
      {/if}
      {#if status.ageLabel !== undefined}
        <dt>Age</dt><dd>{status.ageLabel}</dd>
      {/if}
    </dl>
  {/if}
  {#if status.resumeTokenReference !== undefined}
    <div
      class="facetheory-stitch-wizard-recovery-resume-token"
      data-resume-token-redacted={status.resumeTokenReference.redacted ? 'true' : 'false'}
    >
      <span>Resume token</span>
      <code>{status.resumeTokenReference.label}</code>
    </div>
  {/if}
  {#if status.metadata !== undefined}
    <MetadataBadgeGroup metadata={status.metadata} />
  {/if}
  {@render actions?.()}
</section>
