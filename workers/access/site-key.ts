// The key of a site (its secret CMS_TOKEN_KEY). It goes to standard output with no line break, to be
// piped into the site's secret: do not leave it on the screen.
//   SITE_KEYS_SECRET=… node workers/access/site-key.ts owner/repo [number] | wrangler secret put CMS_TOKEN_KEY --name <worker>
import { siteKey } from '../../src/server/access/broker.ts'
import { validRepo } from '../../src/server/access/token.ts'

const [repo, version = '1'] = process.argv.slice(2)
const secret = process.env.SITE_KEYS_SECRET ?? ''
if (!validRepo(repo) || !/^[1-9]\d*$/.test(version) || secret.length < 32) {
  console.error('Uso: SITE_KEYS_SECRET=<32 caracteres o más> node workers/access/site-key.ts organizacion/repositorio [número]')
  process.exit(1)
}
process.stdout.write(await siteKey(secret, repo, Number(version)))
