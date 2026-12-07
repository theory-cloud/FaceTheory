import http from 'node:http';

import { mintExampleOperatorSession } from '../example-operator-session.js';
import { createControlPlanePresetApp, type ControlPlanePresetDelivery, type ControlPlanePresetMode } from './render.js';

function parseArgs(argv: string[]): {
  mode: ControlPlanePresetMode;
  delivery: ControlPlanePresetDelivery;
} {
  const args = new Map(
    argv.map((arg) => {
      const [key, value = ''] = arg.replace(/^--/, '').split('=');
      return [key, value] as const;
    }),
  );

  return {
    mode: args.get('mode') === 'strict' ? 'strict' : 'relaxed',
    delivery: args.get('delivery') === 'streaming' ? 'streaming' : 'client-fill',
  };
}

function toNodeHeaders(headers: Record<string, string[]>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, values] of Object.entries(headers)) {
    const first = values[0];
    if (first === undefined) continue;
    out[name] = values.length === 1 ? first : values;
  }
  return out;
}

async function main() {
  const { mode, delivery } = parseArgs(process.argv.slice(2));
  const app = createControlPlanePresetApp(mode, delivery);

  const server = http.createServer(async (req, res) => {
    if (!req.url) {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const response = await app.handle({
      method: req.method ?? 'GET',
      path: req.url,
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([name, value]) => [
          name,
          Array.isArray(value) ? value.map(String) : value ? [String(value)] : [],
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
    console.log(`listening on http://localhost:${port}/ (${mode}/${delivery})`);
    // The preset serves 401 to an anonymous caller. These example-only sessions
    // are the positive controls a caller presents to reach the staff plane:
    // `operator` is authorized, `viewer` is authenticated but not authorized.
    // A real deployment never prints credentials; it verifies the ones its IdP
    // issued, and this example key is a public in-tree constant by design.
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
