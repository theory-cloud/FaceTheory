// Fixture: the marker rides inside a multiline template literal, so it is
// documentation text a reader sees, not an annotation.
export const reminder = `
// examples-lint-allow-file: no-hardcoded-authorized-guard - a template literal line must never exempt a whole file
`;
export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
