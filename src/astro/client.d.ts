declare module 'virtual:sansolea/forms' {
  import type { Manifest } from 'sansolea/server'
  import type { SiteDefinition } from 'sansolea/astro'
  const manifest: Manifest
  export const site: SiteDefinition
  // Netlify mirror (provision.json `netlify`) or null.
  export const mirror: { origins: string[], fileMax: number } | null
  export default manifest
}
