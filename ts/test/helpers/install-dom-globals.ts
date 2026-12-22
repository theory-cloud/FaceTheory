/**
 * Side-effect import: installs the shared jsdom document *before* any module
 * that captures `document` while it is being evaluated.
 *
 * `@vue/runtime-dom` does exactly that (`const doc = typeof document !==
 * 'undefined' ? document : null` at module scope), and every Vue adapter module
 * imports `vue`, so a test file that statically imports a Vue adapter and only
 * then creates a jsdom document gets a Vue runtime bound to no document at all.
 * ES modules are evaluated in import order, so importing this module first makes
 * the document exist before Vue is evaluated.
 *
 * Use it as the first import of a journey test; the journeys themselves still
 * call `getDomEnvironment()` (idempotent) for the value.
 */
import { getDomEnvironment } from './dom-env.js';

getDomEnvironment();
