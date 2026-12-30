export { default } from './integration.ts'
export type { SoleaOptions } from './integration.ts'
export { buildManifest, defineForm, defineSite } from './define.ts'
export type { FormDefinition, FormField, SiteDefinition } from './define.ts'
export type { CmsEntry, CmsResult, CmsRule } from './admin/rules.ts'
export * as schema from './seo/jsonld.ts'
export type { JsonLd } from './seo/jsonld.ts'
export type { CspOptions } from './csp.ts'
export type { ScheduleOptions, ScheduleRule } from './schedule.ts'
export type { SeoOptions } from './seo/build.ts'
export type { LlmsOptions, RobotsOptions } from './seo/files.ts'

// Props of <Analytics>: GA4 measurement ID and/or HTML of another system for <head>. Empty: no analytics.
export interface AnalyticsOptions {
  ga4?: string
  // Hosts where GA4 measures (`www.` included). Default: the host of `site` in astro.config, so a
  // preview on another address never reaches the real property. `false`: everywhere.
  domain?: string | string[] | false
  custom?: string
  leadContact?: boolean
  // Advanced Consent Mode v2. Both modes start with advertising denied.
  consentMode?: 'ads' | 'analytics-and-ads'
  // Change alongside the banner's policy. false lets the banner own persistence.
  consentVersion?: string | false
}
