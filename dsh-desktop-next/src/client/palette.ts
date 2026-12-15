import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
/**
 * Product palette.
 *
 * `theme.overrideTokens` stacks a partial layer over the active theme without
 * touching the theme registry, so light/dark switching keeps working and every
 * upstream token we do not name keeps its official value.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'

/** Token values taken from the product's own brand sheet. */
export const BRAND_TOKENS = {
  // Surfaces
  '--dsw-alias-bg-base': { light: '#F2F8F4', dark: '#141D18' },
  '--dsw-alias-bg-layer-1': { light: '#FBFEFC', dark: '#1A251F' },
  '--dsw-alias-bg-layer-2': { light: '#F6FBF8', dark: '#1E2B24' },
  '--dsw-alias-bg-layer-3': { light: '#EEF6F1', dark: '#24342B' },
  '--dsw-specific-sidebar-fill': { light: '#F1F7F3', dark: '#18211F' },
  '--dsw-specific-input-major': { light: '#FBFEFC', dark: '#22302A' },
  '--dsw-specific-menu': { light: '#FBFEFC', dark: '#22302A' },
  '--dsw-specific-selector': { light: '#EDF7F1', dark: '#2D4039' },
  '--dsw-specific-bubble': { light: '#E3F0E9', dark: '#234239' },

  // Brand accent
  '--dsw-alias-brand-primary': { light: '#2F7D6B', dark: '#86CDBD' },
  '--dsw-alias-brand-text': { light: '#2F7D6B', dark: '#A1DECF' },
  '--dsw-alias-link': { light: '#2F7D6B', dark: '#86CDBD' },
  '--dsw-alias-border-selected': { light: '#2F7D6B', dark: '#86CDBD' },

  // Buttons
  '--dsw-alias-button-primary-fill': { light: '#2F7D6B', dark: '#86CDBD' },
  '--dsw-alias-button-primary-hover': { light: '#256555', dark: '#A1DECF' },
  '--dsw-alias-button-primary-dimmed': { light: '#D3E8DC', dark: '#2F433B' },
  '--dsw-alias-button-info-fill': { light: '#2F7D6B', dark: '#86CDBD' },
  '--dsw-alias-button-info-hover': { light: '#256555', dark: '#A1DECF' },

  // Interaction
  '--dsw-alias-interactive-bg-hover': { light: '#EAF4EE', dark: '#263830' },
  '--dsw-alias-interactive-bg-hover-solid': { light: '#EDF7F1', dark: '#293A33' },
  '--dsw-alias-interactive-bg-hover-accent': { light: '#D3E8DC', dark: '#355046' },
  '--dsw-alias-interactive-bg-active': { light: '#E0EFE6', dark: '#2A4037' },

  // Labels
  '--dsw-alias-label-primary': { light: '#173A2E', dark: '#E8EFEA' },
  '--dsw-alias-label-secondary': { light: '#4D6B5D', dark: '#A8B9AE' },
  '--dsw-alias-label-tertiary': { light: '#6E8578', dark: '#8FA89A' },

  // Status
  '--dsw-alias-state-success-primary': { light: '#1E9C79', dark: '#5BD3B8' },
  '--dsw-alias-state-warn-primary': { light: '#B8862E', dark: '#E0B15A' },
  '--dsw-alias-state-error-primary': { light: '#B74A3C', dark: '#E58074' },
  '--dsw-alias-state-business-primary': { light: '#2F7D6B', dark: '#86CDBD' },
  '--dsw-alias-state-business-tertiary': { light: '#E0EFE6', dark: '#2A4037' },
} as const

/**
 * Apply the product palette over whichever theme the user selects.
 * @param ctx - Client root context; `theme` must be in `inject`.
 */
export function registerPalette(ctx: ClientContext): void {
  ctx.effect(() => ctx.theme.overrideTokens('product', BRAND_TOKENS), 'Product palette')
}
