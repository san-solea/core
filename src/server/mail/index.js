// Site mail: one entry point for forms, commerce and later features. A caller
// resolves the account for its kind of mail into a frozen `authority`
// ({ provider, ref, account, fingerprint }) and sends with it; the authority is
// checked again right before every send.
//
// An authority may carry `fallbacks`: the frozen identities of the next
// accounts of its chain (mail/accounts.js). `send` moves to the next one when a
// provider proves nothing was sent (`retry` or `fatal`); an ambiguous answer
// never moves on, since the mail may already be out.
import { FormsError } from '../forms/http.js'
import { DeliveryError } from '../forms/providers/errors.js'
import { createGmailProvider } from '../forms/providers/gmail.js'
import { SECRETLESS, accountProvider, fallbackIds, loadAccount, loadRoutes, resolveAccountChain } from './accounts.js'
import { DRIVE_KIND } from './kinds.js'
import { CLOUDFLARE_BINDING, createCloudflareProvider } from './providers/cloudflare.js'
import { brevoAcceptsFiles, createBrevoProvider, createResendProvider, createSmtp2goProvider } from './providers/http.js'
import { createSmtpProvider } from './providers/smtp.js'

export { DRIVE_KIND, mailKinds, registerMailKind } from './kinds.js'
export { DeliveryError }

// Keys of an authority that name the account; the rest is the job content.
const IDENTITY = ['provider', 'ref', 'account', 'fingerprint', 'senderName']
const identity = authority => Object.fromEntries(IDENTITY.filter(key => authority[key] !== undefined).map(key => [key, authority[key]]))
const sameAuthority = (a, b) => ['provider', 'ref', 'account', 'fingerprint'].every(key => a[key] === b[key])

// The authority with its first fallback in place of the account. Null without one.
export function promote (authority, failure) {
  const [next, ...rest] = authority.fallbacks || []
  if (!next) return null
  const content = Object.fromEntries(Object.entries(authority).filter(([key]) => !IDENTITY.includes(key) && key !== 'fallbacks'))
  const failover = [...(authority.failover || []), { ref: authority.ref, ...(failure ? { error: String(failure).slice(0, 120) } : {}) }]
  return { ...content, ...next, ...(rest.length ? { fallbacks: rest } : {}), failover }
}

const holdProvider = {
  name: 'hold',
  async storeFiles () {
    throw new DeliveryError('delivery_disabled', 'hold')
  },
  async send () {
    throw new DeliveryError('delivery_disabled', 'hold')
  }
}

export function createMailer ({ fetch = (...args) => globalThis.fetch(...args), connect } = {}) {
  const gmail = createGmailProvider({ fetch })
  const providers = {
    hold: holdProvider,
    gmail,
    brevo: createBrevoProvider({ fetch }),
    smtp2go: createSmtp2goProvider({ fetch }),
    smtp: createSmtpProvider({ connect }),
    resend: createResendProvider({ fetch }),
    cloudflare: createCloudflareProvider()
  }

  // Authority of one account id. Throws FormsError('mail_account_missing', 503)
  // when no account has that id or its credential is unusable.
  async function authority (env, id) {
    const provider = await accountProvider(env, id)
    if (provider === 'gmail') {
      try {
        return await gmail.authority(env, { account: id })
      } catch {
        throw new FormsError('mail_account_missing', 503)
      }
    }
    const account = provider ? await loadAccount(env, id) : null
    if (!account || (!account.secret && !SECRETLESS.has(provider))) throw new FormsError('mail_account_missing', 503)
    if (provider === 'cloudflare' && typeof env[CLOUDFLARE_BINDING]?.send !== 'function') throw new FormsError('mail_account_missing', 503)
    return { provider, ref: id, account: account.sender, fingerprint: account.fingerprint, ...(account.senderName ? { senderName: account.senderName } : {}) }
  }

  // Authority for a kind of mail, or null when the project has no account for it.
  // `account`: an explicit choice (form.account); `fallback`: a feature variable.
  // The first usable account of the chain sends; the next ones ride along as
  // `fallbacks`. An explicit choice that is unusable throws (FormsError) when
  // nothing else can send, as before the chain existed.
  async function resolve (env, kind, options = {}) {
    const chain = await resolveAccountChain(env, kind, options)
    if (!chain.length) return null
    const usable = []
    let first
    for (const [index, choice] of chain.entries()) {
      try {
        usable.push(await authority(env, choice.id))
      } catch (error) {
        if (index === 0) first = error
      }
    }
    if (!usable.length) {
      if (first) throw first
      return null
    }
    const [primary, ...fallbacks] = usable
    return { ...primary, kind, ...(fallbacks.length ? { fallbacks: fallbacks.map(identity) } : {}) }
  }

  // Gmail account whose Drive stores files: the `drive` route, else `preferred`
  // when it is a Gmail authority, else, in projects with a fallback chain,
  // FORMS_GMAIL_DEFAULT when it is Gmail (the shared files account).
  // Null without one.
  async function driveAuthority (env, preferred, routes) {
    routes ||= await loadRoutes(env)
    if (routes[DRIVE_KIND]) {
      const drive = await authority(env, routes[DRIVE_KIND]).catch(() => null)
      if (drive?.provider === 'gmail') return drive
    }
    if (preferred?.provider === 'gmail') return { provider: 'gmail', ref: preferred.ref, account: preferred.account, fingerprint: preferred.fingerprint }
    if (env.FORMS_GMAIL_DEFAULT && fallbackIds(env).length && await accountProvider(env, env.FORMS_GMAIL_DEFAULT) === 'gmail') {
      const drive = await authority(env, env.FORMS_GMAIL_DEFAULT).catch(() => null)
      if (drive) return { provider: 'gmail', ref: drive.ref, account: drive.account, fingerprint: drive.fingerprint }
    }
    return null
  }

  async function sendOnce ({ env, authority, message, signal, beforeSend }) {
    const provider = providers[authority.provider]
    if (!provider) throw new DeliveryError('provider_unknown', 'fatal')
    const sender = authority.senderName ? { ...message, fromName: authority.senderName } : message
    return provider.send({ env, authority, message: sender, signal, beforeSend })
  }

  // A fallback must still be the account frozen at acceptance; Brevo is skipped
  // when it cannot carry the attachments.
  async function usable (env, candidate, message) {
    if (candidate.provider === 'brevo' && message.attachments?.length && !brevoAcceptsFiles(message.attachments)) return false
    const current = await authority(env, candidate.ref).catch(() => null)
    return Boolean(current && sameAuthority(candidate, current))
  }

  // Sends with the authority or, when it provably sent nothing, with the next
  // usable fallback. Returns the provider result and the authority that sent
  // (`authority`, with `failover` when it was not the first one).
  async function send ({ env, authority, message, signal, beforeSend = async () => {} }) {
    let current = authority
    for (;;) {
      try {
        const result = await sendOnce({ env, authority: current, message, signal, beforeSend })
        return current === authority ? result : { ...result, authority: current }
      } catch (error) {
        if (!(error instanceof DeliveryError) || !['retry', 'fatal'].includes(error.kind) || signal?.aborted) throw error
        let next = promote(current, error.code)
        while (next && !await usable(env, next, message)) next = promote(next, 'fallback_unusable')
        if (!next) throw error
        current = next
      }
    }
  }

  return { providers, gmail, authority, resolve, driveAuthority, send, sendOnce, promote, usable }
}
