// People and sessions of /admin/ without a GitHub account (migration 0014).
import { FormsError, sha256Hex } from '../forms/http.ts'
import type { Manifest } from '../types.ts'

// `editor`: the CMS and every panel, like someone with push access. `forms`: only what the forms
// receive, without deleting it.
export type Role = 'editor' | 'forms'
export const ROLES: readonly Role[] = ['editor', 'forms']
export interface Person { email: string, name: string, role: Role }

const SESSION_MS = 30 * 24 * 3600 * 1000
// Recognizable, so that it is never taken for a GitHub token nor sent there.
export const SESSION = /^solea_[A-Za-z0-9_-]{43}$/

export const accessEnabled = (manifest: Pick<Manifest, 'access'>): boolean => Boolean(manifest.access)

export function randomToken (bytes = 32): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Addresses are compared as the CLI stores them: trimmed and in lower case.
export const normalEmail = (email: unknown): string => typeof email === 'string' ? email.trim().toLowerCase() : ''

export async function findPerson (db: D1Database, email: string): Promise<Person | null> {
  return await db.prepare('SELECT email, name, role FROM admin_people WHERE email = ?').bind(email).first<Person>()
}

export async function openSession (db: D1Database, person: Person, now: number): Promise<string> {
  const token = `solea_${randomToken()}`
  await db.batch([
    db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').bind(now),
    db.prepare('INSERT INTO admin_sessions (hash, email, expires_at) VALUES (?, ?, ?)').bind(await sha256Hex(token), person.email, now + SESSION_MS)
  ])
  return token
}

export async function closeSession (db: D1Database, token: string): Promise<void> {
  if (SESSION.test(token)) await db.prepare('DELETE FROM admin_sessions WHERE hash = ?').bind(await sha256Hex(token)).run()
}

// The person behind a session, with the role they have now.
export async function sessionPerson (db: D1Database, token: string, now: number): Promise<Person> {
  const person = SESSION.test(token)
    ? await db.prepare('SELECT p.email, p.name, p.role FROM admin_sessions s JOIN admin_people p ON p.email = s.email WHERE s.hash = ? AND s.expires_at > ?').bind(await sha256Hex(token), now).first<Person>()
    : null
  if (!person) throw new FormsError('session_expired', 401)
  return person
}

const COMMITS_KEPT = 200

export async function recordCommit (db: D1Database, sha: string, person: Person, now: number): Promise<void> {
  await db.batch([
    db.prepare('INSERT INTO admin_commits (sha, email, name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(sha, person.email, person.name, now),
    db.prepare('DELETE FROM admin_commits WHERE sha NOT IN (SELECT sha FROM admin_commits ORDER BY created_at DESC LIMIT ?)').bind(COMMITS_KEPT)
  ])
}

export async function commitAuthor (db: D1Database, sha: string): Promise<Pick<Person, 'email' | 'name'> | null> {
  return await db.prepare('SELECT email, name FROM admin_commits WHERE sha = ?').bind(sha).first<Pick<Person, 'email' | 'name'>>()
}
