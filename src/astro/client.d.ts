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
