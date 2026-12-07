# Control Plane Preset Example

## Demonstrates

This example exercises the built-in control-plane preset in relaxed and strict CSP modes, and in both client-fill and streaming section delivery. It verifies the external control-plane assets, strict CSP header shape, section endpoint, and HEAD handling for the bootstrap module.

The gate is a real one: `createControlPlanePresetGate()` verifies an example
operator session cookie (`../example-operator-session.ts`), so an anonymous
caller receives `401` with a `www-authenticate` hint, an authenticated but
unauthorized `viewer` receives `403`, and only an accepted `operator` reads the
staff sections - the section endpoint answers identically. FaceTheory still owns
no authentication: the example verifies a credential it did not issue, and the
node server prints the example-only sessions it accepts so the journey can be
reproduced with `curl`. A real deployment mints sessions from its IdP (Autheory
for Theory Cloud) and supplies its own signing material.

## Run

From `ts/`, run any preset combination:

```bash
npm run example:control-plane:client-fill:relaxed
npm run example:control-plane:client-fill:strict
npm run example:control-plane:streaming:relaxed
npm run example:control-plane:streaming:strict
```

The scripts print a JSON summary and assert the expected HTML, headers, assets, and section delivery behavior.

## Backs

- `docs/features/control-plane-boundary.md` — control-plane guardrails.
- `docs/getting-started.md` — brand-agnostic surface primitives and control-plane navigation guidance.
- Public package surface: `@theory-cloud/facetheory/control-plane`.
