import test from 'node:test'
import assert from 'node:assert/strict'
import { expiringSoonCredits, parseCreditMultiplier, rankAccounts } from '../route/bridge/lib/account-pool.js'

test('parseCreditMultiplier does not treat unknown as free', () => {
  assert.equal(parseCreditMultiplier('x0.03'), 0.03)
  assert.equal(parseCreditMultiplier('x3.31'), 3.31)
  assert.equal(parseCreditMultiplier(undefined), undefined)
  assert.equal(parseCreditMultiplier('free'), undefined)
})

test('expiringSoonCredits sums only packages due within 72 hours', () => {
  const now = Date.parse('2026-12-30T00:00:00Z')
  // 2027-01-01 12:00:00 Beijing = 2026-12-30T04:00:00Z (4 hours later)
  // 2027-01-10 12:00:00 Beijing = beyond 72 hours
  const credits = {
    accounts: [
      { remain: 40, packageEndTime: '2027-01-01 12:00:00' },
      { remain: 500, packageEndTime: '2027-01-10 12:00:00' },
      { remain: 12.5, cycleEndTime: '2026-12-31 12:00:00' },
    ],
  }
  assert.equal(expiringSoonCredits(credits, now), 52.5)
})

test('rankAccounts spends soonest-expiring credits first, then keeps current', () => {
  const rows = [
    { hash: 'aaaa1111', total: 500, expiringSoon: 0, hasRefresh: true },
    { hash: 'bbbb2222', total: 100, expiringSoon: 80, hasRefresh: true },
    { hash: 'cccc3333', total: 200, expiringSoon: 0, hasRefresh: true },
  ]
  const ranked = rankAccounts(rows, { currentHash: 'aaaa1111' })
  assert.equal(ranked.selected.hash, 'bbbb2222')
  assert.deepEqual(ranked.rejected, [])
})

test('rankAccounts excludes expired, missing refresh and below safety floor', () => {
  const rows = [
    { hash: 'aaaa1111', total: 100, expired: true, hasRefresh: true },
    { hash: 'bbbb2222', total: 100, hasRefresh: false },
    { hash: 'cccc3333', total: 2, hasRefresh: true },
    { hash: 'dddd4444', total: 50, hasRefresh: true },
  ]
  const ranked = rankAccounts(rows)
  assert.equal(ranked.selected.hash, 'dddd4444')
  assert.equal(ranked.rejected.length, 3)
})
