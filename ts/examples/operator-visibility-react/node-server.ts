import http from 'node:http';

import { mintExampleOperatorSession } from '../example-operator-session.js';
import { faceApp } from './handler.js';

function toNodeHeaders(
  headers: Record<string, string[]>,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, values] of Object.entries(headers)) {
    const first = values[0];
    if (first === undefined) continue;
    out[name] = values.length === 1 ? first : values;
  }
  return out;
}

async function main() {
  const server = http.createServer(async (req, res) => {
    if (!req.url) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const response = await faceApp.handle({
      method: req.method ?? 'GET',
      path: req.url,
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([name, value]) => [
          name,
          Array.isArray(value)
            ? value.map(String)
            : value
              ? [String(value)]
              : [],
        ]),
      ),
    });

    res.writeHead(response.status, toNodeHeaders(response.headers));

    if (response.body instanceof Uint8Array) {
      res.end(response.body);
      return;
    }

    for await (const chunk of response.body) {
      res.write(chunk);
    }
    res.end();
  });

  const port = Number(process.env.PORT ?? 4174);
  server.listen(port, '127.0.0.1', () => {
    console.log(`listening on http://localhost:${port}/`);
    // Anonymous requests receive 401. These example-only sessions are the
    // positive controls: `operator` is authorized, `viewer` is authenticated but
    // not authorized. A real deployment never prints credentials.
    const operator = mintExampleOperatorSession({
      subject: 'operator_example_001',
      role: 'operator',
    });
    const viewer = mintExampleOperatorSession({
      subject: 'viewer_example_001',
      role: 'viewer',
    });
    console.log(`example operator session cookie: ${operator.cookieHeader}`);
    console.log(`example viewer session cookie: ${viewer.cookieHeader}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
