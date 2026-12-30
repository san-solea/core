import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { extname, resolve, sep } from 'node:path'
import { parse } from 'yaml'

// What /admin/ is on this site, worked out from its files when it is built: whether there is
// content to edit and whose logo it shows. Never Sveltia's: without one of the site, none.
export interface Panel {
  // Someone has something to edit: the CMS opens. Otherwise /admin/ only has the project's panels.
  editing: boolean
  // Saving does not publish (`skip_ci`): the help says how it is done.
  manual: boolean
  // Saving makes a draft for someone to review (`editorial_workflow`).
  workflow: boolean
  // Entries come out or are taken down by date (`schedule`).
  dates?: boolean
  // Where to sign in with GitHub when the CMS is not there to do it; empty, nowhere.
  github: string
  // Browser tab and top left corner. Empty: none.
  icon: string
  // Sign-in page, where it is large. Empty: none.
  login: string
  // Colour behind the sign-in logo when it could not be told from a light or a dark page.
  plate: string
  // `logo` is in config.yml: the CMS already has it.
  configured: boolean
  // `app_title` of config.yml, or empty.
  title: string
}

type Node = Record<string, any>
const TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
// Below this, an image looks blurred on the sign-in page.
const LARGE = 128
const LIGHT = '#ffffff'
const DARK = '#171a1c'

// Null: there is a file and it cannot be read; the CMS says what is wrong with it.
export function configOf (publicDir: string): Node | null {
  const file = resolve(publicDir, 'admin/config.yml')
  if (!existsSync(file)) return {}
  try { return (parse(readFileSync(file, 'utf8')) as Node | null) ?? {} } catch { return null }
}

export function editable (config: Node | null): boolean {
  if (!config) return true
  return [config.collections, config.singletons].some(list => Array.isArray(list) && list.some(item => item && !(typeof item === 'object' && 'divider' in item)))
}

// Same default as Sveltia, without the last slash some projects write.
function githubOf (backend: Node | undefined): string {
  if (backend?.name !== 'github' || typeof backend.base_url !== 'string') return ''
  try {
    const url = new URL(`${backend.base_url.replace(/\/+$/, '')}/${String(backend.auth_endpoint ?? 'auth').replace(/^\/+/, '')}`)
    if (url.protocol !== 'https:') return ''
    url.searchParams.set('scope', `${backend.auth_scope ?? 'repo'},user`)
    return url.href
  } catch {
    return ''
  }
}

// Large enough for the sign-in page. Unknown formats count as small.
function large (file: string): boolean {
  const type = extname(file).toLowerCase()
  if (type === '.svg') return true
  if (type === '.webp' || type === '.jpg' || type === '.jpeg') return true
  if (type !== '.png') return false
  const bytes = readFileSync(file)
  return bytes.length > 24 && Math.max(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) >= LARGE
}

const channel = (value: number) => value <= 10.31 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4
const luminance = (red: number, green: number, blue: number) => 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
const PAGES = [LIGHT, DARK].map(colour => luminance(...[1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16)) as [number, number, number]))

// RGBA pixels of a logo → the colour to put behind it, or '' if it is seen on a light page and on
// a dark one. It is seen when a fifth of what it paints stands out: a dark square with a white
// letter does on both.
export function plateFor (pixels: Uint8Array): string {
  const seen = [0, 0]
  let painted = 0
  for (let at = 0; at + 3 < pixels.length; at += 4) {
    if (pixels[at + 3]! < 128) continue
    painted++
    const own = luminance(pixels[at]!, pixels[at + 1]!, pixels[at + 2]!)
    PAGES.forEach((page, index) => { if ((Math.max(own, page) + 0.05) / (Math.min(own, page) + 0.05) >= 1.8) seen[index]!++ })
  }
  const [light, dark] = seen.map(count => !painted || count >= painted / 5)
  return light === dark ? '' : dark ? DARK : LIGHT
}

type Sharp = (input: Uint8Array, options?: { density?: number }) => { resize: (width: number, height: number, options: { fit: string, background: string }) => { ensureAlpha: () => { raw: () => { toBuffer: () => Promise<Uint8Array> } }, png: () => { toBuffer: () => Promise<Uint8Array> } } }

// The one Astro brings to compile the images. Without it the logo is used as it is.
async function sharpOf (root: string): Promise<Sharp | null> {
  try {
    const astro = createRequire(resolve(root, 'package.json')).resolve('astro/package.json')
    return ((await import(createRequire(astro).resolve('sharp'))) as { default: Sharp }).default
  } catch {
    return null
  }
}

async function plateOf (file: string, sharp: Sharp | null): Promise<string> {
  const bytes = readFileSync(file)
  // It already changes with the theme.
  if (!sharp || (extname(file).toLowerCase() === '.svg' && bytes.includes('prefers-color-scheme'))) return ''
  try {
    return plateFor(await sharp(bytes).resize(48, 48, { fit: 'inside', background: '#0000' }).ensureAlpha().raw().toBuffer())
  } catch {
    return ''
  }
}

// The CMS and the browser tab only take an image: the plate goes inside it.
async function onPlate (file: string, plate: string, sharp: Sharp): Promise<string> {
  let bytes: Uint8Array = readFileSync(file)
  let type = TYPES[extname(file).toLowerCase()]
  if (type !== 'image/svg+xml' || bytes.length > 50_000) {
    bytes = await sharp(bytes).resize(256, 256, { fit: 'contain', background: '#0000' }).png().toBuffer()
    type = 'image/png'
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="${plate}"/><image x="8" y="8" width="48" height="48" href="data:${type};base64,${Buffer.from(bytes).toString('base64')}"/></svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}

export async function panelOf (root: string, publicDir = resolve(root, 'public')): Promise<{ panel: Panel, notices: string[] }> {
  const notices: string[] = []
  const config = configOf(publicDir)
  const editing = editable(config)
  const own: unknown = config?.logo?.src ?? config?.logo_url
  const configured = typeof own === 'string' && own !== ''
  const file = (path: string) => resolve(publicDir, path.replace(/^\/+/, ''))
  const first = (paths: string[], test: (path: string) => boolean = () => true) => paths.find(path => existsSync(file(path)) && test(path)) ?? ''
  const site = ['/admin/icon.svg', '/admin/icon.png', '/favicon.svg', '/favicon.png', '/apple-touch-icon.png', '/favicon.ico']
  // Only what is already public: a logo can end up inside a page.
  const found = (path: string) => file(path).startsWith(publicDir.replace(/[\\/]+$/, '') + sep) && existsSync(file(path))
  if (configured && own.startsWith('/') && !found(own)) notices.push(`el logo del panel (\`logo\` en public/admin/config.yml) no existe: public${own}`)
  // One of another server is only for the CMS: the policy of the panels keeps them to this site.
  const local = configured && own.startsWith('/') && found(own)
  const icon = local ? own : first(site)
  const login = first(['/admin/logo.svg', '/admin/logo.png', '/admin/logo.webp']) || (local && large(file(own)) ? own : first(site, path => large(file(path))))
  const base = { editing, manual: config?.backend?.skip_ci === true || config?.backend?.automatic_deployments === false, workflow: config?.publish_mode === 'editorial_workflow' || config?.publish_mode?.type === 'editorial_workflow', github: githubOf(config?.backend), configured, title: typeof config?.app_title === 'string' ? config.app_title : '' }
  if (!icon && !configured) notices.push('el panel no tiene logo y no enseña ninguno: guarda el favicon del sitio en public/favicon.svg, o uno solo para el panel en public/admin/icon.svg')
  else if (icon && !login) notices.push(`public${icon} es pequeño para la pantalla de entrada, que sale sin logo: añade public/favicon.svg o public/admin/logo.svg`)

  const sharp = await sharpOf(root)
  const plate = login ? await plateOf(file(login), sharp) : ''
  const behind = icon ? (icon === login ? plate : await plateOf(file(icon), sharp)) : ''
  for (const [path, colour] of new Map([[icon, behind], [login, plate]])) {
    if (colour) notices.push(`public${path} no se distingue sobre fondo ${colour === LIGHT ? 'oscuro' : 'claro'}: en el panel va sobre una placa ${colour === LIGHT ? 'clara' : 'oscura'}. Para evitarla, usa en public/admin/${path === icon ? 'icon' : 'logo'}.svg una versión que se vea en los dos`)
  }
  return { panel: { ...base, icon: behind ? await onPlate(file(icon), behind, sharp!) : icon, login, plate }, notices }
}
