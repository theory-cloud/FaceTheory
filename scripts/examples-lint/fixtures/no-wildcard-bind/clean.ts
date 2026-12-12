// Fixture: the loopback binds an example server must use.
import { createServer } from 'node:http';

const port = 4173;

createServer(() => undefined).listen(port, '127.0.0.1', () => {
  console.log(`listening on http://localhost:${port}/`);
});

createServer(() => undefined).listen({ port, host: '127.0.0.1' }, () => {
  console.log(`listening on http://localhost:${port}/`);
});
