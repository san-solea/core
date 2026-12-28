declare module 'virtual:sansolea/forms' {
  import type { Manifest } from 'sansolea/server'
  import type { SiteDefinition } from 'sansolea/astro'
  const manifest: Manifest
  export const site: SiteDefinition
  // Netlify mirror (provision.json `netlify`) or null.
  export const mirror: { origins: string[], fileMax: number } | null
  export default manifest
}

// Pairs of dates of public/admin/config.yml and rules of `src/cms.ts`.
declare module 'virtual:sansolea/cms' {
  import type { CmsRule } from 'sansolea/astro'
  export const pairs: Array<{ collection: string, file?: string, within: string[], start: string, end: string, of: 'published' | 'start' }>
  export const rules: CmsRule[]
}

// The site has a shop: its orders are in the menu of the CMS.
declare module 'virtual:sansolea/panels' {
  export const shop: boolean
}

// `src/shop.ts` and the product files, compiled. The whole catalog is for the Worker; pages use `storefront`.
declare module 'virtual:sansolea/shop' {
  import type { Catalog } from 'sansolea/shop/server'
  import type { Storefront } from 'sansolea/shop'
  const catalog: Catalog
  export const storefront: Storefront
  export default catalog
}
