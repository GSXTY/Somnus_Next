/**
 * Product branding for the sidebar brand slots.
 *
 * The official bundle fills `sidebar.brand.mark` and `sidebar.brand.name` at the
 * default priority 0, and the slot registry renders the LOWEST priority. Registering
 * at -1 therefore shadows the official whale and wordmark without patching any
 * installed package.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import mark from './assets/somnus-mark.png'

/** Product name rendered beside the mark. */
export const BRAND_NAME = 'Somnus'

/** Priority that outranks the official occupant at the default 0. */
const BRAND_PRIORITY = -1

function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <img src={mark} width={size} height={size} alt="" />
}

function BrandName() {
  return <strong>{BRAND_NAME}</strong>
}

/**
 * Shadow the official sidebar artwork with the product mark and name.
 * @param ctx - Client root context.
 */
export function registerBrand(ctx: ClientContext): void {
  ctx.effect(() => ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', function* () {
      yield ctx.slots.register({ name: 'sidebar.brand.mark', priority: BRAND_PRIORITY }, BrandMark)
      yield ctx.slots.register({ name: 'sidebar.brand.name', priority: BRAND_PRIORITY }, BrandName)
    })), 'Product brand artwork')
}
