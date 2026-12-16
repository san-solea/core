export { default } from './integration.ts'
export type { SoleaOptions } from './integration.ts'
export { buildManifest, defineForm, defineSite } from './define.ts'
export type { FormDefinition, FormField, SiteDefinition } from './define.ts'
export * as schema from './seo/jsonld.ts'
export type { JsonLd } from './seo/jsonld.ts'
export type { SeoOptions } from './seo/build.ts'
export type { LlmsOptions, RobotsOptions } from './seo/files.ts'

// Props of <Analytics>: GA4 measurement ID and/or HTML of another system for <head>. Empty: no analytics.
export interface AnalyticsOptions {
  ga4?: string
  custom?: string
}
