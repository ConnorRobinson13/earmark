import { ApiError } from './resource/ApiError'

export const BASE = import.meta.env.VITE_API_URL || '/api'

async function req(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  })
  if (!res.ok) {
    const raw = await res.text()
    let body = raw
    try { body = JSON.parse(raw) } catch { /* Keep non-JSON provider/proxy errors readable. */ }
    const detail = typeof body === 'string' ? body : JSON.stringify(body)
    throw new ApiError(res.status, body, path, `${res.status}: ${detail}`)
  }
  if (res.status === 204) return null
  return res.json()
}

export const api = {
  dashboard: (month) => req(`/dashboard${month ? `?month=${month}` : ''}`),
  dashboardTrends: (months = 6) => req(`/dashboard/trends?months=${months}`),

  insights: {
    recap: (month) => req(`/insights/recap${month ? `?month=${month}` : ''}`, { method: 'POST' }),
    ask: (question) => req('/insights/ask', { method: 'POST', body: JSON.stringify({ question }) }),
  },

  funds: {
    list: (includeArchived = false) => req(`/funds?include_archived=${includeArchived}`),
    get: (id) => req(`/funds/${id}`),
    create: (body) => req('/funds', { method: 'POST', body: JSON.stringify(body) }),
    update: (id, body) => req(`/funds/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    archive: (id, month) => req(`/funds/${id}${month ? `?month=${month}` : ''}`, { method: 'DELETE' }),
  },

  categories: {
    list: () => req('/categories'),
    create: (body) => req('/categories', { method: 'POST', body: JSON.stringify(body) }),
    remove: (id) => req(`/categories/${id}`, { method: 'DELETE' }),
  },

  transactions: {
    list: (params = {}) => {
      const qs = new URLSearchParams(params).toString()
      return req(`/transactions${qs ? '?' + qs : ''}`)
    },
    quickAdd: (body) => req('/transactions/quick-add', { method: 'POST', body: JSON.stringify(body) }),
    transfer: (body) => req('/transactions/transfer', { method: 'POST', body: JSON.stringify(body) }),
    assign: (body) => req('/transactions/assign', { method: 'POST', body: JSON.stringify(body) }),
    delete: (id) => req(`/transactions/${id}`, { method: 'DELETE' }),
    update: (id, body) => req(`/transactions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    move: (id, fundId) => req(`/transactions/${id}/move`, { method: 'POST', body: JSON.stringify({ fund_id: fundId }) }),
  },

  accounts: {
    list: () => req('/accounts'),
    create: (body) => req('/accounts', { method: 'POST', body: JSON.stringify(body) }),
    update: (id, body) => req(`/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    delete: (id) => req(`/accounts/${id}`, { method: 'DELETE' }),
  },

  suggest: (merchant, amount) =>
    req('/suggest', { method: 'POST', body: JSON.stringify({ merchant, amount }) }),

  // AI auto-sort. `status` reports whether the server has the feature
  // configured (the OpenRouter key lives entirely server-side, so the client
  // never sees it). `suggestions` is read-only — it proposes funds but writes
  // nothing — and `confirm` is the only call that applies assignments, and only
  // the changes passed to it.
  autosort: {
    status: () => req('/autosort/status'),
    suggestions: () => req('/autosort/suggestions', { method: 'POST' }),
    confirm: (changes) =>
      req('/autosort/confirm', { method: 'POST', body: JSON.stringify({ changes }) }),
  },

  inbox: {
    list: () => req('/inbox'),
    approve: (id, fundId, asPaycheck = false) => req(`/inbox/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ fund_id: fundId, as_paycheck: asPaycheck }),
    }),
    reject: (id) => req(`/inbox/${id}/reject`, { method: 'POST' }),
    resuggest: (id) => req(`/inbox/${id}/resuggest`, { method: 'POST' }),
  },

  plaid: {
    linkToken: () => req('/plaid/link-token', { method: 'POST' }),
    exchange: (publicToken, institutionName) =>
      req('/plaid/exchange', {
        method: 'POST',
        body: JSON.stringify({ public_token: publicToken, institution_name: institutionName || null }),
      }),
    sync: () => req('/plaid/sync', { method: 'POST' }),
    items: () => req('/plaid/items'),
    updateLinkToken: (id) => req(`/plaid/items/${id}/update-link-token`, { method: 'POST' }),
    unlinkItem: (id) => req(`/plaid/items/${id}`, { method: 'DELETE' }),
  },

  admin: {
    resetToSeed: () => req('/admin/reset-to-seed', { method: 'POST' }),
  },

  networth: () => req('/networth'),
  networthHistory: () => req('/networth/history'),
  // Recording this month's net worth is a write, and the only thing that makes
  // the trend chart accrue — reading `/networth` deliberately writes nothing.
  networthSnapshot: () => req('/networth/snapshot', { method: 'POST' }),

  paydays: {
    list: () => req('/paydays'),
    create: (body) => req('/paydays', { method: 'POST', body: JSON.stringify(body) }),
    delete: (id) => req(`/paydays/${id}`, { method: 'DELETE' }),
  },

  monthlyMeta: {
    get: (month) => req(`/monthly-meta/${month}`),
    set: (month, plannedIncome) => req(`/monthly-meta/${month}`, {
      method: 'PUT', body: JSON.stringify({ planned_income: plannedIncome }),
    }),
  },

  settlements: {
    pending: (month) => req(`/settlements/pending${month ? `?month=${month}` : ''}`),
    settle: (goalId, body) => req(`/settlements/goal/${goalId}`, {
      method: 'POST', body: JSON.stringify(body),
    }),
    undo: (id) => req(`/settlements/${id}`, { method: 'DELETE' }),
  },

  bulk: {
    copyAssignments: (fromMonth, toMonth) =>
      req('/bulk/copy-assignments', {
        method: 'POST',
        body: JSON.stringify({ from_month: fromMonth, to_month: toMonth }),
      }),
    setMonthlyIncome: (month, amount) =>
      req('/bulk/set-monthly-income', {
        method: 'POST',
        body: JSON.stringify({ month, amount }),
      }),
  },
}

export function fmt(n) {
  const v = Number(n || 0)
  return v.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10)
}
