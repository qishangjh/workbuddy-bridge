/**
 * List / switch WorkBuddy accounts (multi-account quota pooling).
 *
 * Usage: node switch-account.mjs cn|global           list accounts
 *        node switch-account.mjs cn|global <hash>    activate one
 * Env:   DSH_WORKBUDDY_DATA_DIR (required)
 */
import { WorkBuddyCredentialStore } from './lib/auth.js'
import { WORKBUDDY_VARIANTS } from './lib/variants.js'

const region = process.argv[2] === 'global' ? 'global' : (process.argv[2] === 'cn' ? 'cn' : undefined)
const pick = process.argv[3]
if (region === undefined || !process.env.DSH_WORKBUDDY_DATA_DIR) {
  console.error('usage: DSH_WORKBUDDY_DATA_DIR=... node switch-account.mjs cn|global [hash]')
  process.exit(2)
}
const variant = WORKBUDDY_VARIANTS.find(v => v.region === region)
const store = new WorkBuddyCredentialStore({ variant, dataDir: process.env.DSH_WORKBUDDY_DATA_DIR })
const accounts = await store.accounts.list()
const activeHash = await store.accounts.activeHash()
if (accounts.length === 0) {
  console.log(`no accounts yet — run: node login-driver.mjs ${region}`)
  process.exit(0)
}
for (const account of accounts) {
  const mark = account.hash === activeHash ? ' ← 当前' : ''
  console.log(`${account.hash}  ${account.nickname ?? '(unnamed)'}${mark}`)
}
if (pick !== undefined) {
  if (!accounts.some(a => a.hash === pick)) {
    console.error(`unknown hash: ${pick}`)
    process.exit(1)
  }
  await store.accounts.activate(pick)
  console.log(`switched to ${pick} — restart shim-runner to serve this account`)
}
