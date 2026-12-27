// Files the CMS may write: the folders and files of `public/admin/config.yml`, worked out when the
// site is built. An editor must not be able to change the code, the workflows or that same
// configuration, which would amount to running anything on the site.
import type { AccessSpec } from '../types.ts'

// What Sveltia keeps for itself: entry templates and data about the media.
export const CMS_OWN = ['.sveltia/templates/', '.sveltia/media/']
// Neither goes in, not even in a folder of the CMS: what runs when building or on the server, and
// what a browser runs when opened (an SVG or XML with a script would act as whoever is signed in).
const CODE = /\.(astro|[cm]?[jt]sx?|mdx|html?|xhtml|xht|shtml|php|wasm|sh|lock|svgz?|xml|xslt?|rdf)$/i
// Configuration formats: only where a collection keeps its entries in them.
const DATA = /\.(ya?ml|toml)$/i
export const DATA_FORMATS = ['yml', 'yaml', 'toml']
export const runsCode = (extension: string): boolean => CODE.test(`.${extension}`)

export function writable ({ paths, extensions }: Pick<AccessSpec, 'paths' | 'extensions'>, path: unknown): boolean {
  // eslint-disable-next-line no-control-regex
  if (typeof path !== 'string' || !path || path.length > 1024 || /[\\\u0000-\u001f\u007f]/.test(path)) return false
  if (path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) return false
  if (paths.some(allowed => !allowed.endsWith('/') && allowed === path)) return true
  if (/^(\.github|\.gitlab|public\/admin)\//i.test(path)) return false
  if (!paths.some(allowed => allowed.endsWith('/') && path.startsWith(allowed))) return false
  if (CODE.test(path)) return false
  const format = DATA.exec(path)?.[1]?.toLowerCase()
  return !format || extensions.includes(format)
}
