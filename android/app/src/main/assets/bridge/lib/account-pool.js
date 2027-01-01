/**
 * Account pool ranking — pure selection logic (no network, no filesystem).
 *
 * Adapted from `dingminhua/dsh-connect-workbuddy` `src/account-pool.ts`
 * (MIT License, Copyright (c) 2026 LaoDing). Kept deliberately narrow:
 * spend credits that expire soonest first, respect a safety floor, and
 * keep the current account on ties. Cooldown / cascade protection is a
 * separate concern.
 *
 * @module workbuddy-hermes-bridge/account-pool
 */

const HOUR = 3600 * 1000
export const EXPIRY_WINDOW_MS = 72 * HOUR

/** Parse a WorkBuddy credit multiplier string like `'x0.03'`; undefined means unknown, NOT free. */
export function parseCreditMultiplier(value) {
  if (typeof value !== 'string') return undefined
  const match = /^x\s*([0-9]+(?:\.[0-9]+)?)$/i.exec(value.trim())
  return match ? Number(match[1]) : undefined
}

function parseEndTime(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const normalized = value.trim().replace('T', ' ').slice(0, 19)
  const ms = Date.parse(normalized.replace(' ', 'T') + (normalized.length === 19 ? 'Z' : ''))
  // The upstream timestamps are Beijing time (UTC+8), so without an explicit
  // zone Date.parse would shift them by eight hours.
  return Number.isFinite(ms) ? ms - 8 * HOUR : undefined
}

/** Sum remaining credits in packages expiring within 72 hours (the "use it or lose it" budget). */
export function expiringSoonCredits(credits, now = Date.now()) {
  const accounts = credits && Array.isArray(credits.accounts) ? credits.accounts : []
  let sum = 0
  for (const entry of accounts) {
    if (!entry || typeof entry !== 'object') continue
    const remain = Number(entry.remain)
    if (!Number.isFinite(remain) || remain <= 0) continue
    const end = parseEndTime(entry.packageEndTime) ?? parseEndTime(entry.cycleEndTime)
    if (end === undefined) continue
    const delta = end - now
    if (delta >= 0 && delta <= EXPIRY_WINDOW_MS) sum += remain
  }
  return Math.round(sum * 100) / 100
}

/**
 * Rank candidate accounts.
 *
 * @param {Array<{hash:string,nickname?:string,expired?:boolean,hasRefresh?:boolean,total?:number|null,expiringSoon?:number}>} rows
 * @param {{now?:number,currentHash?:string,safetyFloor?:number}} [options]
 * @returns {{selected:object|null,eligible:object[],rejected:object[]}}
 */
export function rankAccounts(rows, { currentHash = '', safetyFloor = 5 } = {}) {
  const eligible = []
  const rejected = []
  for (const row of rows) {
    if (!row || typeof row.hash !== 'string' || row.hash === '') continue
    if (row.expired || !row.hasRefresh) {
      rejected.push({ ...row, reason: 'expired-or-no-refresh' })
      continue
    }
    if (typeof row.total === 'number' && Number.isFinite(row.total) && row.total < safetyFloor) {
      rejected.push({ ...row, reason: 'below-safety-floor' })
      continue
    }
    eligible.push(row)
  }
  eligible.sort((a, b) => {
    const urgentA = Number(a.expiringSoon) || 0
    const urgentB = Number(b.expiringSoon) || 0
    if (urgentA !== urgentB) return urgentB - urgentA
    if (a.hash === currentHash && b.hash !== currentHash) return -1
    if (b.hash === currentHash && a.hash !== currentHash) return 1
    const totalA = Number(a.total) || 0
    const totalB = Number(b.total) || 0
    if (totalA !== totalB) return totalB - totalA
    return String(a.hash).localeCompare(String(b.hash))
  })
  return { selected: eligible[0] ?? null, eligible, rejected }
}
