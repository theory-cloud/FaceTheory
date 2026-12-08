// repro_occ_cba85e4d334e — the queued strict-CSP row, re-proved against this
// tree.
//
// The row: "Strict-CSP document validation misses active attributes after quoted
// greater-than signs". The validator stopped at the first `>` in the raw
// document, so a `>` inside a quoted attribute value ended the "tag" early and
// every later attribute of that tag went unscreened. The quote-aware walk landed
// 2026-10-18 in `1479419` (an indexOf replaced by a browser-state walk) and
// `d525715` (unquoted values, stray quotes in them, and the unterminated-quote
// fallback), both ancestors of the packet's recorded base `8f85e77`.
//
// The crafted corpus this test belongs to is `test/unit/html.test.ts`; the rows
// below are the shape the scanner named, driven through the public validator so
// the refusal is what an adapter sees.

import assert from 'node:assert/strict';
import test from 'node:test';

import { validateStrictCspDocument } from '../../src/security.js';

function document(body: string): string {
  return `<!doctype html><html><head></head><body>${body}</body></html>`;
}

function refuses(body: string, policy: { inlineScripts?: boolean; inlineStyles?: boolean }): void {
  assert.throws(
    () => validateStrictCspDocument(document(body), { policy }),
    `expected the strict-CSP validator to refuse: ${body}`,
  );
}

function accepts(body: string, policy: { inlineScripts?: boolean; inlineStyles?: boolean }): void {
  assert.doesNotThrow(
    () => validateStrictCspDocument(document(body), { policy }),
    `expected the strict-CSP validator to accept: ${body}`,
  );
}

test('repro_occ_cba85e4d334e: a quoted greater-than sign cannot hide a later active attribute', () => {
  // The row's exact shape: the scan must treat the quoted `>` as data, not as the
  // end of the start tag.
  refuses('<div title="a > b" onclick="alert(1)"></div>', { inlineScripts: false });
  refuses('<div title="a > b" style="color:red"></div>', { inlineStyles: false });
  refuses(`<div title='a > b' onclick="alert(1)"></div>`, { inlineScripts: false });

  // Not attribute-order dependent, and not case dependent.
  refuses('<div onclick="alert(1)" title="a > b"></div>', { inlineScripts: false });
  refuses('<DIV TITLE="A > B" ONCLICK="alert(1)"></DIV>', { inlineScripts: false });

  // A stray quote inside an unquoted value must not desynchronise the walk.
  refuses('<div a=1" onclick="alert(1)"></div>', { inlineScripts: false });

  // An unbalanced quote must not stop the scan before later markup.
  refuses('<div a=1" onclick=alert(1)><script>alert(1)</script></div>', {
    inlineScripts: false,
  });

  // A slash-separated attribute must not be read as part of the tag name.
  refuses('<button/onclick=alert(1)>Go</button>', { inlineScripts: false });
});

test('repro_occ_cba85e4d334e: benign quoted content is still accepted', () => {
  // The control: the same quote-aware walk must not start refusing ordinary
  // documents, or the fix would be indistinguishable from a blanket refusal.
  accepts('<div title="a > b">ok</div>', { inlineScripts: false, inlineStyles: false });
  accepts(`<div title='x > y' class="card">ok</div>`, {
    inlineScripts: false,
    inlineStyles: false,
  });
  accepts('<div data-note=it\'s>ok</div>', { inlineScripts: false });
  accepts('<p>1 > 0 and 0 < 1</p>', { inlineScripts: false, inlineStyles: false });
});
