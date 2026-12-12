// Fixture: the wildcard-bind shapes an example must not ship.
import { createServer } from 'node:http';

const port = 4173;

createServer(() => undefined).listen(port);

createServer(() => undefined).listen(port, '0.0.0.0');

createServer(() => undefined).listen({ port });

createServer(() => undefined).listen(port, process.env.HOST);
