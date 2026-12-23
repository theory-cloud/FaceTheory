<script lang="ts">
  import type { WizardCapability, WizardCapabilityIntent, WizardCapabilityReview } from './types.js';
  import { resolveCapabilityReviewDetails } from '../../stitch-admin/wizard-types.js';
  import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';

  let {
    title = 'Capability review',
    description = undefined,
    review,
    emptyLabel = 'No capabilities to review.',
  }: {
    title?: unknown;
    description?: unknown;
    review: WizardCapabilityReview;
    emptyLabel?: unknown;
  } = $props();

  const REDACTED_MARKER = '[redacted]';
  const INTENT_LABEL: Record<WizardCapabilityIntent, string> = {
    requested: 'Requested',
    granted: 'Granted',
    denied: 'Denied',
  };

  function isRedacted(capability: WizardCapability): boolean {
    return capability.sensitivity === 'redacted';
  }
  function isSensitive(capability: WizardCapability): boolean {
    return capability.sensitivity === 'sensitive';
  }
  /**
   * Consent-review rows for a capability (pattern G7) — duration, expiry,
   * revocation path, return destination, beneficiary, what stays separate.
   * Omitted when the host supplies none.
   */
  function capabilityDetails(capability: WizardCapability) {
    return resolveCapabilityReviewDetails(capability);
  }
</script>

<section
  class="facetheory-stitch-wizard-capability-review"
  data-safety-policy={review.safetyPolicy}
  data-capability-count={String(review.capabilities.length)}
>
  <header>
    <h2>{title}</h2>
    {#if description !== undefined}<p>{description}</p>{/if}
  </header>
  {#if review.capabilities.length > 0}
    <ul role="list">
      {#each review.capabilities as capability (capability.key)}
        {@const redacted = isRedacted(capability)}
        {@const sensitive = isSensitive(capability)}
        <li
          class={`facetheory-stitch-wizard-capability facetheory-stitch-wizard-capability-${capability.intent} facetheory-stitch-wizard-capability-sensitivity-${capability.sensitivity}`}
          data-capability-key={capability.key}
          data-capability-intent={capability.intent}
          data-capability-sensitivity={capability.sensitivity}
        >
          <div>
            <strong>{capability.label}</strong>
            {#if !redacted && capability.description !== undefined}
              <p>{capability.description}</p>
            {/if}
            {#if redacted}
              <span class="facetheory-stitch-wizard-capability-redaction">{REDACTED_MARKER}</span>
            {:else if sensitive}
              <span class="facetheory-stitch-wizard-capability-sensitive">Detail suppressed (sensitive).</span>
            {:else if capability.detail !== undefined}
              <span>{capability.detail}</span>
            {/if}
            {#if capabilityDetails(capability).length > 0}
              <dl
                class="facetheory-stitch-wizard-capability-details"
                style="display:flex;flex-direction:column;gap:2px;margin:4px 0 0;"
              >
                {#each capabilityDetails(capability) as detail (detail.key)}
                  {@const href =
                    detail.href === undefined ? undefined : safeNavHref(detail.href)}
                  <div
                    class="facetheory-stitch-wizard-capability-detail"
                    data-consent-detail={detail.key}
                    style="display:flex;gap:6px;font-size:12px;"
                  >
                    <dt>{detail.label}</dt>
                    <dd style="margin:0;">
                      {#if href === undefined}
                        {detail.value}
                      {:else}
                        <a {href}>{detail.value}</a>
                      {/if}
                    </dd>
                  </div>
                {/each}
              </dl>
            {/if}
          </div>
          <span
            class={`facetheory-stitch-wizard-capability-intent facetheory-stitch-wizard-capability-intent-${capability.intent}`}
            data-intent-chip={capability.intent}
          >{INTENT_LABEL[capability.intent]}</span>
        </li>
      {/each}
    </ul>
  {:else}
    <div class="facetheory-stitch-wizard-capability-review-empty" role="status">{emptyLabel}</div>
  {/if}
  <p
    class="facetheory-stitch-wizard-safety-footnote"
    data-safety-policy={review.safetyPolicy}
  >Safety policy: {review.safetyPolicy}</p>
</section>
