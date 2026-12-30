import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { datePairs } from './admin/rules.ts'
import { accessOf } from './cms-paths.ts'
import { checkCsp, googleAdsSources, runCspBuild } from './csp.ts'
import type { CspOptions } from './csp.ts'
import { warnMediaSizes } from './media.ts'
import { configOf, editable, panelOf } from './panel.ts'
import { openSchedule, planOf, writeEdition, writeRetired } from './schedule.ts'
import type { ScheduleOptions } from './schedule.ts'
import type { Schedule } from './admin/schedule.ts'
import { runSeoBuild } from './seo/build.ts'
import type { Logger, SeoOptions } from './seo/build.ts'

export const VIRTUAL_FORMS = 'virtual:sansolea/forms'
const RESOLVED = `\0${VIRTUAL_FORMS}`
export const VIRTUAL_CMS = 'virtual:sansolea/cms'
const RESOLVED_CMS = `\0${VIRTUAL_CMS}`
// What /admin/ shows (panel.ts). Apart from the rules, which are the project's code.
export const VIRTUAL_PANELS = 'virtual:sansolea/panels'
const RESOLVED_PANELS = `\0${VIRTUAL_PANELS}`
export const VIRTUAL_SHOP = 'virtual:sansolea/shop'
const RESOLVED_SHOP = `\0${VIRTUAL_SHOP}`
// Where the template and the sites keep their name. `nombre`, the short one, wins when there are both.
function nameModule (root: string): string {
  const file = resolve(root, 'src/site.ts')
  return existsSync(file)
    ? `import * as own from ${JSON.stringify(file)}\nexport const name = [own.site?.nombre, own.site?.name].find(value => typeof value === 'string' && value.trim())?.trim() ?? ''\n`
    : "export const name = ''\n"
}

export interface SoleaOptions {
  // Project file with `export default defineSite({...})`, relative to the root.
  forms?: string
  // SEO audit and generated files; `false` turns everything off.
  seo?: SeoOptions | false
  // Content Security Policy in every prerendered page. `true`, or the sources to add to each directive.
  csp?: boolean | CspOptions
  // Extend the CSP on GA4 pages for a property linked to Ads. List regional Google domains.
  googleAdsDomains?: string[]
  // Collections whose entries come out or are taken down by date (docs/cms.md). Off without it.
  schedule?: ScheduleOptions
  // Shop: project file with `export default defineShop({...})` (docs/tienda.md). Without it nothing of
  // the shop is loaded.
  shop?: string
}

// Minimal structural types: `astro` stays an optional peer of the package.
interface VitePlugin {
  name: string
  resolveId?: (id: string) => string | undefined
  load?: (id: string) => string | undefined
}
// The shop's module reads files, so it loads later and says which ones to watch.
interface ShopPlugin extends Omit<VitePlugin, 'load'> {
  load: (this: { addWatchFile?: (file: string) => void } | void, id: string, options?: { ssr?: boolean }) => Promise<string | undefined>
}
// It looks at the logo, so it loads later.
interface PanelPlugin extends Omit<VitePlugin, 'load'> {
  load: (id: string) => Promise<string | undefined>
}
interface Integration {
  name: string
  hooks: {
    'astro:config:done'?: (params: { config: { site?: string, publicDir?: { href: string }, srcDir?: { href: string } } }) => void
    'astro:build:done'?: (params: { dir: { href: string }, logger: Logger }) => void | Promise<void>
    'astro:config:setup': (params: {
      config: { root: { href: string }, publicDir?: { href: string }, site?: string, i18n?: { defaultLocale: string } }
      command?: string
      updateConfig: (config: { vite: { plugins: Array<VitePlugin | ShopPlugin | PanelPlugin>, ssr: { noExternal: string[] } } }) => void
      injectRoute: (route: { pattern: string, entrypoint: string, prerender: boolean }) => void
    }) => void
  }
}

// Netlify mirror (provision.json `netlify`, see `solea mirror`): the Worker sees
// its workers.dev URL while the browser sends the public origin, so the manifest
// accepts the site's own origin and <site>.netlify.app. Netlify refuses proxied
// requests over 8 MiB: <Form> caps each file there.
export function mirrorOf (root: string): { origins: string[], fileMax: number } | null {
  const file = resolve(root, 'provision.json')
  if (!existsSync(file)) return null
  const site = (JSON.parse(readFileSync(file, 'utf8')) as { netlify?: { site?: string } }).netlify?.site
  return site ? { origins: [`https://${site}.netlify.app`], fileMax: 8 * 1024 * 1024 } : null
}

// `virtual:sansolea/cms`, for /admin/: the pairs of dates of the CMS configuration and the rules of
// the project (`src/cms.ts`, optional), and the dates that publish or take down (`schedule`). A site without CMS or with an unreadable `config.yml` has none.
function cmsModule (root: string, schedule: Schedule | null): string {
  let pairs: ReturnType<typeof datePairs> = []
  try { pairs = datePairs(parse(readFileSync(resolve(root, 'public/admin/config.yml'), 'utf8'))) } catch {}
  const file = resolve(root, 'src/cms.ts')
  return `${existsSync(file) ? `import * as project from ${JSON.stringify(file)}` : 'const project = {}'}\nexport const rules = Array.isArray(project.default) ? project.default : []\nexport const pairs = ${JSON.stringify(pairs)}\nexport const schedule = ${JSON.stringify(schedule)}\n`
}

// `virtual:sansolea/shop`: `default` is the checked catalog the Worker charges with; `storefront`, what a
// page may show of it. The compiler is imported only here, by the sites that sell.
function shopPlugin (root: string, file: string, site: string | undefined, defaultLocale: string): ShopPlugin {
  if (!site) throw new Error("sansolea: define `site: 'https://tu-dominio'` en astro.config (la tienda solo cobra desde su dirección)")
  return {
    name: 'sansolea:shop',
    resolveId: id => id === VIRTUAL_SHOP ? RESOLVED_SHOP : undefined,
    async load (id, options) {
      if (id !== RESOLVED_SHOP) return undefined
      const { loadShop, storefrontOf } = await import('../shop/build.ts')
      const { catalog, files } = await loadShop(root, file, { origin: new URL(site).origin, defaultLocale })
      for (const path of files) this?.addWatchFile?.(path)
      const storefront = `export const storefront = ${JSON.stringify(storefrontOf(catalog))}\n`
      // A script of a page gets only what may be shown: units and weights never reach the browser.
      return options?.ssr ? `${storefront}export default ${JSON.stringify(catalog)}\n` : storefront
    }
  }
}

// Exposes `virtual:sansolea/forms`: `default` is the validated manifest the
// Worker enforces; `site` is the project's definition for `<Form>`; `mirror`,
// the Netlify mirror or null. It imports `sansolea/astro/define` (no Node
// modules), never this file, into the Worker.
export default function sansolea (options: SoleaOptions = {}): Integration {
  let origin = ''
  let publicDir: string | undefined
  let srcDir: string | undefined
  let project = ''
  let schedule: Schedule | null = null
  const csp = options.csp === true ? {} : options.csp || undefined
  if (csp) checkCsp(csp)
  const ads = csp && options.googleAdsDomains ? googleAdsSources(options.googleAdsDomains, csp) : undefined
  return {
    name: 'sansolea',
    hooks: {
      'astro:config:done' ({ config }) {
        if (config.publicDir) publicDir = fileURLToPath(config.publicDir.href)
        if (config.srcDir) srcDir = fileURLToPath(config.srcDir.href)
        if (config.site) origin = new URL(config.site).origin
        if (options.seo === false) return
        if (!config.site) throw new Error("sansolea: define `site: 'https://tu-dominio'` en astro.config (canonical, sitemap y Open Graph lo necesitan)")
      },
      async 'astro:build:done' ({ dir, logger }) {
        warnMediaSizes(project, [publicDir, srcDir], fileURLToPath(dir.href), logger)
        for (const notice of (await panelOf(project, publicDir)).notices) logger.warn(notice)
        const retired = writeRetired(fileURLToPath(dir.href), origin || 'http://localhost', logger)
        writeEdition(project)
        if (csp) runCspBuild(fileURLToPath(dir.href), publicDir, origin || 'http://localhost', csp, logger, ads)
        if (options.seo === false) return
        const seo = options.seo ?? {}
        const cms = seo.audit === undefined && process.env.SOLEA_CMS_EDIT === '1'
        if (cms) logger.info('cambio guardado en el CMS: los errores de SEO se avisan y no impiden publicar')
        // A link to what now leads somewhere else is not broken.
        runSeoBuild(fileURLToPath(dir.href), origin, { ...seo, redirected: retired, report: process.env.SOLEA_REPORT || undefined, ...(cms ? { audit: 'warn' } : {}) }, logger)
      },
      'astro:config:setup' ({ config, updateConfig, injectRoute, command }) {
        const root = fileURLToPath(config.root.href)
        const files = config.publicDir ? fileURLToPath(config.publicDir.href) : resolve(root, 'public')
        project = root
        const replay = command === 'build' && process.env.SOLEA_MIRROR_BUILT ? Number(process.env.SOLEA_MIRROR_BUILT) : undefined
        schedule = openSchedule(options.schedule, replay)
        const editing = editable(configOf(files))
        const file = resolve(root, options.forms ?? 'src/forms.ts')
        const mirror = mirrorOf(root)
        // What the CMS may write when it is entered without GitHub (`access` in defineSite).
        const access = JSON.stringify(accessOf(root, files))
        const manifest = mirror
          ? `buildManifest({ ...site, origins: [...new Set([...(site.origins ?? []), 'https://' + site.site, ...${JSON.stringify(mirror.origins)}])] }, ${access})`
          : `buildManifest(site, ${access})`
        updateConfig({
          vite: {
            // `<Form>` is shipped as source: Vite must compile it (and resolve the virtual module).
            ssr: { noExternal: ['sansolea'] },
            plugins: [{
              name: 'sansolea:forms',
              resolveId: id => id === VIRTUAL_FORMS ? RESOLVED : undefined,
              load: (id: string) => id === RESOLVED
                ? `import site from ${JSON.stringify(file)}\nimport { buildManifest } from 'sansolea/astro/define'\nexport { site }\nexport const mirror = ${JSON.stringify(mirror)}\nexport default ${schedule ? `{ ...${manifest}, schedule: ${JSON.stringify(planOf(root))} }` : manifest}\n`
                : undefined
            }, {
              name: 'sansolea:cms',
              resolveId: id => id === VIRTUAL_CMS ? RESOLVED_CMS : undefined,
              load: (id: string) => id === RESOLVED_CMS ? cmsModule(root, schedule) : undefined
            }, {
              name: 'sansolea:panels',
              resolveId: id => id === VIRTUAL_PANELS ? RESOLVED_PANELS : undefined,
              load: async (id: string) => id === RESOLVED_PANELS ? `export const shop = ${Boolean(options.shop)}\nexport const panel = ${JSON.stringify({ ...(await panelOf(root, files)).panel, dates: Boolean(schedule) })}\n${nameModule(root)}` : undefined
            }, ...(options.shop ? [shopPlugin(root, options.shop, config.site, config.i18n?.defaultLocale ?? 'es')] : [])]
          }
        })
        // CMS shell and admin panels (prerendered; the Worker authorizes every API call).
        // The CMS configuration is the project's: public/admin/config.yml. Without anything to edit
        // in it, /admin/ has only the panels.
        // Keeps the Worker in the build even when every page is prerendered (see endpoint.ts).
        injectRoute({ pattern: '/api/forms/[...path]', entrypoint: 'sansolea/astro/endpoint', prerender: false })
        injectRoute({ pattern: '/admin', entrypoint: `sansolea/astro/admin/${editing ? 'index' : 'panels'}.astro`, prerender: true })
        injectRoute({ pattern: '/admin/login', entrypoint: 'sansolea/astro/admin/login.astro', prerender: true })
        injectRoute({ pattern: '/admin/forms', entrypoint: 'sansolea/astro/admin/forms.astro', prerender: true })
        injectRoute({ pattern: '/admin/mail', entrypoint: 'sansolea/astro/admin/mail.astro', prerender: true })
        if (options.shop) injectRoute({ pattern: '/admin/orders', entrypoint: 'sansolea/astro/admin/orders.astro', prerender: true })
        injectRoute({ pattern: '/admin/help', entrypoint: 'sansolea/astro/admin/help.astro', prerender: true })
      }
    }
  }
}
