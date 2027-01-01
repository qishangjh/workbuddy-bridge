/**
 * Import WorkBuddy AI (international) accounts from the community
 * `WORKBUDDY_INTL_TOKENS` line format into this plugin's account store.
 *
 * Accepted inputs:
 *   1. `WORKBUDDY_INTL_TOKENS` lines: nickname|accessToken|uid|refreshToken
 *   2. A JSON object or array of objects with `uid`, `access_token`,
 *      `refresh_token`, and optional `note` / `nickname` / `email`.
 *
 * Usage (run locally with your own exported tokens; this tool never decrypts
 * anything and never prints token values):
 *     DSH_WORKBUDDY_DATA_DIR=<dataDir> node import-intl-tokens.mjs --file tokens.txt
 *     DSH_WORKBUDDY_DATA_DIR=<dataDir> node import-intl-tokens.mjs --file account.json
 *     echo "$WORKBUDDY_INTL_TOKENS" | node import-intl-tokens.mjs
 *
 * Env:
 *     DSH_WORKBUDDY_DATA_DIR   plugin data dir (default %LOCALAPPDATA%/hermes/workbuddy-connect/data)
 *     WORKBUDDY_IMPORT_ACTIVE  optional uid (or 8-char uid hash prefix) to make active
 *
 * Attribution: the `WORKBUDDY_INTL_TOKENS` format comes from
 * L0NE-6/WorkBuddy-Daily (MIT, Copyright (c) 2026 L0NE-6).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WorkBuddyAccountStore, uidHashOf } from './lib/accounts.js'

function defaultDataDir() {
  if (process.env.DSH_WORKBUDDY_DATA_DIR) return process.env.DSH_WORKBUDDY_DATA_DIR
  const local = process.env.LOCALAPPDATA || process.env.APPDATA || ''
  return join(local, 'hermes', 'workbuddy-connect', 'data')
}

function readInput() {
  const args = process.argv.slice(2)
  const fileIdx = args.indexOf('--file')
  if (fileIdx !== -1) {
    const path = args[fileIdx + 1]
    if (!path) throw new Error('--file needs a path')
    return readFileSync(path, 'utf8')
  }
  return readFileSync(0, 'utf8')
}

function jwtExpiryMs(token) {
  try {
    const part = String(token).split('.')[1]
    if (!part) return 0
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return Number(claims?.exp) > 0 ? Number(claims.exp) * 1000 : 0
  } catch {
    return 0
  }
}

function parseJsonRows(raw) {
  let doc
  try {
    doc = JSON.parse(raw)
  } catch {
    return undefined
  }
  const entries = Array.isArray(doc) ? doc : [doc]
  const rows = []
  for (const item of entries) {
    if (!item || typeof item !== 'object') continue
    const accessToken = String(item.access_token ?? item.accessToken ?? '').trim()
    const refreshToken = String(item.refresh_token ?? item.refreshToken ?? '').trim()
    const uid = String(item.uid ?? '').trim()
    const nickname = String(item.nickname ?? item.note ?? item.email ?? '').trim()
    if (!accessToken || !uid) continue
    rows.push({ nickname, accessToken, uid, refreshToken })
  }
  return rows
}

function parseRows(raw) {
  const text = String(raw).trim()
  if (text.startsWith('{') || text.startsWith('[')) {
    const jsonRows = parseJsonRows(text)
    if (jsonRows !== undefined) return jsonRows
  }
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const lineText = line.trim()
    if (!lineText || lineText.startsWith('#')) continue
    const parts = lineText.split('|')
    if (parts.length < 4) continue
    const [nickname, accessToken, uid, refreshToken] = parts.map(p => p.trim())
    if (!accessToken || !uid) continue
    rows.push({ nickname, accessToken, uid, refreshToken })
  }
  return rows
}

async function main() {
  const rows = parseRows(readInput())
  if (rows.length === 0) {
    console.error('[import] no usable accounts found; expected JSON with uid/access_token/refresh_token or "nickname|accessToken|uid|refreshToken" lines')
    process.exit(2)
  }
  const store = new WorkBuddyAccountStore({ realm: 'global', dataDir: defaultDataDir() })
  const hashes = []
  for (const row of rows) {
    const credential = {
      accessToken: row.accessToken,
      refreshToken: row.refreshToken,
      uid: row.uid,
      nickname: row.nickname || undefined,
      expiresAtMs: jwtExpiryMs(row.accessToken),
      region: 'global',
      domain: '',
    }
    await store.save(credential)
    const hash = uidHashOf(row.uid)
    hashes.push({ hash, uid: row.uid, nickname: row.nickname })
    console.log(`[import] stored global account ${hash.slice(0, 8)} (${row.nickname || 'unnamed'})`)
  }
  const want = (process.env.WORKBUDDY_IMPORT_ACTIVE || '').trim()
  if (want) {
    const chosen = hashes.find(x =>
      x.hash === want || x.hash.startsWith(want) || x.uid === want || x.uid.startsWith(want))
    if (!chosen) {
      console.error(`[import] WORKBUDDY_IMPORT_ACTIVE did not match any imported account: ${want.slice(0, 8)}`)
      process.exit(3)
    }
    await store.activate(chosen.hash)
    console.log(`[import] active account set to ${chosen.hash.slice(0, 8)}`)
  }
  console.log(`[import] done: ${hashes.length} international account(s) written to ${store.dir}`)
}

main().catch(error => {
  console.error('[import] failed:', error?.message ?? error)
  process.exit(1)
})
