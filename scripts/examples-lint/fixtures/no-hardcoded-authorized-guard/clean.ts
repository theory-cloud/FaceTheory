// Fixture: the same gate, decided by an accepted credential.
import { acceptExampleOperatorSession } from '../../example-operator-session.js';

export const gate = (request: { cookies?: Record<string, string> }) => {
  const acceptance = acceptExampleOperatorSession(request);
  if (!acceptance.ok) return { ok: false, status: 401 };
  return { ok: true, plane: 'staff' };
};
