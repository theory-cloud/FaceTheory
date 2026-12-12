import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import {
  defineFaceTheoryCacheLeaseModel,
  defineFaceTheoryCacheMetadataModel,
} from '@theory-cloud/tabletheory-ts/facetheory';

import { FaceTheoryAppTheorySsgIsrSiteStack } from '../../src/stack.js';
import {
  ensureFaceTheoryDist,
  snapshotTextForComparison,
} from '../support/bundle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface CacheBehaviorTemplate {
  readonly PathPattern?: string;
  readonly TargetOriginId?: string;
}

interface OriginTemplate {
  readonly Id?: string;
  readonly CustomOriginConfig?: unknown;
  readonly S3OriginConfig?: unknown;
  readonly OriginPath?: string;
  readonly DomainName?: { readonly 'Fn::GetAtt'?: readonly string[] };
}

interface OriginGroupTemplate {
  readonly Id?: string;
  readonly FailoverCriteria?: { readonly StatusCodes?: { readonly Items?: number[] } };
  readonly Members?: { readonly Items?: Array<{ readonly OriginId?: string }> };
}

interface DistributionTemplate {
  readonly DefaultCacheBehavior?: CacheBehaviorTemplate;
  readonly CacheBehaviors?: CacheBehaviorTemplate[];
  readonly Origins?: OriginTemplate[];
  readonly OriginGroups?: { readonly Items?: OriginGroupTemplate[] };
}

async function readOrNull(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

function findDistribution(template: Record<string, unknown>): DistributionTemplate {
  const resources = template.Resources as
    | Record<string, { Type?: string; Properties?: { DistributionConfig?: DistributionTemplate } }>
    | undefined;
  assert.ok(resources, 'template should include resources');

  for (const resource of Object.values(resources)) {
    if (resource.Type === 'AWS::CloudFront::Distribution' && resource.Properties?.DistributionConfig) {
      return resource.Properties.DistributionConfig;
    }
  }

  assert.fail('template should include a CloudFront distribution');
}

function findBehavior(distribution: DistributionTemplate, pathPattern: string): CacheBehaviorTemplate {
  const behavior = distribution.CacheBehaviors?.find((candidate) => candidate.PathPattern === pathPattern);
  assert.ok(behavior, `missing CloudFront behavior for ${pathPattern}`);
  return behavior;
}

function findOrigin(distribution: DistributionTemplate, behavior: CacheBehaviorTemplate): OriginTemplate {
  const origin = findOriginById(distribution, behavior.TargetOriginId);
  assert.ok(origin, `missing CloudFront origin for ${behavior.PathPattern}`);
  return origin;
}

function findOriginById(
  distribution: DistributionTemplate,
  originId: string | undefined,
): OriginTemplate | undefined {
  return distribution.Origins?.find((candidate) => candidate.Id === originId);
}

function findFunctionCode(template: Record<string, unknown>, expectedSnippet: string): string {
  const resources = template.Resources as
    | Record<string, { Type?: string; Properties?: { FunctionCode?: unknown } }>
    | undefined;
  assert.ok(resources, 'template should include resources');

  const code = Object.values(resources)
    .filter((resource) => resource.Type === 'AWS::CloudFront::Function')
    .map((resource) => String(resource.Properties?.FunctionCode ?? ''))
    .find((candidate) => candidate.includes(expectedSnippet));

  assert.ok(code, `missing CloudFront Function code containing: ${expectedSnippet}`);
  return code;
}

function assertOldInlineFunctionsDeleted(template: Record<string, unknown>): void {
  const resources = template.Resources as Record<string, { Type?: string }> | undefined;
  assert.ok(resources, 'template should include resources');
  const logicalIds = Object.keys(resources);

  assert.ok(
    !logicalIds.some((id) => id.includes('SsgRewrite')),
    'legacy hand-rolled SsgRewrite CloudFront Function must be deleted',
  );
  assert.ok(
    !logicalIds.some((id) => id.includes('RequestIdResponseHeader')),
    'legacy hand-rolled RequestIdResponseHeader CloudFront Function must be deleted',
  );
}

function findBucketLogicalId(template: Record<string, unknown>, logicalIdPrefix: string): string {
  const resources = template.Resources as Record<string, { Type?: string }> | undefined;
  assert.ok(resources, 'template should include resources');

  const entry = Object.entries(resources).find(
    ([logicalId, resource]) =>
      logicalId.startsWith(logicalIdPrefix) && resource.Type === 'AWS::S3::Bucket',
  );
  assert.ok(entry, `missing S3 bucket with logical id prefix ${logicalIdPrefix}`);
  return entry[0];
}

function findBucketDeployment(
  template: Record<string, unknown>,
  logicalIdPrefix: string,
): Record<string, unknown> {
  const resources = template.Resources as
    | Record<string, { Type?: string; Properties?: Record<string, unknown> }>
    | undefined;
  assert.ok(resources, 'template should include resources');

  const entry = Object.entries(resources).find(
    ([logicalId, resource]) =>
      logicalId.startsWith(logicalIdPrefix) &&
      resource.Type === 'Custom::CDKBucketDeployment',
  );
  assert.ok(entry, `missing BucketDeployment resource with logical id prefix ${logicalIdPrefix}`);
  return entry[1].Properties ?? {};
}

interface DynamoTableTemplate {
  readonly AttributeDefinitions?: readonly {
    readonly AttributeName?: string;
    readonly AttributeType?: string;
  }[];
  readonly KeySchema?: readonly {
    readonly AttributeName?: string;
    readonly KeyType?: string;
  }[];
  readonly TimeToLiveSpecification?: {
    readonly AttributeName?: string;
    readonly Enabled?: boolean;
  };
}

function findDynamoTable(
  template: Record<string, unknown>,
  logicalIdPrefix: string,
): DynamoTableTemplate {
  const resources = template.Resources as
    | Record<string, { Type?: string; Properties?: DynamoTableTemplate }>
    | undefined;
  assert.ok(resources, 'template should include resources');

  const entry = Object.entries(resources).find(
    ([logicalId, resource]) =>
      logicalId.startsWith(logicalIdPrefix) &&
      resource.Type === 'AWS::DynamoDB::Table',
  );
  assert.ok(entry, `missing DynamoDB table with logical id prefix ${logicalIdPrefix}`);
  return entry[1].Properties ?? {};
}

test('H3: SSG+ISR stack synth is snapshotted', async () => {
  // NodejsFunction bundles the SSR handler, which imports FaceTheory from ts/dist.
  // `ensureFaceTheoryDist` is the suite-wide precondition (see test/support/bundle.ts);
  // it is idempotent, so naming it here keeps this test runnable on its own.
  ensureFaceTheoryDist();

  const app = new App();
  const stack = new FaceTheoryAppTheorySsgIsrSiteStack(app, 'FaceTheoryAppTheorySsgIsrSite');

  const template = Template.fromStack(stack).toJSON();
  assertOldInlineFunctionsDeleted(template);

  // The ISR metadata table must match TableTheory's FaceTheory model exactly:
  // the local provisioner and the stack cannot drift into different key or TTL
  // shapes, and the metadata and lease models must share one table shape.
  const cacheTable = findDynamoTable(template, 'CacheTable');
  const metadataModel = defineFaceTheoryCacheMetadataModel('ft3-model-probe');
  const leaseModel = defineFaceTheoryCacheLeaseModel('ft3-model-probe');
  assert.ok(metadataModel.roles.ttl, 'the metadata model must define a TTL attribute');
  assert.ok(leaseModel.roles.ttl, 'the lease model must define a TTL attribute');
  assert.deepEqual(
    { pk: leaseModel.roles.pk, sk: leaseModel.roles.sk, ttl: leaseModel.roles.ttl },
    { pk: metadataModel.roles.pk, sk: metadataModel.roles.sk, ttl: metadataModel.roles.ttl },
    'the metadata and lease models must share one key and TTL shape',
  );
  assert.deepEqual(
    cacheTable.AttributeDefinitions,
    [
      {
        AttributeName: metadataModel.schema.keys.partition.attribute,
        AttributeType: metadataModel.schema.keys.partition.type,
      },
      {
        AttributeName: metadataModel.schema.keys.sort?.attribute,
        AttributeType: metadataModel.schema.keys.sort?.type,
      },
    ],
    'the ISR table attribute definitions must come from TableTheory\u2019s FaceTheory model',
  );
  assert.deepEqual(
    cacheTable.KeySchema,
    [
      { AttributeName: metadataModel.roles.pk, KeyType: 'HASH' },
      { AttributeName: metadataModel.roles.sk, KeyType: 'RANGE' },
    ],
    'the ISR table key schema must come from TableTheory\u2019s FaceTheory model',
  );
  assert.deepEqual(
    cacheTable.TimeToLiveSpecification,
    { AttributeName: metadataModel.roles.ttl, Enabled: true },
    'the ISR table TTL attribute must come from TableTheory\u2019s FaceTheory model',
  );

  // The pre-rendered SSG HTML must land where the primary CloudFront HTML origin
  // points (the ISR html store bucket + prefix), otherwise S3-first SSG misses
  // fall through to the Lambda failover. The shared prefix must not be pruned.
  const isrBucketLogicalId = findBucketLogicalId(template, 'IsrBucket');
  const assetsBucketLogicalId = findBucketLogicalId(template, 'AssetsBucket');
  const ssgDeployment = findBucketDeployment(template, 'AssetsDeploymentSsgCustomResource');
  assert.deepEqual(
    ssgDeployment.DestinationBucketName,
    { Ref: isrBucketLogicalId },
    'SSG HTML must deploy into the ISR html store bucket that backs the primary S3 origin',
  );
  assert.equal(
    ssgDeployment.DestinationBucketKeyPrefix,
    'isr',
    'SSG HTML must deploy under the ISR html store prefix so the origin path resolves it',
  );
  assert.equal(
    ssgDeployment.Prune,
    false,
    'the SSG deployment must not prune the shared ISR prefix, preserving runtime ISR objects',
  );

  // Hydration sidecars are served from the `/_facetheory/data/*` origin, which is
  // the assets bucket, not the ISR html store. They must deploy there; folding them
  // into the SSG HTML deployment strands them at the wrong origin on a fresh deploy.
  const ssgSidecarDeployment = findBucketDeployment(
    template,
    'AssetsDeploymentSsgSidecarsCustomResource',
  );
  assert.deepEqual(
    ssgSidecarDeployment.DestinationBucketName,
    { Ref: assetsBucketLogicalId },
    'SSG hydration sidecars must deploy into the assets bucket that backs the _facetheory/data origin',
  );
  assert.equal(
    ssgSidecarDeployment.DestinationBucketKeyPrefix,
    '_facetheory/data',
    'SSG sidecars must deploy under the exact _facetheory/data prefix the edge routes to the assets origin',
  );
  assert.equal(
    ssgSidecarDeployment.Prune,
    true,
    'the sidecar deployment owns the _facetheory/data prefix, so it retires sidecars of pages it no longer ships',
  );

  // The manifest deployment writes the Vite manifest at the assets bucket root.
  // CDK's prune runs `s3 sync --delete` over the destination prefix, so pruning
  // at the root would delete the `assets/*` and `_facetheory/data/*` objects the
  // other deployments placed. Only a deployment scoped to a prefix it owns alone
  // may prune, which is why the root deployment and the shared `isr/` prefix
  // deployment never do.
  const immutableAssetsDeployment = findBucketDeployment(
    template,
    'AssetsDeploymentImmutableCustomResource',
  );
  const manifestDeployment = findBucketDeployment(
    template,
    'AssetsDeploymentManifestCustomResource',
  );
  assert.equal(
    immutableAssetsDeployment.Prune,
    true,
    'the prefix-scoped assets deployment may prune stale assets',
  );
  assert.equal(
    manifestDeployment.DestinationBucketKeyPrefix,
    '',
    'the manifest deployment writes at the assets bucket root',
  );
  assert.equal(
    manifestDeployment.Prune,
    false,
    'a root-prefix deployment must not prune the shared assets bucket',
  );

  // The sidecar deployment must be fed by the real hydration source files, not a
  // detached fixture: the actual keys the edge requests must exist on disk at the
  // source path the stack stages from.
  const sidecarSourceDir = path.resolve(__dirname, '../../deploy/ssg/_facetheory/data');
  const sidecarFiles = (await readdir(sidecarSourceDir)).sort();
  assert.deepEqual(
    sidecarFiles,
    ['index.json', 'ssg-demo.json'],
    'the reference SSG hydration source must contain the actual sidecar files the edge requests',
  );
  for (const name of sidecarFiles) {
    JSON.parse(await readFile(path.join(sidecarSourceDir, name), 'utf8'));
  }

  const distribution = findDistribution(template);
  const defaultBehavior = distribution.DefaultCacheBehavior;
  assert.ok(defaultBehavior, 'SSG_ISR mode should synthesize a default CloudFront behavior');
  const originGroup = distribution.OriginGroups?.Items?.find(
    (candidate) => candidate.Id === defaultBehavior.TargetOriginId,
  );
  assert.ok(originGroup, 'SSG_ISR default behavior must target an origin group');
  assert.deepEqual(
    originGroup.FailoverCriteria?.StatusCodes?.Items,
    [403, 404],
    'SSG_ISR origin group must fail over to Lambda on S3 403/404 misses',
  );

  const originGroupOrigins =
    originGroup.Members?.Items?.map((member) => findOriginById(distribution, member.OriginId)) ?? [];
  assert.ok(
    originGroupOrigins.some((origin) => origin?.S3OriginConfig),
    'SSG_ISR origin group must keep S3 as the static HTML origin',
  );
  assert.ok(
    originGroupOrigins.some((origin) => origin?.CustomOriginConfig),
    'SSG_ISR origin group must keep Lambda Function URL as the failover origin',
  );

  const primaryS3Origin = originGroupOrigins.find((origin) => origin?.S3OriginConfig);
  assert.ok(primaryS3Origin, 'SSG_ISR origin group must keep an S3 member');
  assert.equal(
    primaryS3Origin.OriginPath,
    '/isr',
    'primary S3 HTML origin must keep the ISR html store origin path that SSG HTML deploys behind',
  );
  assert.equal(
    primaryS3Origin.DomainName?.['Fn::GetAtt']?.[0],
    isrBucketLogicalId,
    'the primary SSG HTML origin must resolve to the ISR html store bucket the HTML deploys into',
  );

  const viteManifestOrigin = findOrigin(distribution, findBehavior(distribution, '.vite/*'));
  const ssgSidecarOrigin = findOrigin(distribution, findBehavior(distribution, '_facetheory/data/*'));
  const ssgSidecarDataOrigin = findOrigin(distribution, findBehavior(distribution, '_facetheory/data'));
  const ssrSidecarOrigin = findOrigin(distribution, findBehavior(distribution, '_facetheory/ssr-data/*'));

  assert.ok(viteManifestOrigin.S3OriginConfig, 'Vite manifest paths must stay on the S3/static origin');
  assert.ok(ssgSidecarOrigin.S3OriginConfig, 'SSG sidecars must stay on the S3/static origin');
  assert.equal(
    ssgSidecarOrigin.DomainName?.['Fn::GetAtt']?.[0],
    assetsBucketLogicalId,
    'the _facetheory/data/* origin must resolve to the same assets bucket the sidecars deploy into',
  );
  assert.equal(
    ssgSidecarDataOrigin.DomainName?.['Fn::GetAtt']?.[0],
    assetsBucketLogicalId,
    'the exact _facetheory/data origin must resolve to the same assets bucket the sidecars deploy into',
  );
  assert.ok(
    ssrSidecarOrigin.CustomOriginConfig,
    'SSR hydration sidecars must route directly to the Lambda Function URL origin',
  );

  const viewerRequestCode = findFunctionCode(template, "headers['x-facetheory-original-uri']");
  assert.ok(
    viewerRequestCode.includes("headers['x-apptheory-original-uri']"),
    'AppTheorySsrSite should preserve AppTheory original URI for SSR failover routing',
  );
  assert.ok(
    viewerRequestCode.includes("headers['x-request-id']"),
    'AppTheorySsrSite should set/propagate request IDs at the edge',
  );
  assert.ok(
    viewerRequestCode.includes("request.uri = uri.endsWith('/') ? uri + 'index.html' : uri + '/index.html';"),
    'AppTheorySsrSite SSG_ISR mode should rewrite extensionless routes to S3 index.html keys',
  );
  assert.ok(
    viewerRequestCode.includes("'/_facetheory/data'") && viewerRequestCode.includes("'/_facetheory/ssr-data'"),
    'AppTheorySsrSite should keep SSG sidecars on S3 and SSR sidecars on Lambda passthrough paths',
  );
  const viewerResponseCode = findFunctionCode(template, "response.headers['x-request-id']");
  assert.ok(
    viewerResponseCode.includes("response.headers['x-request-id']"),
    'AppTheorySsrSite should echo request IDs on viewer responses',
  );

  // The one value a committed snapshot does not pin: the content hash of the
  // bundle this checkout just built. Everything else in the template is exact.
  const { text: actual, masked } = snapshotTextForComparison(template);
  assert.equal(
    masked.length,
    1,
    `exactly one locally built bundle key is masked, got ${JSON.stringify(masked)}`,
  );

  const snapshotDir = path.resolve('test/__snapshots__');
  const snapshotFile = path.resolve(snapshotDir, 'ssg-isr-site-stack.template.json');

  if (process.env.UPDATE_SNAPSHOTS === '1') {
    await mkdir(snapshotDir, { recursive: true });
    await writeFile(snapshotFile, actual);
    return;
  }

  const expected = await readOrNull(snapshotFile);
  assert.ok(expected !== null, `missing snapshot: ${snapshotFile} (run: npm run test:update)`);
  assert.equal(actual, expected);
});
