<!-- Fixture: the marker is Svelte markup, not a comment in the script. -->
<script lang="ts">
  export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
</script>

<section>
  // examples-lint-allow-file: no-hardcoded-authorized-guard - Svelte markup is not a comment
</section>
