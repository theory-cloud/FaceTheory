import { defineComponent, Fragment, h } from 'vue';
import type { PropType, VNode } from 'vue';

import type { NavItem } from './nav-types.js';
import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';
import {
  NAV_ACTIVE_ARIA_CURRENT,
  SKIP_LINK_CLASS_NAME,
  SKIP_LINK_LABEL,
  SKIP_LINK_TARGET_ID,
} from '../../focus.js';
import {
  renderDefaultSlot,
  renderPropContent,
  vnodeChildProp,
} from '../stitch-common.js';

/**
 * True when `value` is a VNodeChild that should produce visible output.
 *
 * Handles the statically detectable "nothing to render" shapes so optional
 * chrome wrappers do not leak into the SSR output when a caller composes
 * through any of:
 *
 *  - Scalar non-rendering children: `undefined`, `null`, `false`, `true`,
 *    and `''` (the empty string renders as an empty text node).
 *  - Arrays: renderable if *any* element is renderable (recursive).
 *  - Vue Fragment VNodes with no renderable children.
 *
 * Limitation: VNodes whose *component render function* returns nothing at
 * runtime (e.g. `h(OptionalBrand)` where `OptionalBrand` returns `null`)
 * cannot be detected here without invoking the render function, which
 * would double-run lifecycle hooks. For that case, callers should compose
 * conditionally at the call site (`logo: shouldShow && h(OptionalBrand)`)
 * so the falsy value hits this helper directly.
 */
function isRenderableChild(value: unknown): boolean {
  if (
    value === undefined ||
    value === null ||
    value === false ||
    value === true ||
    value === ''
  ) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(isRenderableChild);
  }
  if (typeof value === 'object' && value !== null && 'type' in value) {
    const vnode = value as { type: unknown; children?: unknown };
    if (vnode.type === Fragment) {
      return isRenderableChild(vnode.children);
    }
  }
  return true;
}

function groupOpen(item: NavItem, openKeys: string[] | undefined): boolean {
  if (!item.children || item.children.length === 0) return false;
  if (openKeys === undefined) return true;
  return openKeys.includes(item.key);
}

function renderNavItems(
  items: NavItem[],
  activeKey: string | undefined,
  openKeys: string[] | undefined,
  onNavigate: ((path: string, key: string) => void) | undefined,
): VNode[] {
  return items
    .filter((item) => !item.hidden)
    .map((item) => {
      const active = item.key === activeKey;
      const safePath = safeNavHref(item.path);

      return h('li', { key: item.key, style: { listStyle: 'none' } }, [
        safePath !== undefined
          ? h(
              'a',
              {
                href: safePath,
                ...(active
                  ? { 'aria-current': NAV_ACTIVE_ARIA_CURRENT }
                  : {}),
                onClick: (event: MouseEvent) => {
                  if (!onNavigate) return;
                  event.preventDefault();
                  onNavigate(safePath, item.key);
                },
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: 'var(--stitch-radius-lg, 12px)',
                  textDecoration: 'none',
                  background: active
                    ? 'var(--stitch-color-primary-fixed, #e2dfff)'
                    : 'transparent',
                  color: active
                    ? 'var(--stitch-color-on-primary-fixed, #0f0069)'
                    : 'var(--stitch-color-on-surface, #131b2e)',
                },
              },
              [
                item.icon !== undefined
                  ? h(
                      'span',
                      {
                        'aria-hidden': 'true',
                        style: { display: 'inline-flex' },
                      },
                      renderPropContent(item.icon),
                    )
                  : null,
                h('span', null, item.label),
              ],
            )
          : h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  color: 'var(--stitch-color-on-surface-variant, #464553)',
                  fontSize: '12px',
                  textTransform: 'uppercase',
                  letterSpacing: '0.08em',
                },
              },
              item.label,
            ),
        item.children && item.children.length > 0 && groupOpen(item, openKeys)
          ? h(
              'ul',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  margin: '4px 0 0 12px',
                  padding: 0,
                },
              },
              renderNavItems(item.children, activeKey, openKeys, onNavigate),
            )
          : null,
      ]);
    });
}

export const Sidebar = defineComponent({
  name: 'FaceTheoryVueSidebar',
  props: {
    nav: {
      type: Array as PropType<NavItem[]>,
      required: true,
    },
    activeKey: { type: String, required: false },
    openKeys: {
      type: Array as PropType<string[] | undefined>,
      required: false,
    },
    collapsed: { type: Boolean, default: false },
    onNavigate: {
      type: Function as PropType<
        ((path: string, key: string) => void) | undefined
      >,
      required: false,
    },
    brand: vnodeChildProp,
    footer: vnodeChildProp,
  },
  setup(props) {
    return () =>
      h(
        'aside',
        {
          class: 'facetheory-stitch-sidebar',
          style: {
            width: props.collapsed ? '72px' : '264px',
            display: 'flex',
            flexDirection: 'column',
            minHeight: '100vh',
            padding: '16px 8px',
            gap: '12px',
            background: 'var(--stitch-color-surface-container-low, #f2f3ff)',
          },
        },
        [
          props.brand !== undefined
            ? h(
                'div',
                {
                  class: 'facetheory-stitch-sidebar-brand',
                  style: { padding: '8px 12px' },
                },
                renderPropContent(props.brand),
              )
            : null,
          h(
            'div',
            {
              class: 'facetheory-stitch-sidebar-menu',
              style: { flex: 1, overflowY: 'auto' },
            },
            h(
              'ul',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  margin: 0,
                  padding: 0,
                },
              },
              renderNavItems(
                props.nav,
                props.activeKey,
                props.openKeys,
                props.onNavigate,
              ),
            ),
          ),
          props.footer !== undefined
            ? h(
                'div',
                {
                  class: 'facetheory-stitch-sidebar-footer',
                  style: { padding: '8px 12px' },
                },
                renderPropContent(props.footer),
              )
            : null,
        ],
      );
  },
});

export const Topbar = defineComponent({
  name: 'FaceTheoryVueTopbar',
  props: {
    /**
     * Brand logo slot, rendered at the far left of the bar. Brand-agnostic:
     * accepts any VNodeChild (icon, img, component). Rendered before
     * `surfaceLabel` and `left`, in that order.
     */
    logo: vnodeChildProp,
    /**
     * Surface label slot (for example a "surface chip" identifying
     * Core / MCP / Auth or any consumer-defined classification). Rendered
     * immediately to the right of `logo` and before `left`. FaceTheory
     * provides the slot only and makes no styling claims about the chip.
     */
    surfaceLabel: vnodeChildProp,
    left: vnodeChildProp,
    center: vnodeChildProp,
    right: vnodeChildProp,
  },
  setup(props) {
    return () =>
      h(
        'header',
        {
          class: 'facetheory-stitch-topbar',
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            padding: '0 32px',
            height: '64px',
            background: 'var(--stitch-color-surface, #faf8ff)',
          },
        },
        [
          h(
            'div',
            {
              class: 'facetheory-stitch-topbar-left',
              style: {
                flex: 1,
                minWidth: 0,
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
              },
            },
            [
              isRenderableChild(props.logo)
                ? h(
                    'div',
                    {
                      class: 'facetheory-stitch-topbar-logo',
                      style: { display: 'flex', alignItems: 'center' },
                    },
                    renderPropContent(props.logo),
                  )
                : null,
              isRenderableChild(props.surfaceLabel)
                ? h(
                    'div',
                    {
                      class: 'facetheory-stitch-topbar-surface-label',
                      style: { display: 'flex', alignItems: 'center' },
                    },
                    renderPropContent(props.surfaceLabel),
                  )
                : null,
              isRenderableChild(props.left)
                ? h(
                    'div',
                    { style: { minWidth: 0 } },
                    renderPropContent(props.left),
                  )
                : null,
            ],
          ),
          h(
            'div',
            { style: { flex: 1, display: 'flex', justifyContent: 'center' } },
            renderPropContent(props.center),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '12px',
              },
            },
            renderPropContent(props.right),
          ),
        ],
      );
  },
});

export const Shell = defineComponent({
  name: 'FaceTheoryVueShell',
  props: {
    nav: {
      type: Array as PropType<NavItem[]>,
      required: true,
    },
    activeKey: { type: String, required: false },
    openKeys: {
      type: Array as PropType<string[] | undefined>,
      required: false,
    },
    collapsed: { type: Boolean, default: false },
    onNavigate: {
      type: Function as PropType<
        ((path: string, key: string) => void) | undefined
      >,
      required: false,
    },
    brand: vnodeChildProp,
    sidebarFooter: vnodeChildProp,
    /** Passes through to Topbar `logo`. Brand-agnostic. */
    topbarLogo: vnodeChildProp,
    /** Passes through to Topbar `surfaceLabel`. Brand-agnostic. */
    topbarSurfaceLabel: vnodeChildProp,
    topbarLeft: vnodeChildProp,
    topbarCenter: vnodeChildProp,
    topbarRight: vnodeChildProp,
  },
  setup(props, { slots }) {
    return () =>
      h(
        'div',
        {
          class: 'facetheory-stitch-shell',
          style: {
            minHeight: '100vh',
            display: 'flex',
            background: 'var(--stitch-color-background, #faf8ff)',
          },
        },
        [
          h(
            'a',
            {
              class: `${SKIP_LINK_CLASS_NAME} facetheory-rcp-visually-hidden`,
              href: `#${SKIP_LINK_TARGET_ID}`,
              'data-skip-link': 'true',
            },
            [SKIP_LINK_LABEL],
          ),
          h(Sidebar, {
            nav: props.nav,
            collapsed: props.collapsed,
            ...(props.activeKey !== undefined
              ? { activeKey: props.activeKey }
              : {}),
            ...(props.openKeys !== undefined
              ? { openKeys: props.openKeys }
              : {}),
            ...(props.onNavigate !== undefined
              ? { onNavigate: props.onNavigate }
              : {}),
            ...(props.brand !== undefined ? { brand: props.brand } : {}),
            ...(props.sidebarFooter !== undefined
              ? { footer: props.sidebarFooter }
              : {}),
          }),
          h(
            'div',
            {
              style: {
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                minWidth: 0,
              },
            },
            [
              h(Topbar, {
                logo: props.topbarLogo,
                surfaceLabel: props.topbarSurfaceLabel,
                left: props.topbarLeft,
                center: props.topbarCenter,
                right: props.topbarRight,
              }),
              h(
                'main',
                {
                  id: SKIP_LINK_TARGET_ID,
                  class: 'facetheory-stitch-shell-content',
                  tabindex: '-1',
                  style: { padding: '0', overflow: 'auto', flex: 1 },
                },
                renderDefaultSlot(slots),
              ),
            ],
          ),
        ],
      );
  },
});
