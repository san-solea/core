// @ts-check
import { defineConfig } from 'astro/config'
import cloudflare from '@astrojs/cloudflare'
import tailwindcss from '@tailwindcss/vite'
import sansolea from 'sansolea'

export default defineConfig({
  // Canonical, sitemap y Open Graph parten de aquí. Cambiarlo al pasar al dominio propio.
  site: '@@site@@',
  // Español sin prefijo. Otro idioma: añadirlo a `locales` y crear src/pages/<idioma>/.
  i18n: {
    locales: ['es'],
    defaultLocale: 'es',
    routing: { prefixDefaultLocale: false }
  },
  integrations: [sansolea({ seo: { llms: { sections: { blog: 'Blog' } } } })],
  vite: { plugins: [tailwindcss()] },
  // Sin sesiones de Astro: evitan una KV y sus escrituras (KV Free: 1.000/día).
  session: false,
  // Imágenes optimizadas al compilar (AVIF/WebP y srcset); sin Cloudflare Images.
  adapter: cloudflare({ imageService: { build: 'compile', runtime: 'passthrough' } })
})
