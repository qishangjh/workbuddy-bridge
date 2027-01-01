import { MODEL_MENU_ROW_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, SandboxedFrame } from '@hermes/plugin-sdk'
import { jsx } from 'react/jsx-runtime'

const ADMIN_URL = 'http://127.0.0.1:39320/'
const MODELS_API = 'http://127.0.0.1:39320/api/models'
const EDITIONS = ['global', 'cn']

// edition -> Map<normalizedKey, { badge, promo }>
const catalog = { global: new Map(), cn: new Map() }
let refreshPromise = null

function norm(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^(?:workbuddy-global|workbuddy-cn|workbuddy-ai|workbuddy|wb-global|wb-cn)\//, '')
    .replace(/[^a-z0-9]/g, '')
}

function editionOf(provider) {
  const slug = String(provider || '').toLowerCase()
  if (slug.includes('global')) return 'global'
  if (slug.includes('cn') || slug === 'workbuddy') return 'cn'
  return undefined
}

function findEntry(model, label, provider) {
  const edition = editionOf(provider)
  const editions = edition ? [edition] : EDITIONS
  const keys = [norm(model), norm(label)].filter(Boolean)
  for (const ed of editions) {
    const table = catalog[ed]
    for (const key of keys) {
      const entry = table.get(key)
      if (entry) return entry
    }
  }
  return undefined
}

function promoText(promotions) {
  const active = (promotions || []).find(p => Number.isFinite(p?.start) && Number.isFinite(p?.end) && p.end > Date.now())
  if (!active) return ''
  const fmt = ms => {
    const d = new Date(ms)
    return `${d.getMonth() + 1}月${d.getDate()}日`
  }
  // validUntil is midnight of the day after the last inclusive day
  const endInclusive = new Date(active.end - 24 * 60 * 60 * 1000)
  const endDay = `${endInclusive.getMonth() + 1}月${endInclusive.getDate()}日`
  return `${active.label || '限时免费'}：${fmt(active.start)}-${endDay}，每日赠送免费额度，订阅用户享更高配额。`
}

let popup = null
function showPromo(text) {
  popup?.remove()
  const el = document.createElement('div')
  el.textContent = text
  el.setAttribute('role', 'tooltip')
  Object.assign(el.style, {
    position: 'fixed',
    zIndex: '99999',
    maxWidth: '320px',
    padding: '10px 12px',
    borderRadius: '8px',
    fontSize: '12px',
    lineHeight: '1.6',
    color: 'var(--ui-text-primary, #fff)',
    background: 'var(--ui-bg-elevated, #1f1f24)',
    border: '1px solid var(--ui-stroke-secondary, #444)',
    boxShadow: '0 8px 24px rgba(0,0,0,.35)',
    cursor: 'pointer',
  })
  const close = () => { el.remove(); if (popup === el) popup = null }
  el.addEventListener('click', close)
  document.body.appendChild(el)
  popup = el
  requestAnimationFrame(() => {
    const r = el.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(window.innerWidth - r.width - 8, window.innerWidth - r.width - 24))}px`
    el.style.top = `${Math.max(8, window.innerHeight - r.height - 48)}px`
  })
  setTimeout(() => { if (popup === el) close() }, 8000)
}

async function loadEdition(edition) {
  const response = await fetch(MODELS_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ edition }),
  })
  if (!response.ok) return
  const payload = await response.json()
  const models = Array.isArray(payload?.models) ? payload.models : []
  // Exact id keys take precedence over display-name keys: two variants can share
  // a name (e.g. deepseek-v4.1-flash-sg x0.11 and deepseek-v4.1-flash 限时免费),
  // and free/promoted models win over paid ones on the same key.
  const priority = m => (m.badges || []).some(b => String(b).includes('限时免费')) ? 0 : m.free ? 1 : 2
  const sorted = models.slice().sort((a, b) => priority(a) - priority(b))
  const table = new Map()
  const put = (key, entry) => {
    if (!key) return
    const prev = table.get(key)
    if (!prev || priorityOf(entry) < priorityOf(prev)) table.set(key, entry)
  }
  const priorityOf = entry => entry.priority
  const entryOf = item => {
    const badges = Array.isArray(item.badges) ? item.badges.map(badge => String(badge)) : []
    const timedFree = badges.some(badge => badge.includes('限时免费'))
    const credits = String(item.credits || '').trim()
    let badge
    if (timedFree) badge = credits ? `限时免费 · ${credits}` : '限时免费'
    else if (item.free) badge = '免费'
    else badge = credits
    if (!badge) return undefined
    return { badge, promo: timedFree ? promoText(item.promotions) : '', priority: priority(item) }
  }
  for (const item of sorted) {
    const entry = entryOf(item)
    // name keys first, then exact id keys (same priority -> first wins for name)
    if (entry) put(norm(item.name), entry)
  }
  // now id keys, which override any name collision
  for (const item of sorted) {
    const entry = entryOf(item)
    if (entry) put(norm(item.id), entry)
  }
  catalog[edition] = table
}

function refreshCatalog() {
  if (!refreshPromise) {
    refreshPromise = Promise.allSettled(EDITIONS.map(loadEdition))
      .finally(() => { refreshPromise = null })
  }
  return refreshPromise
}

function AdminPage() {
  return jsx('div', {
    className: 'flex h-full min-h-0 flex-col',
    children: [
      jsx('div', {
        className: 'shrink-0 px-3 py-2 text-xs text-(--ui-text-secondary)',
        style: { borderBottom: '1px solid var(--ui-stroke-secondary)' },
        children: 'WorkBuddy 管理 · 需要 2-启动.bat 保持运行',
      }),
      jsx(SandboxedFrame, {
        src: ADMIN_URL,
        title: 'WorkBuddy 连接管理',
        className: 'min-h-0 flex-1',
      }),
    ],
  })
}

export default {
  id: 'workbuddy-admin',
  register(ctx) {
    refreshCatalog()
    const timer = setInterval(refreshCatalog, 60000)
    const offEvent = ctx.onEvent?.('*', (event) => {
      const type = String(event?.type || event?.event || '')
      if (/model|catalog|config|account|workbuddy/i.test(type)) refreshCatalog()
    })
    ctx.onDispose?.(() => {
      clearInterval(timer)
      offEvent?.()
      popup?.remove()
    })

    ctx.registerMany([
      {
        id: 'page',
        area: ROUTES_AREA,
        data: { path: '/workbuddy-admin' },
        render: () => jsx(AdminPage, {}),
      },
      {
        id: 'nav',
        area: SIDEBAR_NAV_AREA,
        data: { path: '/workbuddy-admin', label: 'WorkBuddy 管理', codicon: 'gear' },
      },
      {
        id: 'model-badges',
        area: MODEL_MENU_ROW_AREA,
        data: {
          decorate: ({ label, model, provider }) => {
            const entry = findEntry(model, label, provider)
            if (!entry) return undefined
            const result = { badge: entry.badge }
            if (entry.promo) {
              const text = entry.promo
              result.icon = jsx('span', {
                title: text,
                onClick: (e) => { e.stopPropagation(); showPromo(text) },
                style: {
                  cursor: 'pointer',
                  color: 'var(--ui-text-secondary, #aaa)',
                  fontSize: '11px',
                  fontWeight: 600,
                },
                children: '?',
              })
            }
            return result
          },
        },
      },
    ])
  },
}
