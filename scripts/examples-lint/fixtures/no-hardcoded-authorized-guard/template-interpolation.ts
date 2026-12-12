// Fixture: an interpolation-heavy template precedes a real file annotation. The
// scan tracks `${ … }` bodies and nested templates, so the comment below still
// counts as code.
const label = 'x';
export const reminder = `a${label === 'x' ? `b${{ k: 'v' }.k}` : 'c'}d`;
// examples-lint-allow-file: no-hardcoded-authorized-guard - a real own-line comment after an interpolation-heavy template still exempts.
export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
