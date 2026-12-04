import { useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { api, fmt } from '../api'
import { keys, useResource } from '../resource'
import ErrorCard from '../components/ErrorCard'
import { thisMonth, shiftMonth } from '../components/MonthSelector'
import { compactMoney, dateLabel, monthLabel } from '../format'

/**
 * What the ledger says about the month.
 *
 * Four readings come straight from the backend's arithmetic — where the money
 * went, overspend pace, goal pacing, subscriptions — and are drawn as charts.
 * Two are written by the AI model from those same numbers: the monthly recap
 * and answers to questions. The AI parts are buttons rather than page-load
 * reads, because each one is a paid model call and takes a few seconds.
 */
export default function Insights() {
  const { month } = useOutletContext()
  const { data, error } = useResource(keys.insights(month))

  if (error) return <ErrorCard error={error} />
  if (!data) return <div className="muted">Loading…</div>

  return (
    <div className="insights">
      <HeroStats month={month} data={data} />
      <AskBox enabled={data.ai_enabled} />
      <RecapCard month={month} enabled={data.ai_enabled} />
      <SpendingSection month={month} rows={data.spending ?? []} />
      <PaceSection month={month} pace={data.pace} />
      <GoalPaceSection goals={data.goals} />
      <SubscriptionsSection subs={data.subscriptions} />
    </div>
  )
}

const AI_OFF = 'Set OPENROUTER_API_KEY on the server to turn this on.'

// ---- hero ---------------------------------------------------------------------

function HeroStats({ month, data }) {
  const spending = data.spending ?? []
  const spent = spending.reduce((s, r) => s + r.this_month, 0)
  const before = spending.reduce((s, r) => s + r.last_month, 0)
  const change = before > 0 ? (spent - before) / before : null
  const subsYear = data.subscriptions.reduce((s, x) => s + x.annual, 0)
  const flagged = data.pace.length
  const tracked = data.goals.filter(g => g.on_track != null)
  const onTrack = tracked.filter(g => g.on_track).length

  return (
    <div className="ins-hero">
      <div className="ins-stat">
        <div className="lbl">Spent{month === thisMonth() ? ' so far' : ''}</div>
        <div className="val">{fmt(spent)}</div>
        {change != null && (
          <div className={`note ${change > 0 ? 'bad' : 'good'}`}>
            {change > 0 ? '▲' : '▼'} {Math.abs(Math.round(change * 100))}% vs {monthLabel(shiftMonth(month, -1)).split(' ')[0]}
          </div>
        )}
      </div>
      <div className="ins-stat">
        <div className="lbl">Funds flagged</div>
        <div className={`val ${flagged ? 'bad' : ''}`}>{flagged}</div>
        <div className="note">{flagged ? 'over or heading over' : 'everything on pace'}</div>
      </div>
      <div className="ins-stat">
        <div className="lbl">Subscriptions</div>
        <div className="val">{fmt(subsYear)}</div>
        <div className="note">a year, {data.subscriptions.length} recurring</div>
      </div>
      <div className="ins-stat">
        <div className="lbl">Goals</div>
        <div className="val">{data.goals.length}</div>
        <div className="note">
          {tracked.length ? `${onTrack} of ${tracked.length} with a deadline on track` : 'being paced'}
        </div>
      </div>
    </div>
  )
}

// ---- AI -----------------------------------------------------------------------

function AskBox({ enabled }) {
  const [question, setQuestion] = useState('')
  const [asked, setAsked] = useState(null)
  const [answer, setAnswer] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)

  async function submit(e) {
    e.preventDefault()
    const q = question.trim()
    if (!q || busy) return
    setBusy(true)
    setErr(null)
    try {
      const r = await api.insights.ask(q)
      setAsked(q)
      setAnswer(r.answer)
      setQuestion('')
    } catch (e) {
      setErr(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="sec-head">
        <h2>Ask your money</h2>
        <span className="sub">answers come from your own ledger</span>
      </div>
      <form className="card ask-box" onSubmit={submit}>
        <div className="ask-row">
          <input
            aria-label="Question"
            placeholder={enabled ? 'e.g. How much did I spend on dining since August?' : AI_OFF}
            value={question}
            maxLength={500}
            disabled={!enabled || busy}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button className="btn primary" disabled={!enabled || busy || !question.trim()}>
            {busy ? 'Thinking…' : 'Ask'}
          </button>
        </div>
        {err && <div className="bad">{aiError(err)}</div>}
        {answer && (
          <div className="ask-answer">
            <div className="ask-q">{asked}</div>
            <p>{answer}</p>
          </div>
        )}
      </form>
    </>
  )
}

function RecapCard({ month, enabled }) {
  // Kept per month, so flipping the top-bar month back shows the recap you
  // already paid for instead of a blank card.
  const [recaps, setRecaps] = useState({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const text = recaps[month]
  const inProgress = month === thisMonth()

  async function write() {
    setBusy(true)
    setErr(null)
    try {
      const r = await api.insights.recap(month)
      setRecaps((all) => ({ ...all, [month]: r.text }))
    } catch (e) {
      setErr(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="sec-head">
        <h2>Monthly recap</h2>
        <span className="sub">{monthLabel(month)}{inProgress ? ' · so far' : ''}</span>
        <div className="spacer" />
        <button className="btn" onClick={write} disabled={!enabled || busy}>
          {busy ? 'Writing…' : text ? 'Rewrite' : 'Write recap'}
        </button>
      </div>
      <div className="card">
        {text
          ? <p className="recap-text">{text}</p>
          : <div className="muted">{enabled ? 'A plain-English summary of the month, written from your numbers.' : AI_OFF}</div>}
        {err && <div className="bad">{aiError(err)}</div>}
      </div>
    </>
  )
}

// ---- where the money went -----------------------------------------------------

const SPEND_ROWS = 10

function SpendingSection({ month, rows }) {
  if (rows.length === 0) return null
  const shown = rows.slice(0, SPEND_ROWS)
  const max = Math.max(...shown.map(r => Math.max(r.this_month, r.last_month)), 1)
  const prev = monthLabel(shiftMonth(month, -1)).split(' ')[0]
  const cur = monthLabel(month).split(' ')[0]

  return (
    <>
      <div className="sec-head">
        <h2>Where the money went</h2>
        <span className="sub">by fund, {cur} beside {prev}</span>
      </div>
      <div className="card">
        <div className="chart-legend">
          <span><i className="sw now" />{cur}</span>
          <span><i className="sw then" />{prev}</span>
        </div>
        <div className="spend-chart">
          {shown.map(r => {
            const delta = r.this_month - r.last_month
            return (
              <div key={r.fund} className="spend-row">
                <div className="spend-name">{r.fund}</div>
                <div className="spend-bars" aria-hidden="true">
                  <div className="bar now" style={{ width: `${(r.this_month / max) * 100}%` }} />
                  <div className="bar then" style={{ width: `${(r.last_month / max) * 100}%` }} />
                </div>
                <div className="spend-val">
                  <span className="num">{fmt(r.this_month)}</span>
                  {r.last_month > 0 && Math.abs(delta) >= 1 && (
                    <span className={`delta ${delta > 0 ? 'bad' : 'good'}`}>
                      {delta > 0 ? '+' : '−'}{compactMoney(Math.abs(delta))}
                    </span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        {rows.length > SPEND_ROWS && (
          <div className="muted chart-foot">and {rows.length - SPEND_ROWS} smaller funds</div>
        )}
      </div>
    </>
  )
}

// ---- pace ---------------------------------------------------------------------

/**
 * One fund's month on a single bar: the budget is the shaded band, what has
 * been spent is the solid fill, and the month-end projection is the dashed
 * extension. Past the budget line, the fill turns red.
 */
function PaceBar({ w }) {
  const end = w.projected ?? w.spent
  const scale = Math.max(w.available, w.spent, end, 1) * 1.04
  const pct = (v) => `${Math.min(100, (v / scale) * 100)}%`
  const within = Math.min(w.spent, w.available)
  return (
    <div className="pace-bar" aria-hidden="true">
      <div className="budget" style={{ width: pct(w.available) }} />
      {w.projected != null && <div className="projected" style={{ width: pct(w.projected) }} />}
      <div className="spent" style={{ width: pct(within) }} />
      {w.spent > w.available && (
        <div className="spent over" style={{ left: pct(w.available), width: `calc(${pct(w.spent)} - ${pct(w.available)})` }} />
      )}
      <div className="budget-line" style={{ left: pct(w.available) }} />
    </div>
  )
}

export function PaceSection({ month, pace, compact = false }) {
  if (month !== thisMonth()) {
    if (compact) return null
    return (
      <>
        <div className="sec-head"><h2>Spending pace</h2></div>
        <div className="card muted">Pace is only tracked for the current month.</div>
      </>
    )
  }
  if (compact && pace.length === 0) return null

  return (
    <>
      <div className="sec-head">
        <h2>{compact ? 'Heads up' : 'Spending pace'}</h2>
        <span className="sub">funds over, or on pace to go over, this month</span>
        {compact && <><div className="spacer" /><Link to="/insights" className="btn sm">All insights →</Link></>}
      </div>
      {pace.length === 0
        ? <div className="card muted">Every fund is on pace.</div>
        : (
          <div className={`card insight-list ${compact ? '' : 'roomy'}`}>
            {pace.map(w => (
              <div key={w.fund_id} className="insight-row">
                <div className="insight-main">
                  <Link to={`/funds/${w.fund_id}`} className="name">{w.fund_name}</Link>
                  <span className={`tag ${w.status === 'over' ? 'bad' : 'warn'}`}>
                    {w.status === 'over' ? 'over' : 'on pace to go over'}
                  </span>
                </div>
                {!compact && <PaceBar w={w} />}
                <div className="insight-detail">
                  {w.status === 'over'
                    ? <>{fmt(w.spent)} spent of {fmt(w.available)} — {fmt(w.spent - w.available)} over</>
                    : <>{fmt(w.spent)} spent of {fmt(w.available)} · heading for {fmt(w.projected)}</>}
                  {w.top_merchants.length > 0 && (
                    <span className="muted"> · mostly {w.top_merchants.map(m => `${m.merchant} (${fmt(m.spent)})`).join(', ')}</span>
                  )}
                </div>
              </div>
            ))}
            {!compact && (
              <div className="chart-legend pace-legend">
                <span><i className="sw spent" />spent</span>
                <span><i className="sw over" />over budget</span>
                <span><i className="sw proj" />projected by month end</span>
                <span><i className="sw line" />budget</span>
              </div>
            )}
          </div>
        )}
    </>
  )
}

// ---- goals --------------------------------------------------------------------

function Ring({ value, size = 76, stroke = 8, tone = 'accent' }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, value))
  return (
    <svg className={`ring ${tone}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} className="track" strokeWidth={stroke} fill="none" />
      <circle
        cx={size / 2} cy={size / 2} r={r} className="fill" strokeWidth={stroke} fill="none"
        strokeDasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle">{Math.round(v * 100)}%</text>
    </svg>
  )
}

function GoalPaceSection({ goals }) {
  if (goals.length === 0) return null
  return (
    <>
      <div className="sec-head">
        <h2>Goal pacing</h2>
        <span className="sub">at the rate money has gone in over the last three months</span>
      </div>
      <div className="goal-grid">
        {goals.map(g => {
          const progress = g.target > 0 ? g.balance / g.target : 0
          const tone = g.on_track === false ? 'bad' : g.remaining <= 0 ? 'good' : 'accent'
          return (
            <div key={g.fund_id} className="card goal-card">
              <Ring value={progress} tone={tone} />
              <div className="goal-body">
                <div className="insight-main">
                  <Link to={`/funds/${g.fund_id}`} className="name">{g.name}</Link>
                  {g.on_track === true && <span className="tag good">on track</span>}
                  {g.on_track === false && <span className="tag bad">behind</span>}
                </div>
                <div className="goal-amount">
                  <span className="num">{fmt(g.balance)}</span>
                  <span className="muted"> of {fmt(g.target)}</span>
                </div>
                <div className="insight-detail">{goalLine(g)}</div>
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

function goalLine(g) {
  if (g.remaining <= 0) return `Done — ${fmt(g.target)} reached.`
  if (g.avg_monthly <= 0) {
    return `Nothing has gone in lately${g.required_monthly ? ` — ${fmt(g.required_monthly)}/mo gets you there by ${dateLabel(g.target_date)}` : ''}.`
  }
  let line = `At ${fmt(g.avg_monthly)}/mo → ${monthLabel(g.projected_month)}`
  if (g.required_monthly != null) {
    const gap = g.required_monthly - g.avg_monthly
    line += gap > 0
      ? `. ${fmt(gap)}/mo more finishes by ${dateLabel(g.target_date)}.`
      : `, ahead of ${dateLabel(g.target_date)}.`
  } else {
    line += '.'
  }
  return line
}

// ---- subscriptions ------------------------------------------------------------

function SubscriptionsSection({ subs }) {
  const total = subs.reduce((s, x) => s + x.monthly, 0)
  const max = Math.max(...subs.map(s => s.monthly), 1)
  return (
    <>
      <div className="sec-head">
        <h2>Subscriptions</h2>
        <span className="sub">
          {subs.length > 0
            ? `${subs.length} recurring · ${fmt(total)}/mo · ${fmt(total * 12)}/yr`
            : 'charges that recur monthly at a steady price'}
        </span>
      </div>
      {subs.length === 0
        ? <div className="card muted">No recurring charges found.</div>
        : (
          <div className="card insight-list roomy">
            {subs.map(s => (
              <div key={s.merchant} className="insight-row">
                <div className="insight-main">
                  <span className="name">{s.merchant}</span>
                  {s.is_new && <span className="tag warn">new</span>}
                  {s.previous_amount != null && <span className="tag bad">price up</span>}
                  <div className="spacer" />
                  <span className="num sub-cost">{fmt(s.monthly)}/mo</span>
                </div>
                <div className="sub-bar" aria-hidden="true">
                  <div style={{ width: `${(s.monthly / max) * 100}%` }} />
                </div>
                <div className="insight-detail muted">
                  {s.previous_amount != null && <>was {fmt(s.previous_amount)} · </>}
                  {fmt(s.annual)}/yr · {Math.round((s.monthly / total) * 100)}% of subscriptions · last charged {dateLabel(s.last_charged)}
                </div>
              </div>
            ))}
          </div>
        )}
    </>
  )
}

function aiError(e) {
  if (e?.status === 503) return AI_OFF
  if (e?.status === 502) return 'The AI model didn’t answer. Try again in a moment.'
  return String(e?.detail ?? e?.message ?? e)
}
