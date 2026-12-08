// Fixture: a real own-line file annotation that follows a string line
// continuation. The continuation keeps the string open across one physical line,
// and the scan has to return to code afterwards, so this exemption stands.
export const reminder =
  "a host notice \
that continues here";

// examples-lint-allow-file: no-hardcoded-authorized-guard - a real own-line comment in code after a string continuation still exempts.
export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
