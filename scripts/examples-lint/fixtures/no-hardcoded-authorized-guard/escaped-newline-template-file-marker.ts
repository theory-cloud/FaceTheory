// Fixture: the marker rides inside a template literal that continues onto the
// next physical line with a backslash line continuation. Template text is not a
// comment, so it must never exempt the file — and the continuation must still
// leave the following physical line recognised as the template's own line.
export const reminder = `a host notice \
// examples-lint-allow-file: no-hardcoded-authorized-guard - a template line continuation must never exempt a whole file`;

export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
