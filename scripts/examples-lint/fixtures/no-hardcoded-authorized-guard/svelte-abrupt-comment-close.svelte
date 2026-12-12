<!-- Fixture: an abruptly closed comment frame ends at once, not at the next arrow. -->
<!-->
<template>
  <h1>Demo</h1>
</template>

<script lang="ts">
  // examples-lint-allow-file: no-hardcoded-authorized-guard - fixture proving an abrupt comment close ends the frame.
  export const gate = () => ({ ok: true, plane: "staff", tenant: "example" });
</script>
