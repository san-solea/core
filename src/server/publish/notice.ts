// Mail of a publication that failed: one per commit. What the person can fix goes to whoever
// saved the change; the rest, to whoever maintains the site.
import { commitAuthor } from '../access/people.ts'
import { DeliveryError } from '../mail/index.ts'
import { escapeHtml } from '../forms/render.ts'
import { validAddress } from '../forms/mime.ts'
import { parseIssues } from './status.ts'
import type { Mailer } from '../mail/index.ts'
import type { Env, Manifest, Now } from '../types.ts'
import type { PublishIssue, RunRow } from './store.ts'

// Half an hour after the first attempt, then double each time: a day and a half, to outlive a daily limit.
const ATTEMPTS = 7
const DUE = `notice = 'pending' AND (notice_attempts = 0 OR notice_at <= ?1 - 1800000 * (1 << (notice_attempts - 1)))`
const STUCK_MS = 10 * 60_000
const PER_CALL = 3

// Addresses that nobody reads: GitHub's private ones and those of bots.
const usable = (email: string): boolean => validAddress(email) && !/(^|[.+_-])(no-?reply|do-?not-?reply)([.+_-]|@)|@(.+\.)?noreply\.github\.com$|\[bot\]|\.local$/i.test(email)

const siteAddress = (manifest: Manifest): string[] => manifest.publish?.notify?.length ? manifest.publish.notify : Object.values(manifest.specs)[0]?.to ?? []

export function recipients (manifest: Manifest, run: Pick<RunRow, 'fault' | 'email'>): string[] {
  const own = siteAddress(manifest)
  if (run.fault !== 'content') return manifest.publish?.maintenance?.length ? manifest.publish.maintenance : own
  return usable(run.email) ? [run.email.toLowerCase()] : own
}

export const siteOf = (env: Env, manifest: Manifest): string => env.FORMS_SITE || manifest.site
export const entryPath = (issue: PublishIssue): string => issue.collection && issue.id
  ? `/admin/#/collections/${encodeURIComponent(issue.collection)}/entries/${issue.id.split('/').map(encodeURIComponent).join('/')}`
  : '/admin/'
const where = (issue: PublishIssue): string => issue.entry ? `${issue.kind ? `${issue.kind} ` : ''}«${issue.entry}»${issue.field ? `, campo «${issue.field}»` : ''}` : `Página ${issue.page ?? ''}`

const STAGES: Record<string, string> = {
  check: 'comprobación de tipos',
  build: 'compilación',
  migrate: 'migraciones de la D1',
  deploy: 'despliegue en Cloudflare',
  workflow: 'instalación u otro paso del workflow',
  execution: 'GitHub Actions terminó sin publicar ni dejar el motivo (¿minutos agotados?)',
  mirror: 'espejo de Netlify',
  copy: 'copia en GitLab'
}

export function noticeMessage (site: string, repo: string, run: Pick<RunRow, 'sha' | 'state' | 'fault' | 'author' | 'email' | 'issues' | 'stage' | 'detail'>, direct = usable(run.email)): { subject: string, text: string, html: string } {
  const e = escapeHtml
  if (run.fault === 'content') {
    const issues = parseIssues(run.issues).filter(issue => issue.level === 'error')
    // The site's own address may be someone else's than who saved it.
    const intro = `${direct ? `Has guardado un cambio en ${site}` : `Se ha guardado un cambio en el panel de ${site}${run.author ? ` (${run.author})` : ''}`}, pero la web no se ha podido publicar. Lo escrito está guardado y la web sigue como estaba.`
    const end = 'Cuando esté corregido, pulsa «Guardar y publicar». Volver a guardar sin corregirlo no sirve.'
    const link = (issue: PublishIssue) => `https://${site}${entryPath(issue)}`
    return {
      subject: direct ? `Tu cambio en ${site} no se ha publicado` : `Un cambio en ${site} no se ha publicado`,
      text: `${intro}\n\nQué hay que corregir:\n\n${issues.map((issue, index) => `${index + 1}. ${where(issue)}\n   ${issue.text} ${issue.fix}\n   ${link(issue)}`).join('\n\n')}\n\n${end}\n`,
      html: `<p>${e(intro)}</p><h2>Qué hay que corregir</h2><ol>${issues.map(issue => `<li><strong>${e(where(issue))}</strong><br>${e(issue.text)} ${e(issue.fix)}<br><a href="${e(link(issue))}">${issue.entry ? 'Abrir en el panel' : 'Abrir el panel'}</a></li>`).join('')}</ol><p>${e(end)}</p>`
    }
  }
  const actions = `https://github.com/${repo}/actions`
  const published = run.state === 'published'
  const intro = published
    ? `${site} se ha publicado, pero ha fallado un paso posterior.${run.stage === 'mirror' ? ' Quien entre por Netlify sigue viendo la versión anterior.' : run.stage === 'forms' ? ' Revisa la ruta de formularios del dominio público.' : ''}`
    : `Un cambio guardado en el CMS de ${site} no se ha publicado, y no es por lo que ha escrito quien lo guardó. La web sigue como estaba.`
  const facts: Array<[string, string]> = [['Autor del cambio', run.author || '(sin nombre)'], ['Commit', run.sha], ['Falló', STAGES[run.stage] ?? run.stage]]
  const end = published ? 'Al arreglarlo, repite la ejecución en GitHub.' : 'Al arreglarlo, publica de nuevo desde el CMS («Publicar cambios») o repite la ejecución en GitHub. A quien edita ya se le dice que no hace falta que vuelva a guardar.'
  return {
    subject: published ? `Publicado con un fallo: ${STAGES[run.stage] ?? run.stage} de ${site}` : `No se ha podido publicar un cambio en ${site}`,
    text: `${intro}\n\n${facts.map(([name, value]) => `- ${name}: ${value}`).join('\n')}\n- Registro: ${actions}\n\n${end}\n${run.detail ? `\nFinal del registro:\n\n${run.detail}\n` : ''}`,
    html: `<p>${e(intro)}</p><ul>${facts.map(([name, value]) => `<li>${e(name)}: ${e(value)}</li>`).join('')}<li>Registro: <a href="${e(actions)}">${e(actions)}</a></li></ul><p>${e(end)}</p>${run.detail ? `<h2>Final del registro</h2><pre>${e(run.detail)}</pre>` : ''}`
  }
}

export interface NoticeContext {
  env: Env
  db: D1Database
  manifest: Manifest
  mailer: Mailer
  now: Now
}

// Sends what is waiting. A notice is claimed before sending it: two calls at once, or one cut
// halfway, never send it twice.
export async function sendNotices ({ env, db, manifest, mailer, now }: NoticeContext): Promise<number> {
  // Cut while sending: it may have gone out, so it is not sent again.
  await db.prepare("UPDATE publish_runs SET notice = 'failed' WHERE notice = 'sending' AND notice_at < ?").bind(now() - STUCK_MS).run()
  const waiting = (await db.prepare(`SELECT sha FROM publish_runs WHERE ${DUE} ORDER BY updated_at DESC LIMIT ?2`).bind(now(), PER_CALL).all<{ sha: string }>()).results
  let sent = 0
  for (const { sha } of waiting) {
    const run = await db.prepare(`UPDATE publish_runs SET notice = 'sending', notice_fault = fault, notice_at = ?1, notice_attempts = notice_attempts + 1
      WHERE sha = ?2 AND ${DUE} AND fault IS NOT NULL RETURNING *`).bind(now(), sha).first<RunRow>()
    if (!run) continue
    // Saved without a GitHub account: the commit belongs to the site's token, not to who wrote it.
    const saved = await commitAuthor(db, sha).catch(() => null)
    if (saved) Object.assign(run, { email: saved.email, author: saved.name || saved.email })
    let to = recipients(manifest, run)
    const finish = (state: 'pending' | 'sent' | 'failed') => db.prepare("UPDATE publish_runs SET notice = ?2, notice_to = ?3, notice_at = ?4 WHERE sha = ?1 AND notice = 'sending'").bind(sha, state, to.join(', '), now()).run()
    const again = run.notice_attempts < ATTEMPTS ? 'pending' as const : 'failed' as const
    try {
      const authority = to.length ? await mailer.resolve(env, 'publish.notice') : null
      if (!authority) {
        // Without an account there is nobody to send it: the notice in /admin/ still says it.
        await finish(again)
        continue
      }
      const site = siteOf(env, manifest)
      const deliver = async () => await mailer.send({
        env,
        authority,
        signal: AbortSignal.timeout(20_000),
        // The end of the log, only to `maintenance`: any other address may be the client's.
        message: { ...noticeMessage(site, env.FORMS_ADMIN_REPO || manifest.repo || '', { ...run, detail: to === manifest.publish?.maintenance ? run.detail : '' }, to[0] === run.email.toLowerCase()), fromName: env.FORMS_SENDER_NAME || site, to, messageId: `publish.${sha}.${run.fault}` }
      })
      try {
        await deliver()
      } catch (error) {
        // Some accounts only write to addresses verified beforehand (Cloudflare without a paid
        // plan): the site's own one, that of its forms, does receive.
        const own = siteAddress(manifest)
        if (!(error instanceof DeliveryError) || error.kind !== 'fatal' || !own.length || own.join() === to.join()) throw error
        to = own
        await deliver()
      }
      await finish('sent')
      sent++
    } catch (error) {
      // Only what surely did not go out is tried again.
      const retry = !(error instanceof DeliveryError) || ['retry', 'hold'].includes(error.kind)
      console.error('publish_notice_failed', String((error as { code?: unknown }).code ?? (error as Error).name).slice(0, 120))
      await finish(retry ? again : 'failed')
    }
  }
  return sent
}
