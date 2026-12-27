// Files the CMS may write: the folders and files of `public/admin/config.yml`, worked out when the
// site is built. An editor must not be able to change the code, the workflows or that same
// configuration, which would amount to running anything on the site.
import type { AccessSpec } from '../types.ts'

// What Sveltia keeps for itself: entry templates and data about the media.
export const CMS_OWN = ['.sveltia/templates/', '.sveltia/media/']
// Code never goes in, not even in a folder of the CMS, unless it is the format of a collection.
const CODE = /\.(astro|[cm]?[jt]sx?|mdx|html?|xhtml|xht|shtml|php|wasm|sh|toml|ya?ml|lock)$/i

export function writable ({ paths, extensions }: Pick<AccessSpec, 'paths' | 'extensions'>, path: unknown): boolean {
  // eslint-disable-next-line no-control-regex
  if (typeof path !== 'string' || !path || path.length > 1024 || /[\\\u0000-\u001f\u007f]/.test(path)) return false
  if (path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) return false
  if (paths.some(allowed => !allowed.endsWith('/') && allowed === path)) return true
  if (/^(\.github|\.gitlab|public\/admin)\//i.test(path)) return false
  if (!paths.some(allowed => allowed.endsWith('/') && path.startsWith(allowed))) return false
  const extension = CODE.exec(path)?.[1]?.toLowerCase()
  return !extension || extensions.includes(extension)
}
