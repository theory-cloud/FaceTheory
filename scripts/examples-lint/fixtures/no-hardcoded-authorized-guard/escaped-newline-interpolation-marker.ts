// Fixture: the swallowed newline is inside a string that sits inside a template
// interpolation, so the scan has to keep the `${ … }` depth intact across the
// continuation. The marker is string content, not a comment, and must never
// exempt the file.
const label = 'x';

export const reminder = `a ${label} ${'host' + " notice \
// examples-lint-allow-file: no-hardcoded-authorized-guard - a string continuation inside an interpolation must never exempt a whole file"} notice`;

export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
