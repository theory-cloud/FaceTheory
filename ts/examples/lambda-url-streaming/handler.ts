// Example: AWS Lambda Function URL handler using the FaceTheory Lambda adapter.
//
// The catch-all echo is deliberately inert: request text is escaped with the
// framework's `escapeHTML` primitive, a path carrying control characters is
// refused with 400, and every document response carries a policy that denies
// scripts, styles, frames, and forms. See `docs/examples/local-harness.md` and
// the example README for the journey this row proves.

import { createFaceApp } from '@theory-cloud/facetheory';
import { utf8 } from '@theory-cloud/facetheory';
import { createLambdaUrlStreamingHandler } from '@theory-cloud/facetheory';

import {
  EXAMPLE_DOCUMENT_CSP,
  renderInertPathEcho,
  requestPathHasControlCharacters,
} from '../example-document-safety.js';

// The body arrives in two parts with a controlled pause between them. A
// streaming transport lets the client read the first part while the handler is
// still running; a buffered transport can only deliver the complete document.
// https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html
async function* streamedBody() {
  yield utf8('<h1>hello (streaming)</h1>');
  await new Promise((resolve) => setTimeout(resolve, 200));
  yield utf8('<!-- streamed:tail -->');
}

export const faceApp = createFaceApp({
  faces: [
    {
      route: '/',
      mode: 'ssr',
      render: () => ({
        head: { title: 'FaceTheory' },
        headers: { 'content-security-policy': EXAMPLE_DOCUMENT_CSP },
        html: streamedBody(),
      }),
    },
    {
      route: '/{proxy+}',
      mode: 'ssr',
      render: (ctx) => {
        if (requestPathHasControlCharacters(ctx.request.path)) {
          return {
            status: 400,
            head: { title: 'Bad Request' },
            headers: { 'content-security-policy': EXAMPLE_DOCUMENT_CSP },
            html: '<main><h1>Bad Request</h1><p>The request path carries characters a browser cannot send.</p></main>',
          };
        }

        return {
          status: 200,
          head: { title: 'Catch-all' },
          headers: { 'content-security-policy': EXAMPLE_DOCUMENT_CSP },
          html: renderInertPathEcho({
            path: ctx.request.path,
            proxy: ctx.proxy,
          }),
        };
      },
    },
  ],
});

export const handler = createLambdaUrlStreamingHandler({ app: faceApp });
