import type { AnalyticsOptions } from 'sansolea/astro'

// Datos del sitio que usan el layout y el SEO.
export const site = {
  name: '@@title@@',
  // Descripción por defecto (la de cada página manda).
  description: '@@title@@: descripción breve del negocio para buscadores y redes.',
  locale: 'es_ES',
  // Imagen para compartir (1200×630) en public/; vacía hasta que exista.
  image: ''
}

// Perfiles públicos, ficha de Maps y enlace para reseñas. Solo añade destinos aprobados.
export const footer: {
  socials: Array<{ label: string, href: string }>
  maps?: string
  reviews?: string
  whatsapp?: string
  telegram?: string
  storePolicies?: Array<{ label: string, href: string }>
} = { socials: [] }

// Analítica (solo en producción): `ga4` con el ID de medición (G-…) y/o `custom` con el HTML
// de otro sistema para <head>. Vacío: sin analítica. GA4 solo mide en el dominio de `site` (astro.config.mjs),
// no en vistas previas; `domain` indica otros. `solea provision --agency` rellena `ga4`.
export const analytics: AnalyticsOptions = {}

// Titular de la web (aviso legal y privacidad). Completar antes de pasar al dominio propio.
export const legal = {
  owner: '',
  taxId: '',
  address: '',
  // Dirección pública aprobada, independiente del destinatario del formulario.
  email: ''
}

// Textos de la interfaz por idioma. Al añadir un idioma, añadir aquí su bloque.
export const ui = {
  es: { home: 'Inicio', blog: 'Blog', contact: 'Contacto', menu: 'Principal', skip: 'Saltar al contenido', legal: 'Aviso legal', privacy: 'Privacidad', maps: 'Abrir la ficha en Google Maps', reviews: 'Leer reseñas', whatsapp: 'Abrir WhatsApp', telegram: 'Abrir Telegram', newTab: 'se abre en otra pestaña' }
} as const

export type Lang = keyof typeof ui
export const t = (lang: string | undefined) => ui[(lang ?? 'es') as Lang] ?? ui.es
