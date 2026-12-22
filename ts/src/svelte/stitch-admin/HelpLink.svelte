<script lang="ts">
  import { safeMetadataHref } from '../../stitch-admin/safe-url.js';
  import type { OperatorHelpRoute } from '../../stitch-admin/operator-visibility-types.js';

  let { route }: { route: OperatorHelpRoute } = $props();

  // Approved help route (pattern G3): a real link whose href passes the
  // safe-url guard; an unsafe target is dropped rather than rendered raw.
  const helpHref = $derived(safeMetadataHref(route.href));
</script>

{#if helpHref !== undefined}
  <div
    class="facetheory-stitch-operator-empty-state-help"
    style="margin-top:2px;"
  >
    <a
      href={helpHref}
      rel="noopener noreferrer"
      style="font-size:14px;color:var(--stitch-color-primary, #2f55d4);"
    >
      {route.label}
    </a>
  </div>
{/if}
