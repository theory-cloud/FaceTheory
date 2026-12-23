import assert from 'node:assert/strict';
import test from 'node:test';

import type { Component as SvelteComponent, Snippet } from 'svelte';

import type {
  BrandHeaderProps as SvelteBrandHeaderProps,
  PageFrameProps as SveltePageFrameProps,
  ShellProps as SvelteShellProps,
} from '@theory-cloud/facetheory/svelte/stitch-shell';
import type {
  AuthCardProps as SvelteAuthCardProps,
  AuthFlowSectionProps as SvelteAuthFlowSectionProps,
  AuthPageLayoutProps as SvelteAuthPageLayoutProps,
  AuthStateCardProps as SvelteAuthStateCardProps,
  ConsentItemProps as SvelteConsentItemProps,
  PasskeyCTAProps as SvelteHostedAuthPasskeyCTAProps,
} from '@theory-cloud/facetheory/svelte/stitch-hosted-auth';
import type {
  DataTableProps as SvelteDataTableProps,
  PackageSourceInputPanelProps as SveltePackageSourceInputPanelProps,
  WizardReconciliationPlanPanelProps as SvelteWizardReconciliationPlanPanelProps,
} from '@theory-cloud/facetheory/svelte/stitch-admin';
import type {
  AsyncStateBoundaryProps as SvelteAsyncStateBoundaryProps,
  ButtonProps as SvelteResponsiveButtonProps,
  LinkProps as SvelteResponsiveLinkProps,
  LoadingStateProps as SvelteLoadingStateProps,
  SkeletonProps as SvelteSkeletonProps,
  SpinnerProps as SvelteSpinnerProps,
} from '@theory-cloud/facetheory/svelte/responsive-primitives';

import type {
  BrandHeaderProps as VueBrandHeaderProps,
  CalloutProps as VueCalloutProps,
  NavItem as VueNavItem,
} from '@theory-cloud/facetheory/vue/stitch-shell';
import type {
  AuthCardProps as VueAuthCardProps,
  AuthPageLayoutProps as VueAuthPageLayoutProps,
  ConsentItemProps as VueConsentItemProps,
} from '@theory-cloud/facetheory/vue/stitch-hosted-auth';
import type {
  DataTableColumn as VueDataTableColumn,
  PackageSourceInputPanelProps as VuePackageSourceInputPanelProps,
  WizardReconciliationPlanPanelProps as VueWizardReconciliationPlanPanelProps,
} from '@theory-cloud/facetheory/vue/stitch-admin';

import type {
  CopyOutcome as AdminCopyOutcome,
  CopyableCodeIds as AdminCopyableCodeIds,
  DisclosureEstimateSet as AdminDisclosureEstimateSet,
  PreActionDisclosure as AdminPreActionDisclosure,
  PreActionDisclosurePanelProps as AdminPreActionDisclosurePanelProps,
  ResolvedPreActionDisclosure as AdminResolvedPreActionDisclosure,
  VerificationEvidenceRow as AdminVerificationEvidenceRow,
  VerificationEvidenceSummary as AdminVerificationEvidenceSummary,
  WizardCapabilityReview as AdminWizardCapabilityReview,
} from '@theory-cloud/facetheory/stitch-admin';
import type {
  FocusElementOptions as RootFocusElementOptions,
  FocusReturnHandle as RootFocusReturnHandle,
} from '@theory-cloud/facetheory';

type Expect<T extends true> = T;
type ValueExport<Module, Key extends keyof Module> = Module[Key];
type ModuleExportsKeys<Module, Keys extends keyof Module> = Keys extends keyof Module
  ? true
  : never;
type SvelteComponentExport<T> = T extends SvelteComponent<any> ? true : false;

type _SveltePublicStitchSubpathSmoke = [
  Expect<
    SvelteComponentExport<
      ValueExport<
        typeof import('@theory-cloud/facetheory/svelte/stitch-shell'),
        'Shell' | 'PageFrame' | 'BrandHeader'
      >
    >
  >,
  Expect<
    SvelteComponentExport<
      ValueExport<
        typeof import('@theory-cloud/facetheory/svelte/stitch-hosted-auth'),
        'AuthPageLayout' | 'AuthCard' | 'ConsentItem'
      >
    >
  >,
  Expect<
    SvelteComponentExport<
      ValueExport<
        typeof import('@theory-cloud/facetheory/svelte/stitch-admin'),
        | 'DataTable'
        | 'PackageSourceInputPanel'
        | 'WizardReconciliationPlanPanel'
      >
    >
  >,
  SvelteShellProps,
  SveltePageFrameProps,
  SvelteBrandHeaderProps,
  SvelteAuthPageLayoutProps,
  SvelteAuthCardProps,
  SvelteConsentItemProps,
  SvelteDataTableProps,
  SveltePackageSourceInputPanelProps,
  SvelteWizardReconciliationPlanPanelProps,
];

type _SvelteResponsivePrimitivesSubpathSmoke = [
  Expect<
    SvelteComponentExport<
      ValueExport<
        typeof import('@theory-cloud/facetheory/svelte/responsive-primitives'),
        | 'Spinner'
        | 'Skeleton'
        | 'LoadingState'
        | 'AsyncStateBoundary'
        | 'Button'
        | 'Link'
      >
    >
  >,
  SvelteSpinnerProps,
  SvelteSkeletonProps,
  SvelteLoadingStateProps,
  SvelteAsyncStateBoundaryProps,
  SvelteResponsiveButtonProps,
  SvelteResponsiveLinkProps,
];

type _VuePublicStitchSubpathSmoke = [
  ValueExport<
    typeof import('@theory-cloud/facetheory/vue/stitch-shell'),
    'Shell' | 'PageFrame' | 'BrandHeader'
  >,
  ValueExport<
    typeof import('@theory-cloud/facetheory/vue/stitch-hosted-auth'),
    'AuthPageLayout' | 'AuthCard' | 'ConsentItem'
  >,
  ValueExport<
    typeof import('@theory-cloud/facetheory/vue/stitch-admin'),
    'DataTable' | 'PackageSourceInputPanel' | 'WizardReconciliationPlanPanel'
  >,
  VueNavItem,
  VueCalloutProps,
  VueBrandHeaderProps,
  VueAuthPageLayoutProps,
  VueAuthCardProps,
  VueConsentItemProps,
  VueDataTableColumn,
  VuePackageSourceInputPanelProps,
  VueWizardReconciliationPlanPanelProps,
];

const publicSubpathExportsResolve = true satisfies
  | (_SveltePublicStitchSubpathSmoke extends readonly unknown[] ? true : never)
  | (_SvelteResponsivePrimitivesSubpathSmoke extends readonly unknown[]
      ? true
      : never)
  | (_VuePublicStitchSubpathSmoke extends readonly unknown[] ? true : never);

test('public package subpaths expose Vue and Svelte stitch modules to TypeScript consumers', () => {
  assert.equal(publicSubpathExportsResolve, true);
});

/* Svelte 5 hosted-auth snippet-prop declarations (package `types` condition). */
const zeroAritySnippet = (() => undefined) as unknown as Snippet;
const oneArgSnippet = (() => undefined) as unknown as Snippet<[string]>;

const svelteHostedAuthSnippetProps = {
  authPageLayout: {
    brand: zeroAritySnippet,
    footer: zeroAritySnippet,
    children: zeroAritySnippet,
  } satisfies SvelteAuthPageLayoutProps,
  authCard: {
    title: 'Sign in',
    headerAction: zeroAritySnippet,
    footer: zeroAritySnippet,
    children: zeroAritySnippet,
  } satisfies SvelteAuthCardProps,
  authFlowSection: {
    children: zeroAritySnippet,
  } satisfies SvelteAuthFlowSectionProps,
  authStateCard: {
    title: 'State',
    icon: zeroAritySnippet,
    actions: zeroAritySnippet,
  } satisfies SvelteAuthStateCardProps,
  consentItem: {
    label: 'Email',
    icon: zeroAritySnippet,
  } satisfies SvelteConsentItemProps,
  passkeyCta: {
    icon: zeroAritySnippet,
    children: zeroAritySnippet,
  } satisfies SvelteHostedAuthPasskeyCTAProps,
  // All six snippet props stay optional.
  optionalOnly: [
    {} satisfies SvelteAuthPageLayoutProps,
    { title: 'T' } satisfies SvelteAuthCardProps,
    { title: 'T' } satisfies SvelteAuthStateCardProps,
    {} satisfies SvelteHostedAuthPasskeyCTAProps,
  ],
};

const svelteHostedAuthInvalidAuthoring = [
  // @ts-expect-error snippet props must be Snippets, not strings
  { headerAction: 'not a snippet' } satisfies SvelteAuthCardProps,
  // @ts-expect-error snippets declared by hosted-auth are zero-arity
  { children: oneArgSnippet } satisfies SvelteAuthCardProps,
  // @ts-expect-error AuthPageLayout has no `icon` snippet
  { icon: zeroAritySnippet } satisfies SvelteAuthPageLayoutProps,
  // @ts-expect-error AuthFlowSection exposes only `children`
  { footer: zeroAritySnippet } satisfies SvelteAuthFlowSectionProps,
  // @ts-expect-error AuthStateCard has no `children` snippet
  { children: zeroAritySnippet } satisfies SvelteAuthStateCardProps,
  // @ts-expect-error ConsentItem exposes only `icon`
  { actions: zeroAritySnippet } satisfies SvelteConsentItemProps,
  // @ts-expect-error PasskeyCTA has no `footer` snippet
  { footer: zeroAritySnippet } satisfies SvelteHostedAuthPasskeyCTAProps,
];

test('svelte hosted-auth declarations admit the six optional zero-arity snippet props and reject invalid authoring', () => {
  assert.ok(svelteHostedAuthSnippetProps);
  assert.ok(svelteHostedAuthInvalidAuthoring);
});

/* P2-9 pattern surface (ADV-FT703-R0-F6): every new public type and primitive
 * is reachable from the documented subpath — and only from the subpath that
 * documents it. These are compile-time assertions; the `satisfies` below turns
 * a missing export into a typecheck failure, not a runtime surprise. */
type _PatternMilestoneAdminSubpathSmoke = [
  Expect<
    ModuleExportsKeys<
      typeof import('@theory-cloud/facetheory/stitch-admin'),
      | 'resolveDisclosureEstimates'
      | 'DISCLOSURE_ESTIMATE_SUBJECTS'
      | 'DISCLOSURE_ESTIMATE_LINK_LABEL'
      | 'resolveVerificationEvidence'
      | 'VERIFICATION_EVIDENCE_LABELS'
      | 'resolveCapabilityReviewDetails'
      | 'resolveComparisonTable'
      | 'resolveActionStepIds'
      | 'resolveCopyableCodeIds'
      | 'copyFailedOutcome'
      | 'COPY_FAILED_MESSAGE'
      | 'safeMetadataHref'
    >
  >,
  AdminDisclosureEstimateSet,
  AdminPreActionDisclosure,
  AdminPreActionDisclosurePanelProps,
  AdminResolvedPreActionDisclosure,
  AdminVerificationEvidenceRow,
  AdminVerificationEvidenceSummary,
  AdminCopyableCodeIds,
  AdminCopyOutcome,
  AdminWizardCapabilityReview,
];

type _PatternMilestoneRootSubpathSmoke = [
  Expect<
    ModuleExportsKeys<
      typeof import('@theory-cloud/facetheory'),
      | 'resolveSafeHref'
      | 'isHttpUrl'
      | 'decodeHrefCharacterReferences'
      | 'normalizeHrefForInspection'
      | 'focusById'
      | 'focusElement'
      | 'focusMainContent'
      | 'focusNextHeading'
      | 'focusedAriaLiveRegion'
      | 'isAriaLiveElement'
      | 'canReceiveFocus'
      | 'resolveFocusDocument'
      | 'createFocusReturn'
      | 'describeFocusOrder'
      | 'FOCUSABLE_SELECTOR'
      | 'HEADING_SELECTOR'
      | 'SKIP_LINK_LABEL'
      | 'SKIP_LINK_CLASS_NAME'
      | 'SKIP_LINK_TARGET_ID'
      | 'NAV_ACTIVE_ARIA_CURRENT'
    >
  >,
  RootFocusElementOptions,
  RootFocusReturnHandle,
];

// The focus and href primitives are framework-agnostic core, not stitch-admin
// surface: they stay reachable only from the root specifier that documents them.
type _PatternMilestoneWrongSubpath = [
  // @ts-expect-error focusById is exported from the root specifier, not stitch-admin
  ValueExport<typeof import('@theory-cloud/facetheory/stitch-admin'), 'focusById'>,
  // @ts-expect-error resolveSafeHref is exported from the root specifier, not stitch-admin
  ValueExport<typeof import('@theory-cloud/facetheory/stitch-admin'), 'resolveSafeHref'>,
];

const patternMilestoneSubpathExportsResolve = true satisfies
  | (_PatternMilestoneAdminSubpathSmoke extends readonly unknown[] ? true : never)
  | (_PatternMilestoneRootSubpathSmoke extends readonly unknown[] ? true : never)
  | (_PatternMilestoneWrongSubpath extends readonly unknown[] ? true : never);

test('the P2-9 pattern types and primitives resolve from the documented subpaths', () => {
  assert.equal(patternMilestoneSubpathExportsResolve, true);
});
