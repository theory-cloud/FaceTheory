// repro_FT-1 (AppTheory variant) — the AppTheory streaming catch-all must not
// reflect rawPath markup.
//
// The AppTheory-runtime streaming example shares the same catch-all echo as the
// FaceTheory-runtime one, so FT-1's markup/CSP fix has to hold on both. This
// file keeps its own process-level Lambda shim because AppTheory applies
// response metadata through `init()` on the captured stream.

import assert from 'node:assert/strict';
import test from 'node:test';

class CapturedResponseStream {
  statusCode = 0;
  headers: Record<string, string | string[]> = {};
  chunks: Uint8Array[] = [];
  ended = false;

  init(meta: {
    statusCode?: number;
    headers?: Record<string, string | string[]>;
  }): void {
    this.statusCode = Number(meta.statusCode ?? 0);
    this.headers = { ...(meta.headers ?? {}) };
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

  header(name: string): string | string[] | undefined {
    const match = Object.entries(this.headers).find(
      ([key]) => key.toLowerCase() === name,
    );
    return match?.[1];
  }
}

let captured: CapturedResponseStream | null = null;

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
    captured = stream;
    return streamingHandler(streamEvent, stream, ctx);
  },
};

const { buildLambdaFunctionURLRequest } = await import(
  '@theory-cloud/apptheory'
);
const exampleModule = (await import(
  '../../examples/apptheory-lambda-url-streaming/handler.js'
)) as { handler: (event: unknown, ctx?: unknown) => Promise<unknown> };

/** Reads the stream holder without inheriting the caller's null narrowing. */
function takeStream(): CapturedResponseStream | null {
  return captured;
}

async function invoke(path: string, requestId: string) {
  captured = null;
  const event = buildLambdaFunctionURLRequest('GET', path, {
    headers: { 'x-request-id': requestId },
  });
  await exampleModule.handler(event, {});
  const stream = takeStream();
  assert.ok(stream, 'expected the AppTheory handler to open a response stream');
  return stream;
}

test('repro_FT-1 (AppTheory): Lambda-event markup in rawPath is inert and a CSP is emitted', async () => {
  const stream = await invoke('/<svg/onload=alert(1)>ADVPROBE', 'ft1-apptheory');
  const html = stream.text();

  assert.equal(stream.statusCode, 200);
  assert.ok(!html.includes('<svg'), html);
  assert.ok(html.includes('&lt;svg/onload=alert(1)&gt;ADVPROBE'), html);
  assert.equal(
    stream.header('content-security-policy'),
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
});

test('repro_FT-1 (AppTheory): a benign path still renders and keeps the CSP header', async () => {
  const stream = await invoke('/reports/2026-q4', 'ft1-apptheory-benign');
  const html = stream.text();

  assert.equal(stream.statusCode, 200);
  assert.ok(html.includes('&quot;path&quot;: &quot;/reports/2026-q4&quot;'), html);
  assert.ok(stream.header('content-security-policy'));
});

test('repro_FT-1 (AppTheory): a control character in rawPath is refused with 400', async () => {
  const stream = await invoke('/reports/\u0000home', 'ft1-apptheory-control');

  assert.equal(stream.statusCode, 400);
  assert.ok(stream.text().includes('Bad Request'));
});
