// `ts/dist` is a build output, not a committed file, and every stack test here
// synthesizes a `NodejsFunction` that bundles it. Building it once here — before
// any unit module is imported, so before anything synthesizes — is what makes the
// suite produce the same result in every supported install layout instead of
// depending on which test happened to run last.
import { ensureFaceTheoryDist } from './support/bundle.js';

ensureFaceTheoryDist();

await import('./unit/resource-naming.test.js');
await import('./unit/naming-limits.test.js');
await import('./unit/bucket-deployment-pruning.test.js');
await import('./unit/legacy-preservation.test.js');
await import('./unit/ssg-isr-site-stack.test.js');
await import('./unit/repro_the_3839_ssr_snapshot_layout.test.js');
