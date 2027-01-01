/**
 * Standalone device-authorization login driver for dsh-workbuddy-connect.
 * Runs outside DSH: begins a login, prints the auth URL, polls until the
 * human finishes in their browser, then saves the credential into the
 * plugin's account store (same on-disk layout DSH would use).
 *
 * Usage: node login-driver.mjs cn|global
 * Env:   DSH_WORKBUDDY_DATA_DIR (account store root)
 */
import { WorkBuddyLoginClient } from './lib/auth.js'
import { createAccountStore, ensureAccountsDir, uidHashOf } from './lib/accounts.js'

const region = process.argv[2] === 'global' ? 'global' : (process.argv[2] === 'cn' ? 'cn' : undefined)
if (region === undefined) {
  console.error('usage: node login-driver.mjs cn|global')
  process.exit(2)
}
const dataDir = process.env.DSH_WORKBUDDY_DATA_DIR
if (!dataDir) {
  console.error('DSH_WORKBUDDY_DATA_DIR must be set')
  process.exit(2)
}

const client = new WorkBuddyLoginClient()
console.log(`[driver] beginning ${region} login…`)
const attempt = await client.begin(region)
console.log(`[driver] AUTH_URL ${attempt.authUrl}`)

const deadline = Date.now() + 20 * 60 * 1000
let polls = 0
let outcome
while (Date.now() < deadline) {
  await new Promise(r => setTimeout(r, 4000))
  polls++
  outcome = await client.poll({ state: attempt.state, authUrl: '', region })
  if (outcome.status !== 'pending') break
  if (polls % 15 === 0) console.log(`[driver] still pending after ${polls} polls`)
}
client.forget(attempt.state)

if (!outcome || outcome.status !== 'complete') {
  console.error(`[driver] login did not complete (${outcome?.status ?? 'timeout'})`)
  process.exit(1)
}

const { tokens, account } = outcome
const resolvedRegion = tokens.domain === ''
  ? region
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
console.log(`[driver] SAVED account=${account.nickname ?? account.uid} uidHash=${uidHashOf(account.uid)} realm=${resolvedRegion}`)
console.log('[driver] done')
