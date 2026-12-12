// Fixture: the same seam, inert unless the environment asks for it.
export const debugRoute = {
  route: '/_debug/state',
  render: () =>
    process.env.FACETHEORY_EXAMPLE_DEBUG === '1'
      ? { html: 'ok' }
      : { status: 404, html: 'Not Found' },
};
