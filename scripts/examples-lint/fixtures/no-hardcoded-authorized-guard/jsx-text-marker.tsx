// Fixture: the marker is JSX text a browser renders, not a comment.
export const Panel = () => (
  <section>
    // examples-lint-allow-file: no-hardcoded-authorized-guard - JSX children are markup, not comments
  </section>
);

export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
