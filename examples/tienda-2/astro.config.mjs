// @ts-check
import { defineConfig } from 'astro/config'
import cloudflare from '@astrojs/cloudflare'
import sansolea from 'sansolea'

export default defineConfig({
  site: 'https://sansolea-tienda-2.example-2d2.workers.dev/',
  i18n: { locales: ['en'], defaultLocale: 'en', routing: { prefixDefaultLocale: false } },
  integrations: [sansolea({ shop: 'src/shop.ts', csp: true })],
  session: false,
  adapter: cloudflare({ imageService: { build: 'compile', runtime: 'passthrough' } })
})
