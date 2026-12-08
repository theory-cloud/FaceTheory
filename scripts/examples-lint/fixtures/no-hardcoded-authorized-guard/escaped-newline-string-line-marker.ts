// Fixture: a line-scoped marker that a string line continuation swallowed. The
// offending line sits directly below the marker, so a one-line state misalignment
// would honour the exemption and hide a real violation.
export const gate = () => ({
  note: "a host notice \
// examples-lint-allow: no-hardcoded-authorized-guard - a string line continuation must never exempt the line below",
  ok: true,
  plane: 'staff',
  tenant: 'example',
});
