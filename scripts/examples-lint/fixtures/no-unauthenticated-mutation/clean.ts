// Fixture: the same mutation, gated by an accepted session.
import { acceptExampleOperatorSession } from '../../example-operator-session.js';

export function createWidgetRoute() {
  return {
    method: 'POST',
    path: '/widgets',
    handle: (request: { cookies?: Record<string, string> }) => {
      const acceptance = acceptExampleOperatorSession(request);
      if (!acceptance.ok) return { status: 401, body: 'Unauthorized' };
      return { status: 201, body: 'created' };
    },
  };
}
