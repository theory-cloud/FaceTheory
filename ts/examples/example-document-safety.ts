// Shared document-safety helpers for the Lambda URL streaming examples.
//
// The catch-all Face echoes the inbound request path so the example can show
// what a Function URL event carries. An echo is exactly where reflected markup
// would otherwise become live document content, so this example-only module is
// the single place both streaming examples (FaceTheory runtime and AppTheory
// runtime) render caller-supplied text.
//
// This module lives under `ts/examples/` on purpose: it is example-only, it is
// not exported from the package, and nothing in `ts/src/` depends on it.

import { escapeHTML } from '@theory-cloud/facetheory';

/**
 * The policy these examples serve. The documents are inert text with no
 * scripts, styles, images, frames, or forms, so every directive that could load
 * or execute something is denied outright.
 */
export const EXAMPLE_DOCUMENT_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * ASCII control characters and DEL cannot appear in a path a browser sends and
 * are never meaningful in a Lambda event path, so they are refused rather than
 * echoed.
 */
const CONTROL_CHARACTER_RE = /[\u0000-\u001f\u007f]/;

export function requestPathHasControlCharacters(path: string): boolean {
  return CONTROL_CHARACTER_RE.test(path);
}

export interface ExamplePathEchoInput {
  path: string;
  proxy: string | null;
}

/**
 * Renders the echoed request facts as inert text. `escapeHTML` is the framework
 * primitive, so the echo can never close `<pre>` or introduce an element.
 */
export function renderInertPathEcho(input: ExamplePathEchoInput): string {
  const rendered = JSON.stringify(
    { path: input.path, proxy: input.proxy },
    null,
    2,
  );
  return `<pre>${escapeHTML(rendered)}</pre>`;
}
