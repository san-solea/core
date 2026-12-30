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
declare module 'virtual:sansolea/panels' {
  export const panel: { editing: boolean, manual: boolean, workflow: boolean, github: string, icon: string, login: string, plate: string, configured: boolean, title: string }
  // `nombre` or `name` of `site` in src/site.ts, or empty.
  export const name: string
  // The site has a shop, with its panel of orders.
  export const shop: boolean
}

declare module 'virtual:sansolea/cms' {
  import type { CmsRule } from 'sansolea/astro'
  export const pairs: Array<{ collection: string, file?: string, within: string[], start: string, end: string, of: 'published' | 'start' }>
  export const rules: CmsRule[]
}

// `src/shop.ts` and the product files, compiled. The whole catalog is for the Worker; pages use `storefront`.
declare module 'virtual:sansolea/shop' {
  import type { Catalog } from 'sansolea/shop/server'
  import type { Storefront } from 'sansolea/shop'
  const catalog: Catalog
  export const storefront: Storefront
  export default catalog
}
