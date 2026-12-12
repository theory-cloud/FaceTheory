// Fixture: the marker rides inside a double-quoted string that continues onto the
// next physical line with a backslash line continuation. That is one statement,
// not a comment, so the marker must never exempt the file. A state scan that
// steps over the newline without recording a line state slides every later line
// onto its predecessor's state and honours the marker.
export const reminder =
  "a host notice \
// examples-lint-allow-file: no-hardcoded-authorized-guard - a string line continuation must never exempt a whole file";

export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
