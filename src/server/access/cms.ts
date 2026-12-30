// /api/cms/*: the CMS talks to GitHub through the Worker. The browser only has a session of the
// site; the token that writes in the repository stays here (token.ts). It answers like
// GitHub's API, only for what Sveltia needs and only for the site's repository and branch.
import { adminRepo } from '../forms/admin.ts'
import { FormsError, jsonResponse, jsonTextResponse, sha256Hex } from '../forms/http.ts'
import { requireDatabase } from '../forms/store.ts'
import { operationOf } from './graphql.ts'
import { writable } from './paths.ts'
import { SESSION, recordCommit, sessionPerson } from './people.ts'
import { cmsToken, forgetToken } from './token.ts'
import type { Person } from './people.ts'
import type { Env, Fetch, Manifest, Now, WaitContext } from '../types.ts'

const API = 'https://api.github.com'
const TIMEOUT_MS = 30_000
// A 25 MB file (the template's limit), in Base64 and with its text around.
const BODY_MAX = 36 * 1024 * 1024
// Reading, below /repos/<repo>/: files, history and what has been published.
const READABLE = /^(git\/(blobs|trees|commits)\/[\w./%-]+|contents\/[^?#]+|commits(\/[\w./%-]+)?|branches(\/[\w./%-]+)?|compare\/[\w./%-]+|deployments(\/\d+\/statuses)?)$/
const ACCEPT = /^application\/(json|vnd\.github[\w.+-]*)$/

interface CmsRequest { request: Request, env: Env, ctx?: WaitContext | null, path: string, manifest: Manifest, fetch: Fetch, now: Now }
interface Upstream { method?: string, body?: string, accept?: string }

type Site = Pick<CmsRequest, 'env' | 'fetch' | 'now'> & { repo: string }

async function github ({ env, fetch, now, repo }: Site, path: string, { method = 'GET', body, accept = 'application/vnd.github+json' }: Upstream = {}): Promise<Response> {
  const token = await cmsToken(env, repo, fetch, now)
  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      method,
      body,
      headers: { authorization: `Bearer ${token}`, accept, 'user-agent': 'solea-cms', 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': 'application/json' } : {}) },
      // A redirect would leave the repository that was checked.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch {
    throw new FormsError('github_unavailable', 502)
  }
  // The site's token is what fails, not the person's session: with a 401 the CMS would sign them out.
  if (response.status === 401) {
    forgetToken(token)
    throw new FormsError('cms_token_invalid', 503)
  }
  if (response.status >= 300 && response.status < 400 && response.status !== 304) throw new FormsError('github_moved', 502)
  return response
}

function relay (response: Response): Response {
  const headers = new Headers({ 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" })
  for (const name of ['content-type', 'link', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset']) {
    const value = response.headers.get(name)
    if (value) headers.set(name, value)
  }
  return new Response(response.body, { status: response.status, headers })
}

async function profile (person: Person) {
  return {
    // A number, as in GitHub, that is always the same for the person.
    id: parseInt((await sha256Hex(person.email)).slice(0, 12), 16),
    login: person.email,
    name: person.name || person.email.split('@')[0],
    email: person.email,
    avatar_url: '',
    html_url: ''
  }
}

// Only what the CMS looks at: the full answer carries, for a private repository, a token to clone it.
async function repository (site: Site): Promise<Response> {
  const response = await github(site, `/repos/${site.repo}`)
  if (!response.ok) return relay(response)
  const data = await response.json<Record<string, any>>()
  const pick = Object.fromEntries(['id', 'node_id', 'name', 'full_name', 'private', 'visibility', 'fork', 'archived', 'default_branch', 'allow_forking', 'html_url'].map(key => [key, data[key]]))
  return jsonResponse({ ...pick, owner: { login: data.owner?.login, type: data.owner?.type }, permissions: { pull: true, push: true, admin: false } })
}

async function graphql ({ request, env, ctx, manifest, now }: CmsRequest, site: Site, person: Person): Promise<Response> {
  const { repo } = site
  if (Number(request.headers.get('content-length') ?? 0) > BODY_MAX) throw new FormsError('too_large', 413)
  const body = await request.json<{ query?: unknown, variables?: Record<string, any> }>().catch(() => null)
  const { query, variables } = body ?? {}
  const kind = typeof query === 'string' && variables && typeof variables === 'object' ? operationOf(query) : null
  if (!kind || !variables) throw new FormsError('cms_forbidden', 403)
  // Built again from what was checked: GitHub could read a repeated key in another way.
  const send = (values: unknown) => github(site, '/graphql', { method: 'POST', body: JSON.stringify({ query, variables: values }) })
  if (kind === 'query') {
    if (`${variables.owner}/${variables.repo}`.toLowerCase() !== repo.toLowerCase()) throw new FormsError('cms_forbidden', 403)
    return relay(await send(variables))
  }
  const access = manifest.access!
  const { branch, expectedHeadOid, fileChanges, message } = variables.input ?? {}
  if (String(branch?.repositoryNameWithOwner).toLowerCase() !== repo.toLowerCase() || branch.branchName !== access.branch || branch.id !== undefined || typeof expectedHeadOid !== 'string') throw new FormsError('cms_forbidden', 403)
  const additions: Array<{ path: unknown, contents: unknown }> = fileChanges?.additions ?? []
  const deletions: Array<{ path: unknown }> = fileChanges?.deletions ?? []
  if (!Array.isArray(additions) || !Array.isArray(deletions)) throw new FormsError('cms_forbidden', 403)
  const refused = [...additions, ...deletions].find(file => !writable(access, file?.path))
  if (refused) {
    console.warn('cms_path_forbidden', String(refused.path).slice(0, 200))
    throw new FormsError('cms_path_forbidden', 403)
  }
  const response = await send({
    input: {
      branch: { repositoryNameWithOwner: repo, branchName: access.branch },
      expectedHeadOid,
      fileChanges: { additions: additions.map(({ path, contents }) => ({ path, contents })), deletions: deletions.map(({ path }) => ({ path })) },
      message: { headline: String(message?.headline ?? ''), ...(message?.body ? { body: String(message.body) } : {}) }
    }
  })
  const text = await response.text()
  const sha = /"oid"\s*:\s*"([0-9a-f]{40,64})"/.exec(text)?.[1]
  if (response.ok && sha) {
    const work = recordCommit(requireDatabase(env), sha, person, now()).catch(error => { console.error('cms_commit_error', String(error?.message).slice(0, 200)) })
    if (ctx?.waitUntil) ctx.waitUntil(work)
    else await work
  }
  return jsonTextResponse(text, response.status)
}

export async function cmsRoute (input: CmsRequest): Promise<Response> {
  const { request, env, path, manifest, fetch, now } = input
  // Without folders to write there is nothing to edit: the repository stays closed.
  if (!manifest.access?.paths.length) throw new FormsError('not_found', 404)
  const token = /^(?:token|bearer)\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
  if (!SESSION.test(token)) throw new FormsError('unauthorized', 401)
  const person = await sessionPerson(requireDatabase(env), token, now())
  if (person.role !== 'editor') throw new FormsError('forbidden', 403)
  const repo = adminRepo(env, manifest)
  if (!repo) throw new FormsError('admin_repo_unset', 503)
  const { method } = request
  const site: Site = { env, fetch, now, repo }

  // Sveltia adds `/api/v3` and `/api/graphql` to a server that is not github.com.
  if (path === 'api/graphql' && method === 'POST') return await graphql(input, site, person)
  if (!path.startsWith('api/v3/')) throw new FormsError('not_found', 404)
  const rest = path.slice('api/v3/'.length)
  if (rest === 'user' && method === 'GET') return jsonResponse(await profile(person))
  const base = `repos/${repo}`
  if (rest.toLowerCase() !== base.toLowerCase() && !rest.toLowerCase().startsWith(`${base.toLowerCase()}/`)) throw new FormsError('cms_forbidden', 403)
  const inside = rest.slice(base.length + 1)
  if (method === 'GET' && !inside) return await repository(site)
  // «Publicar cambios».
  if (method === 'POST' && inside === 'dispatches') {
    return relay(await github(site, `/${base}/dispatches`, { method: 'POST', body: JSON.stringify({ event_type: 'sveltia-cms-publish', client_payload: { branch: manifest.access.branch } }) }))
  }
  if (method !== 'GET' || !READABLE.test(inside) || /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(inside)) throw new FormsError('cms_forbidden', 403)
  const accept = request.headers.get('accept') ?? ''
  return relay(await github(site, `/${base}/${inside}${new URL(request.url).search}`, ACCEPT.test(accept) ? { accept } : {}))
}
