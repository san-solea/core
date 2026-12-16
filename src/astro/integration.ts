import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const VIRTUAL_FORMS = 'virtual:sansolea/forms'
const RESOLVED = `\0${VIRTUAL_FORMS}`

export interface SoleaOptions {
  // Project file with `export default defineSite({...})`, relative to the root.
  forms?: string
}

// Minimal structural types: `astro` stays an optional peer of the package.
interface VitePlugin {
  name: string
  resolveId?: (id: string) => string | undefined
  load?: (id: string) => string | undefined
}
interface Integration {
  name: string
  hooks: {
    'astro:config:setup': (params: {
      config: { root: { href: string } }
      updateConfig: (config: { vite: { plugins: VitePlugin[], ssr: { noExternal: string[] } } }) => void
      injectRoute: (route: { pattern: string, entrypoint: string, prerender: boolean }) => void
    }) => void
  }
}

// Exposes `virtual:sansolea/forms`: `default` is the validated manifest the
// Worker enforces; `site` is the project's definition for `<Form>`. It imports
// `sansolea/astro/define` (no Node modules), never this file, into the Worker.
export default function sansolea (options: SoleaOptions = {}): Integration {
  return {
    name: 'sansolea',
    hooks: {
      'astro:config:setup' ({ config, updateConfig, injectRoute }) {
        const file = resolve(fileURLToPath(config.root.href), options.forms ?? 'src/forms.ts')
        updateConfig({
          vite: {
            // `<Form>` is shipped as source: Vite must compile it (and resolve the virtual module).
            ssr: { noExternal: ['sansolea'] },
            plugins: [{
              name: 'sansolea:forms',
              resolveId: id => id === VIRTUAL_FORMS ? RESOLVED : undefined,
              load: id => id === RESOLVED
                ? `import site from ${JSON.stringify(file)}\nimport { buildManifest } from 'sansolea/astro/define'\nexport { site }\nexport default buildManifest(site)\n`
                : undefined
            }]
          }
        })
        // CMS shell and admin panels (prerendered; the Worker authorizes every API call).
        // The CMS configuration is the project's: public/admin/config.yml.
        injectRoute({ pattern: '/admin', entrypoint: 'sansolea/astro/admin/index.astro', prerender: true })
        injectRoute({ pattern: '/admin/forms', entrypoint: 'sansolea/astro/admin/forms.astro', prerender: true })
        injectRoute({ pattern: '/admin/mail', entrypoint: 'sansolea/astro/admin/mail.astro', prerender: true })
      }
    }
  }
}
