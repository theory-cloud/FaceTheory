import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

import {
  CONTROL_PLANE_BOOTSTRAP_MODULE_PATH,
  CONTROL_PLANE_RESPONSIVE_PRIMITIVES_STYLESHEET_PATH,
  createControlPlaneApp,
  type ControlPlaneGate,
} from '@theory-cloud/facetheory/control-plane';
import {
  handleLambdaUrlEvent,
  type CookieMap,
  type FaceApp,
} from '@theory-cloud/facetheory';

import {
  acceptExampleOperatorSession,
  mintExampleOperatorSession,
} from '../example-operator-session.js';

export type ControlPlanePresetMode = 'relaxed' | 'strict';
export type ControlPlanePresetDelivery = 'client-fill' | 'streaming';

/**
 * The gate this preset demonstrates. Authentication resolves a principal from
 * the request, authorization decides whether that principal may see the staff
 * plane, and FaceTheory renders whichever answer the host returns: 401 for a
 * caller with no accepted session, 403 for an authenticated principal outside
 * the staff plane, and the sections themselves only for an operator.
 *
 * The example verifies a session cookie it did not issue (see
 * `../example-operator-session.ts`): real credential issuance belongs to the
 * host's IdP, and FaceTheory never reads auth state on its own.
 */
export function createControlPlanePresetGate(): ControlPlaneGate {
  return (ctx) => {
    const acceptance = acceptExampleOperatorSession(ctx.request);
    if (!acceptance.ok) {
      return {
        ok: false,
        status: 401,
        title: 'Unauthorized',
        message:
          'The control-plane preset needs an accepted example operator session.',
        headers: { 'www-authenticate': 'ExampleOperatorSession' },
      };
    }

    if (acceptance.session.role !== 'operator') {
      return {
        ok: false,
        status: 403,
        title: 'Forbidden',
        message:
          'The example viewer role is authenticated but not authorized for the staff plane.',
      };
    }

    return {
      ok: true,
      plane: 'staff',
      tenant: acceptance.session.tenant,
      claims: {
        subject: acceptance.session.subject,
        role: acceptance.session.role,
      },
    };
  };
}

export function createControlPlanePresetApp(
  mode: ControlPlanePresetMode,
  delivery: ControlPlanePresetDelivery,
): FaceApp {
  return createControlPlaneApp({
    csp: { mode },
    delivery: { capability: delivery },
    gate: createControlPlanePresetGate(),
    faces: [
      {
        route: '/',
        title: `FaceTheory control plane (${mode}/${delivery})`,
        sections: [
          {
            id: 'agents',
            title: 'Agents',
            read: { bounded: true, tenantScoped: true },
            loadingHtml:
              '<div class="facetheory-rcp-skeleton facetheory-rcp-skeleton--rounded facetheory-rcp-skeleton--width-full facetheory-rcp-skeleton--height-lg facetheory-rcp-skeleton--pulse" aria-hidden="true"></div>',
            load: () => ({ count: 3, newest: 'control-plane-preset-demo' }),
            render: (_ctx, data) => {
              const agents = data as { count: number; newest: string };
              return `<p><strong>${String(agents.count)}</strong> bounded agents loaded for this tenant.</p><p>Newest: ${agents.newest}</p>`;
            },
          },
          {
            id: 'operations',
            title: 'Operations',
            read: { bounded: true, tenantScoped: true },
            load: () => ['deploy', 'audit', 'rotate'],
            render: (_ctx, data) =>
              `<ul>${(data as string[])
                .map((item) => `<li>${item}</li>`)
                .join('')}</ul>`,
          },
        ],
        renderShell: (_ctx, helpers) => `<main data-facetheory-view>
        <h1>Theory Cloud control-plane preset</h1>
        <p>CSP mode: <strong>${helpers.cspMode}</strong>; delivery: <strong>${helpers.delivery}</strong>.</p>
        ${helpers.section('agents')}
        ${helpers.section('operations')}
      </main>`,
      },
    ],
  });
}

function parseArgs(argv: string[]): {
  mode: ControlPlanePresetMode;
  delivery: ControlPlanePresetDelivery;
} {
  const args = new Map(
    argv.map((arg) => {
      const [key, value = ''] = arg.replace(/^--/, '').split('=');
      return [key, value] as const;
    }),
  );

  return {
    mode: args.get('mode') === 'strict' ? 'strict' : 'relaxed',
    delivery: args.get('delivery') === 'streaming' ? 'streaming' : 'client-fill',
  };
}

async function runCli(): Promise<void> {
  const { mode, delivery } = parseArgs(process.argv.slice(2));
  const app = createControlPlanePresetApp(mode, delivery);

  const anonymous = await app.handle({
    method: 'GET',
    path: '/',
    cspNonce: 'example-nonce',
  });
  assert.equal(anonymous.status, 401);

  const operator = mintExampleOperatorSession({
    subject: 'operator_example_001',
    role: 'operator',
  });
  const cookies: CookieMap = { facetheory_example_operator_session: operator.token };

  const page = await app.handle({
    method: 'GET',
    path: '/',
    cookies,
    cspNonce: 'example-nonce',
  });
  assert.equal(page.status, 200);

  let body = '';
  if (page.body instanceof Uint8Array) {
    body = new TextDecoder().decode(page.body);
  } else {
    const decoder = new TextDecoder();
    for await (const chunk of page.body) body += decoder.decode(chunk, { stream: true });
    body += decoder.decode();
  }

  assert.ok(body.includes('Theory Cloud control-plane preset'));
  assert.ok(body.includes(CONTROL_PLANE_RESPONSIVE_PRIMITIVES_STYLESHEET_PATH));
  assert.ok(body.includes(CONTROL_PLANE_BOOTSTRAP_MODULE_PATH));
  assert.equal(
    page.headers['x-facetheory-control-plane-strict-csp-supported']?.[0],
    'true',
  );

  if (mode === 'strict') {
    assert.ok(page.headers['content-security-policy']?.[0]?.includes("script-src 'self'"));
    assert.equal(body.includes('<style'), false);
  }

  if (delivery === 'client-fill') {
    assert.equal(body.includes('bounded agents loaded'), false);
    const section = await handleLambdaUrlEvent(app, {
      rawPath: '/_facetheory/control-plane/sections/root-0/agents',
      headers: { cookie: operator.cookieHeader },
      requestContext: {
        http: {
          method: 'GET',
          path: '/_facetheory/control-plane/sections/root-0/agents',
        },
        requestId: 'example-section',
      },
    });
    assert.equal(section.statusCode, 200);
    assert.ok(section.body.includes('bounded agents loaded'));

    const anonymousSection = await handleLambdaUrlEvent(app, {
      rawPath: '/_facetheory/control-plane/sections/root-0/agents',
      requestContext: {
        http: {
          method: 'GET',
          path: '/_facetheory/control-plane/sections/root-0/agents',
        },
        requestId: 'example-anonymous-section',
      },
    });
    assert.equal(anonymousSection.statusCode, 401);
    assert.ok(!anonymousSection.body.includes('bounded agents loaded'));
  } else {
    assert.ok(body.includes('bounded agents loaded'));
  }

  const asset = await handleLambdaUrlEvent(app, {
    rawPath: CONTROL_PLANE_BOOTSTRAP_MODULE_PATH,
    requestContext: {
      http: { method: 'HEAD', path: CONTROL_PLANE_BOOTSTRAP_MODULE_PATH },
      requestId: 'example-head',
    },
  });
  assert.equal(asset.statusCode, 200);
  assert.equal(asset.headers?.['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(asset.headers?.['x-content-type-options'], 'nosniff');

  console.log(
    JSON.stringify(
      {
        cspMode: mode,
        delivery,
        strict_csp_supported: true,
        status: page.status,
        contentType: page.headers['content-type']?.[0],
        csp: page.headers['content-security-policy']?.[0] ?? null,
        bodyBytes: body.length,
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
