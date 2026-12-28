import { useState } from 'react'
import { fmt } from '../api'
import { keys, useResource } from '../resource'

const TOP = 4

/**
 * Chooses the fund a transaction goes to: a few big buttons for the likeliest
 * funds, and every other fund one tap away behind "More funds".
 *
 * The short list is the server's ranking for `merchant` (similar past
 * transactions, then this merchant's history, then recent spending), with
 * `suggestedId` — the inbox's own suggestion — pinned first. The fund already
 * chosen always shows as a big button, so picking one from "More funds"
 * collapses the list without hiding what you picked.
 *
 * The ranking is a convenience: while it loads, or if it fails, or if there is
 * no history yet, the picker shows every fund the way it always has.
 *
 * `value` and `onChange` speak fund ids as strings, as the views keep them.
 */
export default function FundPicker({ funds, value, onChange, merchant = '', suggestedId = null }) {
  const picksRes = useResource(keys.fundPicks(merchant))
  const [expanded, setExpanded] = useState(false)

  const byId = new Map(funds.map(f => [String(f.id), f]))
  const ranked = [suggestedId, ...(picksRes.data?.fund_ids ?? [])]
    .filter(id => id != null)
    .map(String)
  const top = [...new Set(ranked)].filter(id => byId.has(id)).slice(0, TOP)
  if (value && byId.has(value) && !top.includes(value)) top.push(value)

  if (top.length === 0) {
    return <PillList funds={funds} value={value} onPick={onChange} />
  }

  const rest = funds.filter(f => !top.includes(String(f.id)))

  return (
    <div className="fund-picker-v2">
      <div className="fund-tops" role="group" aria-label="Likely funds">
        {top.map(id => {
          const f = byId.get(id)
          return (
            <button
              key={id}
              type="button"
              className={`fund-top ${id === value ? 'selected' : ''}`}
              aria-pressed={id === value}
              onClick={() => onChange(id)}
            >
              <span className="fund-top-name">{f.name}</span>
              <span className={`fund-top-avail ${Number(f.available_this_month) < 0 ? 'neg' : ''}`}>
                {fmt(f.available_this_month)} left
              </span>
            </button>
          )
        })}
      </div>

      {rest.length > 0 && (
        <>
          <button
            type="button"
            className="fund-more"
            aria-expanded={expanded}
            onClick={() => setExpanded(e => !e)}
          >
            {expanded ? 'Fewer funds' : `More funds (${rest.length})`}
          </button>
          {expanded && (
            <PillList
              funds={rest}
              value={value}
              onPick={id => { onChange(id); setExpanded(false) }}
            />
          )}
        </>
      )}
    </div>
  )
}

function PillList({ funds, value, onPick }) {
  return (
    <div className="fund-picker">
      {funds.map(f => (
        <button
          key={f.id}
          type="button"
          className={`fund-pill ${String(f.id) === value ? 'selected' : ''}`}
          onClick={() => onPick(String(f.id))}
        >
          {f.name}
        </button>
      ))}
    </div>
  )
}
