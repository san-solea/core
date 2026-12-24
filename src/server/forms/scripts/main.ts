import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Whether this module is the script Node was asked to run. Node resolves
// symbolic links before loading it (pnpm's node_modules is made of them), so
// `argv[1]` has to be resolved too: compared as typed, the script did nothing.
export function isMain (url: string, script = process.argv[1]): boolean {
  if (!script) return false
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(url))
  } catch {
    return false
  }
}
