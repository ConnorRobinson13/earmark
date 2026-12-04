import { useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import { api, fmt } from '../api'
import { keys, useResource } from '../resource'
import ErrorCard from '../components/ErrorCard'
import { thisMonth } from '../components/MonthSelector'
import { dateLabel, monthLabel } from '../format'

/**
 * What the ledger says about the month.
 *
 * Three readings come straight from the backend's arithmetic — overspend pace,
 * subscriptions, goal pacing — and two are written by the AI model from those
 * same numbers: the monthly recap and answers to questions. The AI parts are
 * buttons rather than page-load reads, because each one is a paid model call
 * and takes a few seconds; the arithmetic loads with the page.
 */
export default function Insights() {
  const { month } = useOutletContext()
  const { data, error } = useResource(keys.insights(month))

  if (error) return <ErrorCard error={error} />
  if (!data) return <div className="muted">Loading…</div>

  return (
    <div className="insights">
      <AskBox enabled={data.ai_enabled} />
      <RecapCard month={month} enabled={data.ai_enabled} />
      <PaceSection month={month} pace={data.pace} />
      <GoalPaceSection goals={data.goals} />
      <SubscriptionsSection subs={data.subscriptions} />
    </div>
  )
}

const AI_OFF = 'Set OPENROUTER_API_KEY on the server to turn this on.'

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
        {err && <div className="bad small">{aiError(err)}</div>}
        {answer && (
          <div className="ask-answer">
            <div className="small muted">{asked}</div>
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
        <button className="btn sm" onClick={write} disabled={!enabled || busy}>
          {busy ? 'Writing…' : text ? 'Rewrite' : 'Write recap'}
        </button>
      </div>
      <div className="card">
        {text
          ? <p className="recap-text">{text}</p>
          : <div className="muted small">{enabled ? 'A plain-English summary of the month, written from your numbers.' : AI_OFF}</div>}
        {err && <div className="bad small">{aiError(err)}</div>}
      </div>
    </>
  )
}

export function PaceSection({ month, pace, compact = false }) {
  if (month !== thisMonth()) {
    if (compact) return null
    return (
      <>
        <div className="sec-head"><h2>Spending pace</h2></div>
        <div className="card muted small">Pace is only tracked for the current month.</div>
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
        ? <div className="card muted small">Every fund is on pace.</div>
        : (
          <div className="card insight-list">
            {pace.map(w => (
              <div key={w.fund_id} className="insight-row">
                <div className="insight-main">
                  <Link to={`/funds/${w.fund_id}`} className="name">{w.fund_name}</Link>
                  <span className={`tag ${w.status === 'over' ? 'bad' : 'warn'}`}>
                    {w.status === 'over' ? 'over' : 'on pace to go over'}
                  </span>
                </div>
                <div className="insight-detail small">
                  {w.status === 'over'
                    ? <>{fmt(w.spent)} spent of {fmt(w.available)} — {fmt(w.spent - w.available)} over</>
                    : <>{fmt(w.spent)} spent of {fmt(w.available)} · heading for {fmt(w.projected)}</>}
                  {w.top_merchants.length > 0 && (
                    <span className="muted"> · mostly {w.top_merchants.map(m => `${m.merchant} (${fmt(m.spent)})`).join(', ')}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
    </>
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
      <div className="card insight-list">
        {goals.map(g => (
          <div key={g.fund_id} className="insight-row">
            <div className="insight-main">
              <span className="name">{g.name}</span>
              {g.on_track === true && <span className="tag good">on track</span>}
              {g.on_track === false && <span className="tag bad">behind</span>}
            </div>
            <div className="insight-detail small">{goalLine(g)}</div>
          </div>
        ))}
      </div>
    </>
  )
}

function goalLine(g) {
  if (g.remaining <= 0) return `Done — ${fmt(g.target)} reached.`
  const have = `${fmt(g.balance)} of ${fmt(g.target)}`
  if (g.avg_monthly <= 0) {
    return `${have}. Nothing has gone in lately${g.required_monthly ? ` — ${fmt(g.required_monthly)}/mo gets you there by ${dateLabel(g.target_date)}` : ''}.`
  }
  let line = `${have} at ${fmt(g.avg_monthly)}/mo → ${monthLabel(g.projected_month)}`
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

function SubscriptionsSection({ subs }) {
  const total = subs.reduce((s, x) => s + x.monthly, 0)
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
        ? <div className="card muted small">No recurring charges found.</div>
        : (
          <div className="card insight-list">
            {subs.map(s => (
              <div key={s.merchant} className="insight-row">
                <div className="insight-main">
                  <span className="name">{s.merchant}</span>
                  {s.is_new && <span className="tag warn">new</span>}
                  {s.previous_amount != null && <span className="tag bad">price up</span>}
                  <div className="spacer" />
                  <span className="num">{fmt(s.monthly)}/mo</span>
                </div>
                <div className="insight-detail small muted">
                  {s.previous_amount != null && <>was {fmt(s.previous_amount)} · </>}
                  {fmt(s.annual)}/yr · last charged {dateLabel(s.last_charged)}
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
