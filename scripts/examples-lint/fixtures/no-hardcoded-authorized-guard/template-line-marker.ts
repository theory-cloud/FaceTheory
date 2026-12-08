// Fixture: the marker is the last line of a multiline template literal and sits
// directly above the offending line. Template content is not a comment, so the
// line-scoped exemption must not apply.
export const gate = () => ({
  note: `reminder
// examples-lint-allow: no-hardcoded-authorized-guard - a template literal line must never exempt the line below
`,  ok: true, plane: 'staff', tenant: 'example' });
