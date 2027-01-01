import { MODEL_MENU_ROW_AREA, ROUTES_AREA, SIDEBAR_NAV_AREA, SandboxedFrame } from '@hermes/plugin-sdk'
import { jsx } from 'react/jsx-runtime'

const ADMIN_URL = 'http://127.0.0.1:39320/'
const MODELS_API = 'http://127.0.0.1:39320/api/models'
const EDITIONS = ['global', 'cn']

// edition -> Map<normalizedKey, badge>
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

function badgeOf(model, label, provider) {
  const edition = editionOf(provider)
  const editions = edition ? [edition] : EDITIONS
  const keys = [norm(model), norm(label)].filter(Boolean)
  for (const ed of editions) {
    const table = catalog[ed]
    for (const key of keys) {
      const badge = table.get(key)
      if (badge) return badge
    }
  }
  return undefined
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
  const table = new Map()
  for (const item of models) {
    const badge = item.free ? '免费' : String(item.credits || '').trim()
    if (!badge) continue
    for (const key of [norm(item.id), norm(item.name)]) {
      if (key && !table.has(key)) table.set(key, badge)
    }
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
            const badge = badgeOf(model, label, provider)
            return badge ? { badge } : undefined
          },
        },
      },
    ])
  },
}
