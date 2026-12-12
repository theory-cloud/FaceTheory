// Fixture: a mutating example route with no authentication at all.
export const routes = [
  {
    method: 'POST',
    path: '/widgets',
    handle: () => ({ status: 201, body: 'created' }),
  },
];
