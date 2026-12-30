// The site is built with what is to be seen at that moment. When the next date of its content
// arrives, the cron of this Worker asks GitHub for another publication, the same as the button
// «Publicar cambios». The new version brings its own dates, so nothing has to be crossed out: as long
// as this Worker is still the one that runs, the change is not on the site and it asks again.
import { cmsToken, forgetToken } from '../access/token.ts'
import { adminRepo } from '../forms/admin.ts'
import { FormsError } from '../forms/http.ts'
import { escapeHtml } from '../forms/render.ts'
import { recipients, siteOf } from './notice.ts'
import { PUBLISH_EVENT } from './status.ts'
import type { NoticeContext } from './notice.ts'
import type { Fetch, SchedulePlan } from '../types.ts'

const MINUTE = 60_000
// After each attempt: a publication takes up to 10 minutes. Then once a day, for good: GitHub
// gives new minutes every month, and what had to be taken down is still there.
const WAITS = [15, 45, 180, 720, 1440]
const WAIT = `(CASE attempts ${WAITS.slice(0, -1).map((minutes, index) => `WHEN ${index + 1} THEN ${minutes * MINUTE}`).join(' ')} ELSE ${WAITS.at(-1)! * MINUTE} END)`
// Crons do not start on the dot.
const SLACK = MINUTE
const KEEP_MS = 90 * 24 * 60 * MINUTE

const REASONS: Array<[RegExp, string]> = [
  [/^cms_token/, 'la web no tiene permiso para pedir publicaciones a GitHub, o el que tiene ya no vale (CMS_TOKEN_URL y CMS_TOKEN_KEY, o CMS_GITHUB_TOKEN)'],
  [/^github_(401|403|404)$/, 'GitHub rechaza la petición: el permiso no alcanza este repositorio'],
  [/^admin_repo_unset$/, 'falta `repo` en src/forms.ts'],
  [/./, 'GitHub no responde']
]

// Latest instant that has arrived and is not in this version of the site.
export const dueOf = (plan: SchedulePlan, now: number): number | undefined => plan.changes.filter(at => at <= now).at(-1)

export function lateMessage (site: string, repo: string, plan: SchedulePlan, now: number, error: string, told = 0): { subject: string, text: string, html: string } {
  const e = escapeHtml
  const date = new Intl.DateTimeFormat('es', { timeZone: plan.timeZone, dateStyle: 'long', timeStyle: 'short' })
  const arrived = (at?: number): at is number => at !== undefined && at > Math.max(plan.built, told) && at <= now
  const list = plan.items.flatMap(({ kind, title, publish, retire }) => {
    const name = `${kind ? `${kind} ` : ''}«${title}»`
    return [...(arrived(publish) ? [`${name}: tenía que publicarse el ${date.format(publish)}`] : []), ...(arrived(retire) ? [`${name}: tenía que retirarse el ${date.format(retire)}`] : [])]
  })
  const why = error ? `Motivo: ${REASONS.find(([pattern]) => pattern.test(error))![1]} (${error}).` : 'Se ha pedido la publicación a GitHub y no ha terminado. Puede faltar deploy.yml, estar apagado Actions o haberse agotado sus minutos.'
  const end = 'La web lo sigue intentando sola, cada vez más espaciado y luego una vez al día. Cuando esté arreglado, puedes adelantarlo con «Publicar cambios» en el CMS.'
  const actions = `https://github.com/${repo}/actions`
  return {
    subject: `No ha salido a su hora una publicación programada en ${site}`,
    text: `${list.map(line => `- ${line}`).join('\n')}\n\n${why}\n\n${end}\n\nEjecuciones: ${actions}\n`,
    html: `<ul>${list.map(line => `<li>${e(line)}</li>`).join('')}</ul><p>${e(why)}</p><p>${e(end)}</p><p>Ejecuciones: <a href="${e(actions)}">${e(actions)}</a></p>`
  }
}

async function ask (repo: string, due: number, { env, fetch, now }: Pick<ScheduleContext, 'env' | 'fetch' | 'now'>): Promise<string> {
  try {
    if (!repo) return 'admin_repo_unset'
    const token = await cmsToken(env, repo, fetch, now)
    const response = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'solea-publish', 'x-github-api-version': '2022-11-28' },
      body: JSON.stringify({ event_type: PUBLISH_EVENT, client_payload: { scheduled: new Date(due).toISOString() } }),
      signal: AbortSignal.timeout(15_000)
    })
    await response.body?.cancel()
    if (response.status === 401) forgetToken(token)
    return response.ok ? '' : `github_${response.status}`
  } catch (error) {
    return error instanceof FormsError ? error.code : 'github_unavailable'
  }
}

interface ScheduleContext extends NoticeContext { fetch: Fetch }

export async function runSchedule ({ env, db, manifest, mailer, fetch, now }: ScheduleContext): Promise<void> {
  const plan = manifest.schedule
  const due = plan && dueOf(plan, now())
  if (!plan || due === undefined) return
  // Claimed before asking: two crons at once ask only once.
  const row = await db.prepare(`INSERT INTO publish_schedule (due, attempts, tried_at) VALUES (?1, 1, ?2)
    ON CONFLICT (due) DO UPDATE SET attempts = attempts + 1, tried_at = excluded.tried_at WHERE tried_at <= ?2 - ${WAIT} + ${SLACK}
    RETURNING attempts, error, noticed`).bind(due, now()).first<{ attempts: number, error: string, noticed: number }>()
  if (!row) return
  if (row.attempts === 1) await db.prepare('DELETE FROM publish_schedule WHERE due < ?1 AND due <> ?2').bind(now() - KEEP_MS, due).run()
  const repo = adminRepo(env, manifest)
  const error = await ask(repo, due, { env, fetch, now })
  await db.prepare('UPDATE publish_schedule SET error = ?2 WHERE due = ?1').bind(due, error).run()
  console.log('publish_scheduled', new Date(due).toISOString(), row.attempts, error || 'asked')

  // Something passing mends itself: it is told at the second refusal, or an hour later if it was
  // accepted and nothing came of it. A build that fails says so by itself (notice.ts).
  if (row.noticed || !(row.attempts >= 3 || (row.attempts === 2 && row.error && error))) return
  // A developer's push that fails is told to nobody (`notice` empty): it does not count.
  if (!error && await db.prepare("SELECT 1 FROM publish_runs WHERE state = 'failed' AND notice IS NOT NULL AND updated_at >= ?").bind(due).first()) return
  const to = recipients(manifest, { fault: 'system', email: '' })
  const authority = to.length ? await mailer.resolve(env, 'publish.notice') : null
  if (!authority) return
  const site = siteOf(env, manifest)
  const told = (await db.prepare('SELECT MAX(due) AS due FROM publish_schedule WHERE noticed = 1 AND due < ?').bind(due).first<{ due: number | null }>())?.due ?? 0
  await mailer.send({ env, authority, signal: AbortSignal.timeout(20_000), message: { ...lateMessage(site, repo, plan, now(), error, told), fromName: env.FORMS_SENDER_NAME || site, to, messageId: `schedule.${due}` } })
  await db.prepare('UPDATE publish_schedule SET noticed = 1 WHERE due = ?').bind(due).run()
}
