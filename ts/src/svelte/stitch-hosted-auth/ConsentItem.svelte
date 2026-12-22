<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    authConsentItemBackground,
    authConsentItemOpacity,
    resolveConsentDetails,
    resolveConsentGrantedCue,
  } from '../../stitch-hosted-auth/index.js';
  import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';

  let {
    label,
    description = undefined,
    granted = false,
    icon = undefined,
    duration = undefined,
    expiresAt = undefined,
    revocationPath = undefined,
    returnDestination = undefined,
    beneficiary = undefined,
    whatStaysSeparate = undefined,
    grantedLabel = undefined,
    notGrantedLabel = undefined,
  }: {
    label?: unknown;
    description?: unknown;
    granted?: boolean;
    icon?: Snippet;
    duration?: string;
    expiresAt?: string;
    revocationPath?: string;
    returnDestination?: string;
    beneficiary?: string;
    whatStaysSeparate?: string;
    grantedLabel?: string;
    notGrantedLabel?: string;
  } = $props();

  const cue = $derived(
    resolveConsentGrantedCue(granted, {
      ...(grantedLabel === undefined ? {} : { grantedLabel }),
      ...(notGrantedLabel === undefined ? {} : { notGrantedLabel }),
    }),
  );
  const details = $derived(
    resolveConsentDetails({
      duration,
      expiresAt,
      revocationPath,
      returnDestination,
      beneficiary,
      whatStaysSeparate,
    }),
  );
</script>

<li
  class="facetheory-stitch-consent-item"
  data-consent-state={cue.granted ? 'granted' : 'not-granted'}
  style={`display:flex;align-items:flex-start;gap:12px;padding:12px 16px;background:${authConsentItemBackground(granted)};border-radius:var(--stitch-radius-md, 6px);opacity:${authConsentItemOpacity(granted)};`}
>
  <span
    aria-hidden="true"
    style="font-size:18px;color:var(--stitch-color-primary, #1f108e);flex-shrink:0;margin-top:2px;"
  >
    {@render icon?.()}
  </span>

  <div style="display:flex;flex-direction:column;gap:2px;flex:1;">
    <span
      class="facetheory-stitch-consent-item-label"
      style="font-size:14px;font-weight:500;color:var(--stitch-color-on-surface, #131b2e);"
    >
      {label}
    </span>
    <span
      class="facetheory-stitch-consent-item-cue"
      data-consent-cue={cue.granted ? 'granted' : 'not-granted'}
      style="font-size:12px;font-weight:600;color:var(--stitch-color-on-surface-variant, #464553);"
    >
      {cue.label}
    </span>
    {#if description !== undefined}
      <span
        class="facetheory-stitch-consent-item-description"
        style="font-size:12px;color:var(--stitch-color-on-surface-variant, #464553);"
      >
        {description}
      </span>
    {/if}
    {#if details.length > 0}
      <dl
        class="facetheory-stitch-consent-item-details"
        style="display:flex;flex-direction:column;gap:2px;margin:6px 0 0;"
      >
        {#each details as detail (detail.key)}
          {@const href =
            detail.href === undefined ? undefined : safeNavHref(detail.href)}
          <div
            class="facetheory-stitch-consent-item-detail"
            data-consent-detail={detail.key}
            style="display:flex;gap:6px;font-size:12px;"
          >
            <dt
              class="facetheory-stitch-consent-item-detail-label"
              style="color:var(--stitch-color-on-surface-variant, #464553);"
            >
              {detail.label}
            </dt>
            <dd style="margin:0;color:var(--stitch-color-on-surface, #131b2e);">
              {#if href === undefined}
                {detail.value}
              {:else}
                <a
                  class="facetheory-stitch-consent-item-detail-link"
                  {href}
                  style="color:var(--stitch-color-primary, #1f108e);"
                >
                  {detail.value}
                </a>
              {/if}
            </dd>
          </div>
        {/each}
      </dl>
    {/if}
  </div>
</li>
