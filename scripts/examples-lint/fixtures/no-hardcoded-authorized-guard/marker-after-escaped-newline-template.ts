// Fixture: a real own-line file annotation that follows a template line
// continuation whose interpolation body also carries one. The scan has to close
// the interpolation and the template, then place the comment in code.
const label = 'x';

export const reminder = `a ${label} ${'host' + " notice \
that continues here"} notice`;

// examples-lint-allow-file: no-hardcoded-authorized-guard - a real own-line comment in code after a template continuation still exempts.
export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
