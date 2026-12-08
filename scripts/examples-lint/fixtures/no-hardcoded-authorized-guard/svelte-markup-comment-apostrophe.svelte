<!-- Fixture: the comment's apostrophe must not swallow the script below. -->
<template>
  <h1>Demo</h1>
</template>

<script lang="ts">
  // examples-lint-allow-file: no-hardcoded-authorized-guard - fixture proving a markup comment cannot hide a script annotation.
  export const gate = () => ({ ok: true, plane: "staff", tenant: "example" });
</script>
