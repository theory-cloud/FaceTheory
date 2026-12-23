<script lang="ts">
  import { safeMetadataHref } from '../../stitch-admin/safe-url.js';
  import type { MetadataBadgeTone } from './types.js';

  let {
    label,
    detail = undefined,
    tone = 'neutral',
    href = undefined,
    title = undefined,
  }: {
    label?: unknown;
    detail?: unknown;
    tone?: MetadataBadgeTone;
    href?: string | undefined;
    title?: string | undefined;
  } = $props();

  const palette: Record<MetadataBadgeTone, { background: string; color: string }> = {
    neutral: {
      background: 'var(--stitch-color-surface-container-high, #e2e7ff)',
      color: 'var(--stitch-color-on-surface-variant, #464553)',
    },
    info: {
      background: 'var(--stitch-color-primary-container, #e0e0ff)',
      color: 'var(--stitch-color-on-primary-container, #000066)',
    },
    success: {
      background: 'var(--stitch-color-tertiary-container, #004c45)',
      color: 'var(--stitch-color-on-tertiary-container, #52c1b4)',
    },
    warning: {
      background: 'var(--stitch-color-secondary-container, #ffecc0)',
      color: 'var(--stitch-color-on-secondary-container, #3f2e00)',
    },
    danger: {
      background: 'var(--stitch-color-error-container, #ffdad6)',
      color: 'var(--stitch-color-on-error-container, #93000a)',
    },
  };

  const current = $derived(palette[tone]);
  const safeHref = $derived(safeMetadataHref(href));
  const badgeStyle = $derived(`display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:3px 10px;border-radius:9999px;font-size:12px;font-weight:500;line-height:1.4;background:${current.background};color:${current.color};`);
</script>

{#if safeHref !== undefined}
  <a
    class={`facetheory-stitch-metadata-badge facetheory-stitch-metadata-badge-${tone}`}
    href={safeHref}
    {title}
    style={`${badgeStyle}text-decoration:none;`}
  >
    <span>{label}</span>
    {#if detail !== undefined}
      <span class="facetheory-stitch-metadata-badge-detail" style="opacity:0.78;">{detail}</span>
    {/if}
  </a>
{:else}
  <span
    class={`facetheory-stitch-metadata-badge facetheory-stitch-metadata-badge-${tone}`}
    {title}
    style={badgeStyle}
  >
    <span>{label}</span>
    {#if detail !== undefined}
      <span class="facetheory-stitch-metadata-badge-detail" style="opacity:0.78;">{detail}</span>
    {/if}
  </span>
{/if}
