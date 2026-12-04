import { useState } from 'react'
import { NavLink, Route, Routes, Navigate, Outlet, useNavigate } from 'react-router-dom'
import Dashboard from './views/Dashboard'
import QuickAdd from './views/QuickAdd'
import Inbox from './views/Inbox'
import Goals from './views/Goals'
import FundDetail from './views/FundDetail'
import Settings from './views/Settings'
import NetWorth from './views/NetWorth'
import Insights from './views/Insights'
import { thisMonth, shiftMonth } from './components/MonthSelector'
import { monthLabel } from './format'
import { Icon } from './components/Icons'
import SiteLife from './components/SiteLife'
import { fmt } from './api'
import { keys, useResource } from './resource'

export default function App() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/funds/:id" element={<FundDetail />} />
        <Route path="/quick-add" element={<QuickAdd />} />
        <Route path="/inbox" element={<Inbox />} />
        <Route path="/goals" element={<Goals />} />
        <Route path="/networth" element={<NetWorth />} />
        <Route path="/insights" element={<Insights />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

/**
 * The month is the only thing the shell owns and hands down. The nav badge and
 * the unassigned chip used to live here too, pushed up from the dashboard's
 * loader through setter props, which meant they were blank until the dashboard
 * had mounted and wrong the moment anything else changed them. Both now read
 * their own key.
 */
function Shell() {
  const [month, setMonth] = useState(thisMonth())

  return (
    <div className="app">
      <SiteLife />
      <div className="app-layer">
        <NavDock />
        <main className="main">
          <Topbar month={month} setMonth={setMonth} />
          <div className="main-inner">
            <Outlet context={{ month, setMonth }} />
          </div>
        </main>
      </div>
    </div>
  )
}

function NavDock() {
  // Its own read of the inbox, so the badge is right on first paint and drops
  // the moment an item is approved — from any route, dashboard or not.
  const { data } = useResource(keys.inbox())
  const inboxCount = data?.length ?? 0

  const items = [
    { to: '/',         label: 'Dashboard', icon: 'home'  },
    { to: '/inbox',    label: 'Inbox',     icon: 'inbox', badge: inboxCount || null },
    { to: '/goals',    label: 'Goals',     icon: 'flag'  },
    { to: '/insights', label: 'Insights',  icon: 'bulb'  },
    { to: '/networth', label: 'Net worth', icon: 'spark' },
  ]
  return (
    <nav className="dock" aria-label="Main">
      {items.map(it => (
        <NavLink key={it.to} to={it.to} end={it.to === '/'}
          className={({ isActive }) => `dockitem ${isActive ? 'active' : ''}`}
        >
          <Icon name={it.icon} />
          <span>{it.label}</span>
          {it.badge
            ? <span className="badge" aria-label={`${it.badge} pending`}>{it.badge}</span>
            : null}
        </NavLink>
      ))}
      <span className="dock-div" />
      {/* The label is drawn on the phone tab bar and hidden on the desktop
          dock, where the cog sits alone — so it is real text either way,
          not an aria-label standing in for text that CSS removed. */}
      <NavLink to="/settings"
        className={({ isActive }) => `dockitem icon-only ${isActive ? 'active' : ''}`}
      >
        <Icon name="cog" />
        <span className="dock-label-only">Settings</span>
      </NavLink>
    </nav>
  )
}

function Topbar({ month, setMonth }) {
  const nav = useNavigate()
  const isCurrent = month === thisMonth()

  // The same key the dashboard reads, so the two share one round trip and
  // cannot disagree. The chip used to be hidden off the dashboard route to
  // conceal that it was showing whatever month the dashboard last loaded.
  const { data } = useResource(keys.dashboard(month))
  const u = data?.unassigned
  const showChip = Number.isFinite(u)
  const tone = Math.abs(u) < 0.01 ? 'zero' : u > 0 ? 'pos' : 'neg'

  return (
    <div className="topbar">
      {showChip ? (
        // The eyebrow is the phone layout's first casualty — there is no room
        // for it beside a month and two buttons — so the label the chip is
        // read out by lives here rather than in the text.
        <div className={`uchip ${tone}`} title="Money left to assign this month"
          aria-label={`Unassigned this month: ${fmt(u)}`}>
          <span className="dot" />
          <span className="eyebrow">Unassigned</span>
          <span className="amt">{fmt(u)}</span>
        </div>
      ) : null}
      <div className="spacer" />
      <div className="monthsw">
        <button onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
          <Icon name="chev_l" />
        </button>
        <button type="button" className="label" onClick={() => setMonth(thisMonth())} title="Jump to current month">
          {monthLabel(month)}
          {!isCurrent && <span className="archived">archived</span>}
        </button>
        <button onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">
          <Icon name="chev_r" />
        </button>
      </div>
      {/* Label off, plus sign on, below 720px — so the accessible name is
          spelled out here instead of being whatever survived the layout. */}
      <button className="btn sm primary" title="Quick add (n)" aria-label="Quick add"
        onClick={() => nav('/quick-add')}>
        <Icon name="plus" /> <span className="btn-label">Quick add</span>
      </button>
    </div>
  )
}
