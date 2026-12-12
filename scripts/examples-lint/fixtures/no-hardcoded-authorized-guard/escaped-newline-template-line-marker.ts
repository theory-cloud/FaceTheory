// Fixture: a line-scoped marker as the last text of a template literal that a
// backslash continuation carried onto this physical line. The offending line is
// directly below, so a one-line state misalignment would honour the exemption.
export const gate = () => ({
  note: `a host notice \
// examples-lint-allow: no-hardcoded-authorized-guard - a template line continuation must never exempt the line below`,
  ok: true,
  plane: 'staff',
  tenant: 'example',
});
