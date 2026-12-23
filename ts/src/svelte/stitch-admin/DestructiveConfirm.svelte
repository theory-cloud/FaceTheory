<script lang="ts">
  import { stableIdSuffix } from '../../responsive-primitives/index.js';

  let {
    title,
    description = undefined,
    requireText = undefined,
    confirmLabel = undefined,
    cancelLabel = undefined,
    onCancel = undefined,
    onConfirm = undefined,
    loading = false,
    blockedReason = null,
  }: {
    title?: unknown;
    description?: unknown;
    requireText?: string | undefined;
    confirmLabel?: unknown;
    cancelLabel?: unknown;
    onCancel?: (() => void) | undefined;
    onConfirm?: (() => void) | undefined;
    loading?: boolean;
    /** Why the confirmation cannot proceed yet (pattern G1). */
    blockedReason?: string | null;
  } = $props();

  let typed = $state('');

  const confirmable = $derived(requireText === undefined || typed === requireText);
  const reasonText = $derived(
    blockedReason === null || blockedReason === undefined
      ? requireText !== undefined && !confirmable
        ? `Type "${requireText}" to confirm to continue.`
        : undefined
      : blockedReason,
  );
  const blocked = $derived(reasonText !== undefined);
  const reasonId = $derived(
    reasonText === undefined
      ? undefined
      : `facetheory-stitch-destructive-confirm-reason-${stableIdSuffix(reasonText)}`,
  );
</script>

<div
  class="facetheory-stitch-destructive-confirm"
  style="display:flex;flex-direction:column;gap:16px;padding:4px 0;"
>
  <div style="display:flex;flex-direction:column;gap:6px;">
    <h2 style="margin:0;font-size:18px;color:var(--stitch-color-on-surface, #131b2e);">
      {title}
    </h2>
    {#if description !== undefined}
      <p
        style="margin:0;font-size:14px;line-height:1.5;color:var(--stitch-color-on-surface-variant, #464553);"
      >
        {description}
      </p>
    {/if}
  </div>

  {#if requireText !== undefined}
    <div style="display:flex;flex-direction:column;gap:6px;">
      <label
        style="font-size:12px;color:var(--stitch-color-on-surface-variant, #464553);"
      >
        Type "{requireText}" to confirm
      </label>
      <input
        bind:value={typed}
        placeholder={requireText}
        aria-label={`Type ${requireText} to confirm`}
        style="padding:10px 12px;border-radius:var(--stitch-radius-md, 6px);border:1px solid var(--stitch-color-outline-variant, #c8c4d5);"
      />
    </div>
  {/if}

  <div
    style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;"
  >
    <button
      type="button"
      disabled={loading}
      onclick={onCancel}
      style="padding:10px 14px;border-radius:var(--stitch-radius-md, 6px);border:1px solid var(--stitch-color-outline-variant, #c8c4d5);background:transparent;cursor:pointer;"
    >
      {#if cancelLabel !== undefined}
        {cancelLabel}
      {:else}
        Cancel
      {/if}
    </button>
    <button
      type="button"
      disabled={loading || (!blocked && !confirmable)}
      aria-disabled={blocked ? 'true' : undefined}
      aria-describedby={reasonId}
      data-blocked={blocked ? 'true' : undefined}
      onclick={blocked ? undefined : onConfirm}
      style="padding:10px 14px;border-radius:var(--stitch-radius-md, 6px);border:none;background:var(--stitch-color-error, #ba1a1a);color:#ffffff;cursor:pointer;"
    >
      {#if loading}
        Loading…
      {:else if confirmLabel !== undefined}
        {confirmLabel}
      {:else}
        Delete
      {/if}
    </button>
  </div>

  {#if blocked}
    <p
      id={reasonId}
      class="facetheory-stitch-destructive-confirm-reason"
      data-blocked-reason="true"
      style="margin:0;font-size:13px;line-height:1.5;color:var(--stitch-color-on-surface-variant, #464553);text-align:right;"
    >
      {reasonText}
    </p>
  {/if}
</div>
