// Example: AWS Lambda Function URL handler using AppTheory streaming handler + FaceTheory runtime.
//
// The catch-all echo is deliberately inert: request text is escaped with the
// framework's `escapeHTML` primitive, a path carrying control characters is
// refused with 400, and every document response carries a policy that denies
// scripts, styles, frames, and forms.

import { createApp, createLambdaFunctionURLStreamingHandler } from '@theory-cloud/apptheory';

import { createFaceApp } from '@theory-cloud/facetheory';
import { utf8 } from '@theory-cloud/facetheory';
import { createAppTheoryFaceHandler } from '@theory-cloud/facetheory/apptheory';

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
        head: { title: 'FaceTheory (AppTheory)' },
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

export const appTheoryApp = createApp();
const faceHandler = createAppTheoryFaceHandler({ app: faceApp });

// Lambda Function URL always hits the same handler; AppTheory routes by path.
appTheoryApp.get('/', faceHandler);
appTheoryApp.get('/{proxy+}', faceHandler);
appTheoryApp.handle('HEAD', '/', faceHandler);
appTheoryApp.handle('HEAD', '/{proxy+}', faceHandler);

export const handler = createLambdaFunctionURLStreamingHandler(appTheoryApp);
