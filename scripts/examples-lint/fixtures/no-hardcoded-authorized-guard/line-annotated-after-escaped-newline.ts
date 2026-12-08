// Fixture: a real line-scoped annotation that follows a string continuation and
// exempts exactly the line below it. Both the continuation and the annotation are
// ordinary JavaScript, so neither may disturb the other.
export const gate = () => ({
  note: "a host notice \
that continues here",
  // examples-lint-allow: no-hardcoded-authorized-guard - a real own-line comment after a string continuation still exempts exactly one line.
  ok: true,
  plane: 'staff',
  tenant: 'example',
});
