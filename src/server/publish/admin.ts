// /api/publish/*: what the notice in /admin/ reads and the bell the CI rings.
import { adminRepo, authorize, isEditor } from '../forms/admin.ts'
import { cmsToken } from '../access/token.ts'
import { FormsError, jsonResponse } from '../forms/http.ts'
import { requireDatabase } from '../forms/store.ts'
import { recipients, sendNotices } from './notice.ts'
import type { NoticeContext } from './notice.ts'
import { evidence, publishStatus } from './status.ts'
import { latestRuns, recordFound } from './store.ts'
import type { Fetch, WaitContext } from '../types.ts'

interface RouteContext extends Omit<NoticeContext, 'db'> {
  request: Request
  ctx?: WaitContext | null
  path: string
  fetch: Fetch
}

export async function publishRoute ({ request, env, ctx, path, manifest, mailer, fetch, now }: RouteContext): Promise<Response> {
  // No session: it carries nothing and answers nothing. It only sends what the CI left in the D1,
  // each notice once, so calling it again does nothing.
  if (path === 'notify') {
    if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'POST' })
    const work = sendNotices({ env, db: requireDatabase(env), manifest, mailer, now }).catch(error => { console.error('publish_notice_error', error?.name, String(error?.message).slice(0, 200)) })
    if (ctx?.waitUntil) ctx.waitUntil(work)
    else await work
    return jsonResponse({ ok: true }, 202)
  }
  if (path !== 'admin/status') throw new FormsError('not_found', 404)
  // Same people as the other panels.
  const actor = await authorize(request, env, { manifest, fetch, now })
  if (!isEditor(actor)) throw new FormsError('forbidden', 403)
  if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed' }, 405, { allow: 'GET' })
  const db = requireDatabase(env)
  // GitHub only knows the person's token if they came in with it.
  const repo = adminRepo(env, manifest)!
  const credential = actor === 'github' ? request.headers.get('authorization')!.split(/\s+/)[1]! : await cmsToken(env, repo, fetch, now).catch(() => '')
  const [rows, found] = await Promise.all([latestRuns(db), evidence(manifest, repo, credential, fetch)])
  const { record, ...status } = publishStatus(rows, found, now())
  if (record) {
    await recordFound(db, { sha: record.sha, state: 'failed', fault: 'system', cms: 1, author: record.author, email: record.email, issues: '[]', stage: 'execution', detail: '', updated_at: now() })
    const work = sendNotices({ env, db, manifest, mailer, now }).catch(error => { console.error('publish_notice_error', error?.name, String(error?.message).slice(0, 200)) })
    if (ctx?.waitUntil) ctx.waitUntil(work)
    else await work
  }
  const row = rows.find(item => item.sha === status.sha)
  const plan = manifest.schedule
  const deployed = plan?.source ? found?.commits.findIndex(commit => commit.sha === plan.source) ?? -1 : -1
  return jsonResponse({
    ...status,
    ...(plan ? { schedule: {
      built: plan.built, timeZone: plan.timeZone, items: plan.items,
      ...(plan.source ? { included: deployed < 0 ? [plan.source] : found!.commits.slice(deployed).map(commit => commit.sha) } : {})
    } } : {}),
    // To whom it was said, only if it was: the person decides whether to call someone.
    ...(status.fault === 'system' || status.mirror ? { notified: row?.notice === 'sent' && row.notice_fault === 'system' ? row.notice_to : null, maintenance: recipients(manifest, { fault: 'system', email: '' }) } : {})
  })
}
