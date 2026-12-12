// repro_FT-1 — the lambda-url-streaming catch-all must not reflect rawPath markup.
//
// The example renders the request path inside `<pre>`. JSON.stringify does not
// escape `<`/`>`, so a Lambda-event caller that supplies markup in `rawPath`
// previously received that markup as live HTML with no CSP header at all.
// These tests are the failing-first record for FT-1 and stay as the regression
// gate: markup is inert, control characters are refused, and a benign path is
// unchanged.

import assert from 'node:assert/strict';
import test from 'node:test';

class CapturedResponseStream {
  statusCode = 0;
  headers: Record<string, string | string[]> = {};
  chunks: Uint8Array[] = [];
  ended = false;

  setHeader(name: string, value: string | string[]): void {
    this.headers[name.toLowerCase()] = value;
  }

  write(chunk: Uint8Array): true {
    this.chunks.push(Uint8Array.from(chunk));
    return true;
  }

  end(chunk?: Uint8Array): void {
    if (chunk !== undefined) this.write(chunk);
    this.ended = true;
  }

  body(): Uint8Array {
    const total = this.chunks.reduce((size, chunk) => size + chunk.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  text(): string {
    return new TextDecoder().decode(this.body());
  }

  header(name: string): string | undefined {
    const value = this.headers[name.toLowerCase()];
    return Array.isArray(value) ? value.join(', ') : value;
  }
}

const MARKUP_PATH = '/<svg/onload=alert(1)>ADVPROBE';
const CONTROL_CHARACTER_PATH = '/reports/\u0000home';

let currentStream: CapturedResponseStream | null = null;

const globalWithLambda = globalThis as typeof globalThis & {
  awslambda?: {
    streamifyResponse: (
      handler: (
        event: unknown,
        stream: CapturedResponseStream,
        ctx?: unknown,
      ) => unknown,
    ) => (event: unknown, ctx?: unknown) => Promise<unknown>;
  };
};

globalWithLambda.awslambda = {
  streamifyResponse: (streamingHandler) => async (streamEvent, ctx) => {
    const stream = new CapturedResponseStream();
    currentStream = stream;
    return streamingHandler(streamEvent, stream, ctx);
  },
};

// The example builds its streaming handler at module load, so the shim above
// must be installed before this import.
const exampleModule = (await import(
  '../../examples/lambda-url-streaming/handler.js'
)) as { handler: (streamEvent: unknown, ctx?: unknown) => Promise<unknown> };

async function invokeStreamingHandler(event: {
  rawPath: string;
  requestContext: { requestId: string };
}): Promise<CapturedResponseStream> {
  currentStream = null;
  await exampleModule.handler(event, {});
  const stream = currentStream;
  assert.ok(stream, 'expected the streaming handler to open a response stream');
  return stream;
}

test('repro_FT-1: Lambda-event markup in rawPath is inert and a CSP is emitted', async () => {
  const stream = await invokeStreamingHandler({
    rawPath: MARKUP_PATH,
    requestContext: { requestId: 'ft1-markup' },
  });
  const html = stream.text();
  const csp = stream.header('content-security-policy');

  assert.equal(stream.statusCode, 200);
  assert.equal(stream.ended, true);
  assert.ok(
    !html.includes('<svg'),
    `reflected markup must not reach the document verbatim: ${html}`,
  );
  assert.equal(
    /<[a-z][^>]*\sonload=/i.test(html),
    false,
    `no live element may carry the reflected handler: ${html}`,
  );
  assert.ok(
    html.includes('&lt;svg/onload=alert(1)&gt;ADVPROBE'),
    `markup must render as escaped text: ${html}`,
  );
  assert.ok(csp, 'the catch-all must emit a content-security-policy header');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test('repro_FT-1: a benign path still renders and keeps the CSP header', async () => {
  const stream = await invokeStreamingHandler({
    rawPath: '/reports/2026-q4',
    requestContext: { requestId: 'ft1-benign' },
  });
  const html = stream.text();
  const csp = stream.header('content-security-policy');

  assert.equal(stream.statusCode, 200);
  assert.ok(html.includes('&quot;path&quot;: &quot;/reports/2026-q4&quot;'));
  assert.ok(html.includes('<pre>'));
  assert.ok(csp, 'the benign control must carry the same CSP header');
  assert.match(csp, /default-src 'none'/);
});

test('repro_FT-1: a control character in rawPath is refused with 400', async () => {
  const stream = await invokeStreamingHandler({
    rawPath: CONTROL_CHARACTER_PATH,
    requestContext: { requestId: 'ft1-control-character' },
  });

  assert.equal(stream.statusCode, 400);
  assert.ok(stream.text().includes('Bad Request'));
});
