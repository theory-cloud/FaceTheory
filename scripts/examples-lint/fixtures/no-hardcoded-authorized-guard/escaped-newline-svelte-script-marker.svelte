<!-- Fixture: only script content is code, and a template line continuation
     inside the script must not slide the script line states. -->
<script lang="ts">
  export const reminder = `a host notice \
// examples-lint-allow-file: no-hardcoded-authorized-guard - a script template continuation must never exempt a whole file`;

  export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
</script>

<section>
  <p>{reminder}</p>
</section>
