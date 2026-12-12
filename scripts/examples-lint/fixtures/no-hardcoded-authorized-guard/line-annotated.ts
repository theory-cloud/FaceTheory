// Fixture: a line-scoped annotation, written as its own line comment.
export const gate = () => ({
  // examples-lint-allow: no-hardcoded-authorized-guard - fixture proving an own-line comment annotation still exempts exactly one line.
  ok: true,
  plane: 'staff',
  tenant: 'example',
});
