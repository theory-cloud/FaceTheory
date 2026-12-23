<script lang="ts">
  import type { Snippet } from 'svelte';

  import { stableIdSuffix } from '../../responsive-primitives/index.js';
  import {
    COPY_FALLBACK_CLASS,
    COPY_FALLBACK_LABEL,
    COPY_IDLE_OUTCOME,
    COPY_STATUS_REGION_CLASS,
    COPY_SUCCESS_MESSAGE,
    copyFailedOutcome,
    copySucceededOutcome,
    resolveCopyableCodeIds,
    writeTextToClipboard,
  } from '../../stitch-admin/copyable-code-types.js';
  import type { CopyOutcome } from '../../stitch-admin/copyable-code-types.js';

  let {
    code,
    copyLabel = 'Copy',
    size = 'md',
    onCopy = undefined,
    onCopyFailed = undefined,
    idSeed = undefined,
    children,
  }: {
    code?: string;
    copyLabel?: string;
    size?: 'sm' | 'md';
    onCopy?: ((code: string) => void) | undefined;
    onCopyFailed?: ((code: string) => void) | undefined;
    idSeed?: string | undefined;
    children?: Snippet;
  } = $props();

  let outcome = $state<CopyOutcome>(COPY_IDLE_OUTCOME);

  const payload = $derived(code ?? '');
  const ids = $derived(
    resolveCopyableCodeIds(
      idSeed ?? `facetheory-stitch-copyable-code-${stableIdSuffix(payload)}`,
    ),
  );

  async function handleCopy(): Promise<void> {
    const ok = await writeTextToClipboard(payload);
    if (ok) {
      outcome = copySucceededOutcome();
      onCopy?.(payload);
      return;
    }
    outcome = copyFailedOutcome();
    onCopyFailed?.(payload);
  }

  const padding = $derived(size === 'sm' ? '2px 8px' : '4px 10px');
  const fontSize = $derived(size === 'sm' ? '11px' : '12px');
  const copyState = $derived(
    outcome.ok ? 'copied' : outcome.showFallback ? 'failed' : 'idle',
  );
</script>

<span
  class="facetheory-stitch-copyable-code"
  data-copy-state={copyState}
  style={`display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;padding:${padding};font-size:${fontSize};font-family:var(--stitch-font-label, ui-monospace, SFMono-Regular, Menlo, monospace);color:var(--stitch-color-on-surface, #131b2e);background:var(--stitch-color-surface-container-low, #f2f3ff);border-radius:var(--stitch-radius-md, 8px);max-width:100%;`}
>
  <code
    id={ids.codeId}
    class="facetheory-stitch-copyable-code-value"
    style="font-family:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;"
  >
    {#if children}{@render children()}{:else}{code}{/if}
  </code>
  <button
    id={ids.buttonId}
    type="button"
    aria-label={copyLabel}
    aria-describedby={outcome.message === '' ? undefined : ids.statusId}
    class="facetheory-stitch-copyable-code-button"
    onclick={handleCopy}
    style="display:inline-flex;align-items:center;justify-content:center;padding:2px 6px;font-size:11px;font-weight:600;color:var(--stitch-color-on-surface-variant, #464553);background:transparent;border:none;border-radius:6px;cursor:pointer;"
  >
    {outcome.replacedLabel ? COPY_SUCCESS_MESSAGE : copyLabel}
  </button>
  <span
    id={ids.statusId}
    class={COPY_STATUS_REGION_CLASS}
    role="status"
    aria-live="polite"
    aria-atomic="true"
    style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0, 0, 0, 0);white-space:nowrap;border:0;"
  >{outcome.message}</span>
  {#if outcome.showFallback}
    <span
      id={ids.fallbackId}
      class={COPY_FALLBACK_CLASS}
      data-copy-fallback="true"
      style="flex-basis:100%;display:block;margin-top:4px;"
    >
      <span
        class="facetheory-stitch-copyable-code-fallback-label"
        style="display:block;font-size:11px;font-weight:600;"
      >{COPY_FALLBACK_LABEL}</span>
      <code
        class="facetheory-stitch-copyable-code-fallback-value"
        style="display:block;font-family:inherit;white-space:pre-wrap;overflow-wrap:anywhere;overflow:visible;text-overflow:clip;user-select:all;"
      >{code}</code>
    </span>
  {/if}
</span>
