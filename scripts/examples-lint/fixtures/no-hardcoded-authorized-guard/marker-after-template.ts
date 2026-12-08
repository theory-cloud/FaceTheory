// Fixture: a template literal precedes a real file annotation. The scan has to
// return to code after the template, so the own-line comment below still counts.
export const reminder = `
examples-lint-allow-file: no-hardcoded-authorized-guard - text inside a template literal is not an annotation
`;
// examples-lint-allow-file: no-hardcoded-authorized-guard - a real own-line comment in code, exempting the intentional host-side stub below.
export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
