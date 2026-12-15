declare module 'virtual:sansolea/forms' {
  import type { Manifest } from 'sansolea/server'
  import type { SiteDefinition } from 'sansolea/astro'
  const manifest: Manifest
  export const site: SiteDefinition
  export default manifest
}
