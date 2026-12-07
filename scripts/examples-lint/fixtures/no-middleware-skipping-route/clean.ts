// Fixture: every request goes through the pipeline, health included.
import http from 'node:http';

import { createFaceApp } from '@theory-cloud/facetheory';

export const app = createFaceApp({ faces: [] });

export function serve() {
  return http.createServer(async (req, res) => {
    const response = await app.handle({
      method: req.method ?? 'GET',
      path: req.url ?? '/',
    });
    res.writeHead(response.status, { 'content-type': 'text/plain' });
    res.end('ok');
  });
}
