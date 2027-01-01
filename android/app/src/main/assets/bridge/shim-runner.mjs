/**
 * Standalone WorkBuddy shim runner (no DSH required).
 *
 * - Serves an OpenAI-compatible endpoint on 127.0.0.1 (default port 39319)
 *   backed by the WorkBuddy gateway, for every signed-in edition.
 * - Serves a local admin page on 127.0.0.1 (default port 39320):
 *   accounts, credits, account switching, model catalog, daily check-in.
 * - Wires the daily check-in scheduler (opt-in, per edition).
 * - Writes connect info (baseUrl + bearer token) to
 *   <DSH_WORKBUDDY_DATA_DIR>/workbuddy-shim.json for Hermes.
 *
 * Usage:  node shim-runner.mjs            (CN edition)
 *         node shim-runner.mjs global     (also serve the international edition)
 * Env:    DSH_WORKBUDDY_DATA_DIR              account store root (required)
 *         DSH_WORKBUDDY_CONNECT_PORT          CN OpenAI port (default 39319)
 *         DSH_WORKBUDDY_GLOBAL_CONNECT_PORT   global OpenAI port (default 39321)
 *         DSH_WORKBUDDY_SHARED_SECRET         stable loopback bearer token
 *         WB_ADMIN_PORT                       admin port (default 39320)
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, writeFileSync, appendFileSync, mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { WorkBuddyCredentialStore, readJsonFile, writeJsonAtomic, parseWorkBuddyAuth, realmOf } from './lib/auth.js'
import { credentialIsExpired, uidHashOf } from './lib/accounts.js'
import { expiringSoonCredits, rankAccounts } from './lib/account-pool.js'
import {
  WorkBuddyUpstreamClient,
  prepareChatBody,
  prepareInternationalChatBody,
} from './lib/upstream.js'
import { WorkBuddyCatalog, fallbackFor } from './lib/catalog.js'
import { createWorkBuddyShim } from './lib/shim.js'
import { WORKBUDDY_VARIANTS } from './lib/variants.js'
import { CheckInScheduler, createCheckInStore, normalizeCheckinMinute } from './lib/checkin.js'

// [android-app patch] nodejs-mobile runs Node 18.20.4, which predates
// AbortSignal.any (Node 20.3). Minimal spec-shaped polyfill.
if (typeof AbortSignal.any !== 'function') {
  AbortSignal.any = function any(signals) {
    const controller = new AbortController()
    const list = Array.from(signals)
    for (const signal of list) {
      if (signal.aborted) { controller.abort(signal.reason); return controller.signal }
    }
    const onAbort = (event) => {
      for (const signal of list) signal.removeEventListener('abort', onAbort)
      controller.abort(event.target.reason)
    }
    for (const signal of list) signal.addEventListener('abort', onAbort, { once: true })
    return controller.signal
  }
}

const dataDir = process.env.DSH_WORKBUDDY_DATA_DIR
if (!dataDir) {
  console.error('DSH_WORKBUDDY_DATA_DIR must be set')
  process.exit(2)
}
const serveGlobal = process.argv.includes('global')
const adminPort = Number(process.env.WB_ADMIN_PORT ?? 39320)
const cnPort = Number(process.env.DSH_WORKBUDDY_CONNECT_PORT ?? 39319)
const globalPort = Number(process.env.DSH_WORKBUDDY_GLOBAL_CONNECT_PORT ?? 39321)
mkdirSync(dataDir, { recursive: true })

// --- File log tee: every console line is also appended to data/shim.log so a
// --- shim started by a supervisor (no visible console) still leaves evidence.
const shimLogPath = join(dataDir, 'shim.log')
try {
  const { statSync } = await import('node:fs')
  if (existsSync(shimLogPath) && statSync(shimLogPath).size > 2 * 1024 * 1024) {
    const tail = readFileSync(shimLogPath, 'utf-8').split('\n').slice(-200).join('\n')
    writeFileSync(shimLogPath, tail)
  }
} catch { /* first run or unreadable log */ }
const _consoleLog = console.log.bind(console)
const _consoleError = console.error.bind(console)
const _flatten = args => args.map(x => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x) } catch { return String(x) } })()).join(' ')
const _stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19)
console.log = (...args) => { _consoleLog(...args); try { appendFileSync(shimLogPath, _stamp() + ' ' + _flatten(args) + '\n') } catch { /* disk full */ } }
console.error = (...args) => { _consoleError(...args); try { appendFileSync(shimLogPath, _stamp() + ' E ' + _flatten(args) + '\n') } catch { /* disk full */ } }

// Persist one loopback bearer token across restarts so Hermes's saved apiKey
// stays valid even after the bridge is killed or the machine reboots.
let bridgeToken = process.env.DSH_WORKBUDDY_SHARED_SECRET
if (!bridgeToken) {
  const tokenPath = join(dataDir, 'bridge-token')
  if (existsSync(tokenPath)) {
    bridgeToken = readFileSync(tokenPath, 'utf-8').trim()
  }
  if (!bridgeToken || bridgeToken.length < 32) {
    bridgeToken = randomBytes(32).toString('base64url')
    writeFileSync(tokenPath, bridgeToken + '\n', { mode: 0o600 })
    try { chmodSync(tokenPath, 0o600) } catch { /* Windows */ }
  }
}

const client = new WorkBuddyUpstreamClient()
const runtimes = []
const byId = new Map()
const pendingLogins = new Map()
const BRIDGE_DIR = fileURLToPath(new URL('.', import.meta.url))

function startLogin(edition) {
  const rt = runtimes.find(r => r.variant.region === edition)
  if (!rt) throw new Error('unknown edition')
  const existing = pendingLogins.get(edition)
  if (existing && existing.status === 'running') return existing
  const state = { authUrl: '', status: 'running', message: '等待登录链接…', startedAt: Date.now() }
  pendingLogins.set(edition, state)
  // [android-app patch] nodejs-mobile cannot spawn child processes
  // (child_process.spawn fails on Android), so the login-driver flow that used
  // to run as `node login-driver.mjs <edition>` now runs in-process.
  ;(async () => {
    const { WorkBuddyLoginClient } = await import('./lib/auth.js')
    const { createAccountStore, ensureAccountsDir, uidHashOf } = await import('./lib/accounts.js')
    const loginClient = new WorkBuddyLoginClient()
    let attempt
    try {
      attempt = await loginClient.begin(edition)
      state.authUrl = attempt.authUrl
      state.message = '请在浏览器打开授权链接并完成登录'
      console.log(`[${edition}] login AUTH_URL ${attempt.authUrl}`)
      const deadline = Date.now() + 20 * 60 * 1000
      let polls = 0
      let outcome
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 4000))
        polls++
        outcome = await loginClient.poll({ state: attempt.state, authUrl: '', region: edition })
        if (outcome.status !== 'pending') break
        if (polls % 15 === 0) state.message = `等待授权…（已等待 ${polls * 4} 秒）`
      }
      loginClient.forget(attempt.state)
      if (!outcome || outcome.status !== 'complete') {
        state.status = 'failed'
        state.message = `登录未完成（${outcome?.status ?? 'timeout'}）`
        return
      }
      const { tokens, account } = outcome
      const resolvedRegion = tokens.domain === ''
        ? edition
        : (tokens.domain.endsWith('workbuddy.ai') ? 'global' : 'cn')
      const credential = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAtMs: Date.now() + (tokens.expiresInSec > 0 ? tokens.expiresInSec * 1000 : 0),
        domain: tokens.domain,
        region: resolvedRegion,
        uid: account.uid,
        ...account.enterpriseId === undefined ? {} : { enterpriseId: account.enterpriseId },
        ...account.nickname === undefined ? {} : { nickname: account.nickname },
        source: 'login',
      }
      ensureAccountsDir(dataDir, resolvedRegion)
      const store = createAccountStore({ realm: resolvedRegion, dataDir })
      await store.save(credential)
      state.status = 'saved'
      state.message = `已登录 ${account.nickname ?? account.uid}`
      console.log(`[${edition}] login saved account=${account.nickname ?? account.uid} realm=${resolvedRegion} uidHash=${uidHashOf(account.uid)}`)
    } catch (error) {
      state.status = 'failed'
      state.message = error?.message || String(error)
      console.error(`[${edition}] login failed: ${state.message}`)
      if (attempt) { try { loginClient.forget(attempt.state) } catch { /* ignore */ } }
    } finally {
      setTimeout(() => {
        if (pendingLogins.get(edition) === state) pendingLogins.delete(edition)
      }, 60000)
    }
  })()
  return state
}

async function exportAccounts(edition) {
  const targets = edition === 'all' ? runtimes : runtimes.filter(rt => rt.variant.region === edition)
  const accounts = []
  for (const rt of targets) {
    const activeHash = await rt.store.accounts.activeHash()
    const dir = rt.store.accounts.dir
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json') || name === 'active.json') continue
      const document = readJsonFile(join(dir, name))
      if (!document?.auth) continue
      const hash = name.slice(0, -5)
      accounts.push({ edition: rt.variant.region, hash, active: hash === activeHash, document })
    }
  }
  return { version: 1, exportedAt: new Date().toISOString(), accounts }
}

async function importAccounts(body) {
  const raw = typeof body.text === 'string' ? body.text : JSON.stringify(body.data ?? body)
  let parsed
  try { parsed = JSON.parse(raw) } catch { throw new Error('导入内容不是合法 JSON') }
  const entries = Array.isArray(parsed?.accounts)
    ? parsed.accounts.map(item => item.document ?? item)
    : [parsed?.document ?? parsed]
  const imported = []
  const skipped = []
  const errors = []
  for (const entry of entries) {
    try {
      const credential = parseWorkBuddyAuth(typeof entry === 'string' ? entry : JSON.stringify(entry))
      if (credential === undefined) { skipped.push('无法识别的凭证'); continue }
      const realm = realmOf(credential)
      const rt = runtimes.find(r => r.variant.region === realm)
      if (rt === undefined) throw new Error(`不支持的平台 ${realm}`)
      if (body.edition && body.edition !== 'all' && body.edition !== realm) {
        throw new Error(`凭证属于 ${realm === 'cn' ? 'WorkBuddy' : 'WorkBuddy AI'}，与所选平台不符`)
      }
      await rt.store.accounts.save(credential)
      imported.push({ edition: realm, hash: uidHashOf(credential.uid) })
    } catch (error) {
      errors.push(error.message || String(error))
    }
  }
  return { imported, skipped, errors }
}

for (const variant of WORKBUDDY_VARIANTS) {
  if (variant.region === 'global' && !serveGlobal) continue

  const store = new WorkBuddyCredentialStore({
    variant,
    dataDir,
    refresh: credential => client.refreshToken(credential),
  })

  const settingsPath = join(dataDir, variant.settingsFilename)
  const settings = readJsonFile(settingsPath) ?? {}
  const runtime = {
    variant,
    store,
    settings,
    settingsPath,
    catalog: new WorkBuddyCatalog({ region: variant.region, initial: fallbackFor(variant.region) }),
    credits: undefined,
    get checkInEnabled() { return this.settings.checkInEnabled === true },
    get checkInMinute() { return normalizeCheckinMinute(this.settings.checkInMinute) },
  }

  const auth = await store.status().catch(() => ({ state: 'signed-out' }))
  const signedIn = auth.state === 'signed-in'
  runtime.catalog.setVisible(signedIn)

  if (signedIn) await refreshCatalogSafe(runtime, { quiet: false })

  const shim = createWorkBuddyShim({
    store,
    client,
    catalog: runtime.catalog,
    logger: console,
    port: variant.region === 'global' ? globalPort : cnPort,
    sharedSecret: bridgeToken,
    prepareBody: (raw, options) => (variant.region === 'global'
      ? prepareInternationalChatBody(raw, options)
      : prepareChatBody(raw, options)),
    defaultEffortFor: id => runtime.catalog.current().find(entry => entry.id === id)?.reasoning?.defaultEffort,
    autoSelectAccount: async () => {
      if (runtime.settings.autoAccountPool !== true) return
      const rows = await runtime.store.accounts.list().catch(() => [])
      if (rows.length <= 1) return
      const result = await evaluatePool(runtime).catch(() => undefined)
      if (result?.selected && result.selected.hash !== result.activeHash) {
        await runtime.store.accounts.activate(result.selected.hash)
      }
    },
    onSoftRate: (message, model) => recordSoftRate(runtime, message, model),
  })
  await shim.ready
  runtime.shim = shim

  // Daily check-in (opt-in via settings / admin page). One scheduler per
  // edition; claims run for the selected accounts, or all when no selection
  // has been saved yet.
  runtime.checkInStore = createCheckInStore(dataDir)
  runtime.scheduler = new CheckInScheduler({
    store: runtime.checkInStore,
    isEnabled: id => { const rt = byId.get(id); return rt !== undefined && rt.checkInEnabled === true },
    targets: [{
      variantId: variant.id,
      minuteOfDay: () => runtime.checkInMinute,
      accounts: async () => {
        const list = await store.accounts.list()
        const selected = runtime.settings.checkInAccounts
        if (Array.isArray(selected)) {
          return list
            .filter(account => selected.includes(account.hash))
            .map(account => ({ hash: account.hash, nickname: account.nickname }))
        }
        return list.map(account => ({ hash: account.hash, nickname: account.nickname }))
      },
      checkIn: async (account) => {
        let credential = await store.accounts.credential(account.hash)
        if (credential === undefined) throw new Error('workbuddy: account credential is unavailable')
        try {
          return await client.checkIn(credential)
        } catch (error) {
          if (!isUnauthorized(error)) throw error
          credential = await store.forceRefresh(credential)
          return await client.checkIn(credential)
        }
      },
    }],
  })
  runtimes.push(runtime)
  byId.set(variant.id, runtime)

  const accounts = await store.accounts.list()
  console.log(`[${variant.id}] ${shim.baseUrl()}  signedIn=${signedIn}  accounts=${accounts.length}`)
  for (const account of accounts) console.log(`    - ${account.nickname ?? account.hash} (${account.hash})`)
  if (runtime.checkInEnabled) console.log(`[${variant.id}] daily check-in ON at minute ${runtime.checkInMinute} (UTC+8)`)
}

if (runtimes.length === 0) {
  console.error('nothing to serve: pass "global" or sign in first (node login-driver.mjs cn)')
  process.exit(1)
}

/* ---------------- helpers ---------------- */

function isUnauthorized(error) {
  if (error?.status === 401) return true
  return /\(http 401\)/i.test(error instanceof Error ? error.message : String(error ?? ''))
}

async function refreshCatalog(runtime, { quiet = true } = {}) {
  let credential = await runtime.store.resolve()
  let models
  try {
    models = await client.fetchModels(credential)
  } catch (error) {
    if (!isUnauthorized(error)) throw error
    credential = await runtime.store.forceRefresh(credential)
    models = await client.fetchModels(credential)
  }
  if (Array.isArray(models) && models.length > 0) {
    runtime.catalog.set(models, 'live', Date.now())
    runtime.catalog.setVisible(true)
  }
  if (!quiet) console.log(`[${runtime.variant.id}] live catalog: ${models?.length ?? 0} models`)
  return runtime.catalog.current().length
}

/**
 * Startup-safe catalog refresh: a revoked refresh token (12153) or any other
 * credential failure in ONE edition must never kill the whole runner — the
 * other edition keeps serving. Log it, keep the cached catalog, move on.
 */
async function refreshCatalogSafe(runtime, { quiet = true } = {}) {
  try {
    return await refreshCatalog(runtime, { quiet })
  } catch (error) {
    console.error(`[${runtime.variant.id}] catalog refresh failed (${String(error?.message ?? error).slice(0, 200)}) — continuing with the cached catalog; sign in again for that account if models go stale`)
    return runtime.catalog.current().length
  }
}

/**
 * Passive record of free-model frequency limits. The upstream answers a
 * throttled free model with 429 + code 6004 and the reset time in the text;
 * there is no "remaining quota" endpoint, so we record what it tells us.
 */
const freeLimitsPath = join(dataDir, 'free-limits.json')
function recordSoftRate(runtime, message, model) {
  ;(async () => {
    try {
      const hash = await runtime.store.accounts.activeHash().catch(() => '')
      const reset = /usage will reset at ([^,;]+)/i.exec(message)?.[1]?.trim()
        ?? /reset at ([^,;]+)/i.exec(message)?.[1]?.trim()
        ?? ''
      const limits = readJsonFile(freeLimitsPath) ?? {}
      limits[`${runtime.variant.region}|${hash}`] = {
        edition: runtime.variant.region,
        hash,
        model: typeof model === 'string' ? model : '',
        resetAt: reset,
        raw: String(message).slice(0, 200),
        at: new Date().toISOString(),
      }
      writeJsonAtomic(freeLimitsPath, limits)
      console.log(`[${runtime.variant.id}] free-model limit recorded: model=${model || '?'} reset=${reset || 'unknown'}`)
    } catch { /* never let bookkeeping break a chat turn */ }
  })()
}

async function fetchCredits(runtime, explicitCredential) {
  const credential = explicitCredential ?? await runtime.store.resolve()
  const credits = await client.fetchCredits(credential)
  if (explicitCredential === undefined) runtime.credits = credits
  return credits
}

const POOL_CACHE_TTL_MS = 10 * 60 * 1000
const poolCache = new Map()

/** Evaluate all stored accounts for one realm with a 10-minute cache. */
async function evaluatePool(runtime, { force = false, safetyFloor = 5 } = {}) {
  const key = runtime.variant.region
  const cached = poolCache.get(key)
  if (!force && cached && Date.now() - cached.at < POOL_CACHE_TTL_MS) return cached.result
  const rows = await runtime.store.accounts.list()
  const activeHash = await runtime.store.accounts.activeHash()
  const assessments = []
  for (const row of rows) {
    const cred = await runtime.store.accounts.credential(row.hash)
    let credits
    try {
      credits = cred ? await client.fetchCredits(cred) : undefined
    } catch {
      credits = undefined
    }
    assessments.push({
      hash: row.hash,
      nickname: row.nickname ?? cred?.nickname ?? '',
      expired: cred ? credentialIsExpired(cred) : true,
      hasRefresh: Boolean(cred?.refreshToken),
      total: credits?.total ?? null,
      expiringSoon: expiringSoonCredits(credits),
    })
  }
  const result = {
    ...rankAccounts(assessments, { currentHash: activeHash, safetyFloor }),
    activeHash,
  }
  poolCache.set(key, { at: Date.now(), result })
  return result
}

async function checkInNow(runtime, onlyHash) {
  const accounts = await runtime.store.accounts.list()
  const selected = onlyHash ? accounts.filter(account => account.hash === onlyHash) : accounts
  if (selected.length === 0) return 'no accounts'
  const results = []
  for (const account of selected) {
    let credential = await runtime.store.accounts.credential(account.hash)
    try {
      const outcome = await client.checkIn(credential)
      results.push(`${account.nickname ?? account.hash}: ${JSON.stringify(outcome).slice(0, 160)}`)
    } catch (error) {
      if (isUnauthorized(error)) {
        credential = await runtime.store.forceRefresh(credential)
        const outcome = await client.checkIn(credential)
        results.push(`${account.nickname ?? account.hash}: ${JSON.stringify(outcome).slice(0, 160)}`)
      } else {
        results.push(`${account.nickname ?? account.hash}: ${error.message}`)
      }
    }
  }
  return results.join('\n')
}

/* ---------------- admin page ---------------- */

const adminHtml = readFileSync(fileURLToPath(new URL('./admin-page.html', import.meta.url)), 'utf-8')
const adminServer = createServer(async (req, res) => {
  const host = String(req.headers.host ?? '')
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) { res.writeHead(403); res.end('forbidden'); return }
  const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)) }
  const url = new URL(req.url, 'http://127.0.0.1')

  // The desktop app embeds this page in a sandboxed iframe, whose origin is
  // opaque (Origin: null). Allow that one case only, not arbitrary sites.
  if (req.headers.origin === 'null') {
    res.setHeader('Access-Control-Allow-Origin', 'null')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

  const readBody = () => new Promise(resolve => { let raw = ''; req.on('data', c => raw += c); req.on('end', () => { try { resolve(JSON.parse(raw)) } catch { resolve({}) } }) })

  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(adminHtml); return
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      const editions = await Promise.all(runtimes.map(async rt => ({
        edition: rt.variant.region,
        title: rt.variant.displayName,
        baseUrl: rt.shim.baseUrl(),
        signedIn: (await rt.store.status().catch(() => ({ state: 'signed-out' }))).state === 'signed-in',
        accounts: await rt.store.accounts.list(),
        activeHash: await rt.store.accounts.activeHash(),
        modelCount: rt.catalog.current().length,
        models: rt.catalog.current().map(m => m.id),
        checkInEnabled: rt.checkInEnabled,
        checkInMinute: rt.checkInMinute,
        checkInAccounts: Array.isArray(rt.settings.checkInAccounts) ? rt.settings.checkInAccounts : null,
        credits: rt.credits,
      })))
      json(200, { editions, shims: runtimes.map(rt => ({ provider: rt.variant.id, baseUrl: rt.shim.baseUrl(), apiKey: rt.shim.token() })) })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/switch') {
      const { edition, hash } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      await rt.store.accounts.activate(String(hash))
      json(200, { ok: true })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/checkin') {
      const { edition, enabled, minute, accounts } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      rt.settings.checkInEnabled = enabled === true
      if (Number.isFinite(minute)) rt.settings.checkInMinute = normalizeCheckinMinute(minute)
      if (Array.isArray(accounts)) {
        const valid = new Set((await rt.store.accounts.list()).map(account => account.hash))
        rt.settings.checkInAccounts = accounts.filter(hash => valid.has(hash))
      }
      writeJsonAtomic(rt.settingsPath, rt.settings)
      console.log(`[${rt.variant.id}] check-in ${rt.checkInEnabled ? 'ON' : 'OFF'} at minute ${rt.checkInMinute} accounts=${JSON.stringify(rt.settings.checkInAccounts ?? null)}`)
      json(200, { ok: true, checkInAccounts: rt.settings.checkInAccounts ?? null })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/checkin-now') {
      const { edition, hash } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      json(200, { message: (await checkInNow(rt, hash ? String(hash) : undefined)) || 'no accounts' })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/credits') {
      const { edition, hash } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      const credential = hash ? await rt.store.accounts.credential(String(hash)) : undefined
      json(200, { credits: await fetchCredits(rt, credential) })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/checkin-status') {
      const { edition, hash } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      let credential = hash
        ? await rt.store.accounts.credential(String(hash))
        : await rt.store.resolve()
      let checkIn
      try {
        checkIn = await client.checkInStatus(credential)
      } catch (error) {
        if (!isUnauthorized(error)) throw error
        credential = await rt.store.forceRefresh(credential)
        checkIn = await client.checkInStatus(credential)
      }
      json(200, { checkIn })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/models') {
      const { edition } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      const models = rt.catalog.current().map(model => ({
        id: model.id,
        name: model.name ?? '',
        credits: model.billing?.credits ?? null,
        free: model.billing?.free === true,
        badges: Array.isArray(model.billing?.badges) ? model.billing.badges : [],
      }))
      json(200, { models })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/accounts') {
      const { edition } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      const rows = await rt.store.accounts.list()
      const activeHash = await rt.store.accounts.activeHash()
      const accounts = []
      for (const row of rows) {
        const cred = await rt.store.accounts.credential(row.hash)
        accounts.push({
          hash: row.hash,
          nickname: row.nickname ?? cred?.nickname ?? '',
          active: row.hash === activeHash,
          expired: cred ? credentialIsExpired(cred) : true,
          hasRefresh: Boolean(cred?.refreshToken),
          expiresAtMs: cred?.expiresAtMs ?? 0,
          source: cred?.source ?? '',
        })
      }
      json(200, { accounts, activeHash })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/account/add') {
      const { edition } = await readBody()
      const state = startLogin(String(edition))
      json(200, { edition, authUrl: state.authUrl, status: state.status, message: state.message })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/account/login-status') {
      const { edition } = await readBody()
      const state = pendingLogins.get(String(edition))
      json(200, state
        ? { edition, authUrl: state.authUrl, status: state.status, message: state.message }
        : { edition, status: 'idle', authUrl: '', message: '' })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/account/copy-link') {
      const { link } = await readBody()
      const text = String(link || '')
      if (!/^https:\/\/[a-z0-9.-]*workbuddy[a-z0-9.-]*\/login\?/i.test(text)) {
        json(400, { error: 'invalid login link' }); return
      }
      const isWin = process.platform === 'win32'
      if (process.platform === 'android') { json(200, { ok: false, error: 'App 内不支持该复制方式，请手动复制' }); return }
      let result
      if (isWin) {
        result = spawnSync('powershell', ['-NoProfile', '-Command', 'Set-Clipboard'], {
          input: text, encoding: 'utf8', timeout: 5000, windowsHide: true,
        })
      } else {
        const candidates = [
          ['xclip', ['-selection', 'clipboard']],
          ['wl-copy', []],
          ['termux-clipboard-set', []],
        ]
        result = null
        for (const [cmd, args] of candidates) {
          const attempt = spawnSync(cmd, args, { input: text, encoding: 'utf8', timeout: 5000 })
          if (attempt.status === 0) { result = attempt; break }
        }
        if (result === null) {
          json(200, { ok: false, error: 'no clipboard tool (xclip / wl-copy / termux-clipboard-set)' })
          return
        }
      }
      json(200, { ok: result.status === 0, error: result.status === 0 ? '' : String(result.stderr || 'clipboard unavailable').slice(0, 200) })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/account/export') {
      const { edition = 'all' } = await readBody().catch(() => ({}))
      if (edition !== 'all' && !runtimes.some(rt => rt.variant.region === edition)) {
        json(404, { error: 'unknown edition' }); return
      }
      json(200, await exportAccounts(String(edition)))
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/account/import') {
      const body = await readBody()
      const result = await importAccounts(body)
      json(200, result)
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/account/delete') {
      const { edition, hash } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      if (!hash) { json(400, { error: 'hash required' }); return }
      try {
        await rt.store.accounts.remove(String(hash))
      } catch (error) {
        json(404, { error: `该账号不存在或已删除：${String(error?.message ?? error).slice(0, 120)}` })
        return
      }
      json(200, { ok: true })
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/free-limits') {
      json(200, readJsonFile(freeLimitsPath) ?? {})
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/pool') {
      const { edition, action = 'status', safety_floor } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      const storedFloor = Number.isFinite(Number(rt.settings.autoAccountPoolSafetyFloor))
        ? Number(rt.settings.autoAccountPoolSafetyFloor) : 5
      const floor = Number.isFinite(Number(safety_floor)) && Number(safety_floor) >= 0
        ? Number(safety_floor) : storedFloor
      if (action === 'on' || action === 'off') {
        rt.settings.autoAccountPool = action === 'on'
      }
      if (action === 'on' || action === 'off' || action === 'now') {
        rt.settings.autoAccountPoolSafetyFloor = floor
        writeJsonAtomic(rt.settingsPath, rt.settings)
      }
      if (action === 'status') {
        json(200, {
          enabled: rt.settings.autoAccountPool === true,
          activeHash: await rt.store.accounts.activeHash(),
          count: (await rt.store.accounts.list()).length,
          safetyFloor: storedFloor,
        })
        return
      }
      const result = await evaluatePool(rt, { force: true, safetyFloor: floor })
      let switched = false
      if (result.selected && result.selected.hash !== result.activeHash
        && (action === 'now' || rt.settings.autoAccountPool === true)) {
        await rt.store.accounts.activate(result.selected.hash)
        switched = true
      }
      json(200, {
        enabled: rt.settings.autoAccountPool === true,
        switched,
        selected: result.selected?.hash ?? null,
        activeHash: result.activeHash,
        eligible: result.eligible,
        rejected: result.rejected,
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/catalog') {
      const { edition } = await readBody()
      const rt = runtimes.find(r => r.variant.region === edition)
      if (rt === undefined) { json(404, { error: 'unknown edition' }); return }
      json(200, { count: await refreshCatalog(rt) })
      return
    }
    res.writeHead(404); res.end('not found')
  } catch (error) {
    json(500, { error: error.message })
  }
})
await new Promise(resolve => adminServer.listen(adminPort, '127.0.0.1', resolve))
console.log(`[admin] http://127.0.0.1:${adminPort}  ← 浏览器打开这个管理页`)

/* ---------------- connect info for Hermes ---------------- */

const infos = runtimes.map(rt => ({
  provider: rt.variant.id,
  edition: rt.variant.region,
  baseUrl: rt.shim.baseUrl(),
  apiKey: rt.shim.token(),
  adminUrl: `http://127.0.0.1:${adminPort}`,
}))
const infoPath = join(dataDir, 'workbuddy-shim.json')
writeFileSync(infoPath, JSON.stringify(infos, null, 2) + '\n')
try { chmodSync(infoPath, 0o600) } catch { /* Windows */ }
console.log(`\nconnect info written to ${infoPath}`)
console.log('keep this window open — the endpoints die with this process')

for (const rt of runtimes) rt.scheduler.start()
setInterval(() => {}, 1 << 30)
