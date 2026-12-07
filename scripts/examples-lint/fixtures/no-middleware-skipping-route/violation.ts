// Fixture: a server that builds the app and then answers every request itself.
import http from 'node:http';

import { createFaceApp } from '@theory-cloud/facetheory';

export const app = createFaceApp({ faces: [] });

export function serve() {
  return http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
}
