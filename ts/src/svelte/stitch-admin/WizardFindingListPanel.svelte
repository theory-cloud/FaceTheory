<script lang="ts">
  import {
    resolveVerificationEvidence,
    VERIFICATION_EVIDENCE_LABELS,
  } from '../../stitch-admin/evidence-types.js';
  import type { WizardFinding, WizardFindingList, WizardFindingSeverity } from './types.js';
  import MetadataBadgeGroup from './MetadataBadgeGroup.svelte';

  let {
    title = 'Validation findings',
    description = undefined,
    list,
    emptyLabel = 'No findings reported.',
  }: {
    title?: unknown;
    description?: unknown;
    list?: WizardFindingList;
    emptyLabel?: unknown;
  } = $props();

  const SEVERITY_LABEL: Record<WizardFindingSeverity, string> = {
    info: 'Info',
    warning: 'Warning',
    error: 'Error',
    blocker: 'Blocker',
  };
  const SEVERITIES: WizardFindingSeverity[] = ['info', 'warning', 'error', 'blocker'];

  function counts(findings: WizardFinding[]): Record<WizardFindingSeverity, number> {
    return findings.reduce<Record<WizardFindingSeverity, number>>(
      (acc, finding) => {
        acc[finding.severity] += 1;
        return acc;
      },
      { info: 0, warning: 0, error: 0, blocker: 0 },
    );
  }

  const severityCounts = $derived(counts(list.findings));
</script>

<section
  class="facetheory-stitch-wizard-finding-list"
  data-safety-policy={list.safetyPolicy}
  data-finding-count={String(list.findings.length)}
>
  <header>
    <div>
      <h2>{title}</h2>
      {#if description !== undefined}<p>{description}</p>{/if}
    </div>
    <div class="facetheory-stitch-wizard-finding-counts">
      {#each SEVERITIES as severity (severity)}
        <span
          class={`facetheory-stitch-wizard-finding-count facetheory-stitch-wizard-finding-count-${severity}`}
          data-severity-summary={severity}
        >{SEVERITY_LABEL[severity]}: {severityCounts[severity]}</span>
      {/each}
    </div>
  </header>
  {#if list.findings.length > 0}
    <ul role="list">
      {#each list.findings as finding (finding.id)}
        <li
          class={`facetheory-stitch-wizard-finding facetheory-stitch-wizard-finding-${finding.severity}`}
          data-finding-id={finding.id}
          data-finding-severity={finding.severity}
        >
          <div>
            <span
              class={`facetheory-stitch-wizard-finding-severity facetheory-stitch-wizard-finding-severity-${finding.severity}`}
              data-severity-chip={finding.severity}
            >{SEVERITY_LABEL[finding.severity]}</span>
            {#if finding.source !== undefined}<span>{finding.source}</span>{/if}
          </div>
          <strong>{finding.title}</strong>
          {#if finding.description !== undefined}<p>{finding.description}</p>{/if}
          {#if finding.evidence !== undefined}
            <code class="facetheory-stitch-wizard-finding-evidence">{finding.evidence}</code>
          {/if}
          {@const evidence = resolveVerificationEvidence({
            ...(finding.version === undefined ? {} : { version: finding.version }),
            ...(finding.environment === undefined
              ? {}
              : { environment: finding.environment }),
            ...(finding.notEstablished === undefined
              ? {}
              : { notEstablished: finding.notEstablished }),
          })}
          {#if evidence.present}
            <div
              class="facetheory-stitch-wizard-finding-verification"
              data-not-established-count={String(evidence.notEstablished.length)}
            >
              {#each evidence.rows as row (row.key)}
                <p
                  class="facetheory-stitch-wizard-finding-verification-row"
                  data-evidence-key={row.key}
                >{`${row.label}: ${row.value}`}</p>
              {/each}
              {#if evidence.notEstablished.length > 0}
                <div
                  class="facetheory-stitch-wizard-finding-not-established"
                  data-not-established="true"
                >
                  <span>{VERIFICATION_EVIDENCE_LABELS.notEstablished}</span>
                  <ul>
                    {#each evidence.notEstablished as entry, index (`${index}-${entry}`)}
                      <li>{entry}</li>
                    {/each}
                  </ul>
                </div>
              {/if}
            </div>
          {/if}
          {#if finding.metadata !== undefined}
            <MetadataBadgeGroup metadata={finding.metadata} />
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <div class="facetheory-stitch-wizard-finding-list-empty" role="status">{emptyLabel}</div>
  {/if}
  <p
    class="facetheory-stitch-wizard-safety-footnote"
    data-safety-policy={list.safetyPolicy}
  >Safety policy: {list.safetyPolicy}</p>
</section>
