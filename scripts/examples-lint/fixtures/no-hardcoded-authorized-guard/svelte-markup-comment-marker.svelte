<!-- Fixture: a marker written as markup comment text is not a source comment. -->
<template>
  <!-- examples-lint-allow-file: no-hardcoded-authorized-guard - comment text is not an annotation -->
  <h1>Demo</h1>
</template>

<script lang="ts">
  export const gate = () => ({ ok: true, plane: "staff", tenant: "example" });
</script>
