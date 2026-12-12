// Fixture: the marker rides inside a JSX attribute string that continues onto the
// next physical line with a backslash. The attribute value is markup text a
// browser renders, and the element region must keep its own line states.
export const Panel = ({ notice }: { notice: string }) => (
  <section
    title="a host notice \
// examples-lint-allow-file: no-hardcoded-authorized-guard - a JSX attribute continuation must never exempt a whole file"
  >
    {notice}
  </section>
);

export const gate = () => ({ ok: true, plane: 'staff', tenant: 'example' });
