import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import FundPicker from './FundPicker'
import { ApiError, ResourceProvider, createResourceStore, createStubAdapter, keys } from '../resource'
import { fund } from '../test/renderApp'

const FUNDS = [
  fund({ id: 1, name: 'Groceries', available_this_month: 120 }),
  fund({ id: 2, name: 'Dining', available_this_month: -5 }),
  fund({ id: 3, name: 'Gas' }),
  fund({ id: 4, name: 'Rent' }),
  fund({ id: 5, name: 'Fun' }),
  fund({ id: 6, name: 'Gifts' }),
]

function Harness({ initial = '', onChange = () => {}, ...props }) {
  const [value, setValue] = useState(initial)
  return (
    <FundPicker
      funds={FUNDS}
      value={value}
      onChange={id => { setValue(id); onChange(id) }}
      {...props}
    />
  )
}

function mount(picks, props = {}) {
  const store = createResourceStore(createStubAdapter({ [keys.fundPicks('Costco')]: picks }))
  return render(
    <ResourceProvider store={store}>
      <Harness merchant="Costco" {...props} />
    </ResourceProvider>,
  )
}

const bigButtons = () =>
  [...document.querySelectorAll('.fund-top .fund-top-name')].map(n => n.textContent)

describe('FundPicker', () => {
  it('shows the suggestion first, then the ranking, capped at four', async () => {
    mount({ fund_ids: [3, 1, 4, 5, 6], source: 'vector' }, { suggestedId: 1 })

    expect(await screen.findByText('More funds (2)')).toBeTruthy()
    expect(bigButtons()).toEqual(['Groceries', 'Gas', 'Rent', 'Fun'])
    // Each big button says what the fund has left, flagged when overspent.
    expect(screen.getByText('$120.00 left')).toBeTruthy()
  })

  it('reports a pick, and a "More funds" pick joins the big buttons', async () => {
    const onChange = vi.fn()
    mount({ fund_ids: [1], source: 'history' }, { onChange })

    fireEvent.click(await screen.findByText('More funds (5)'))
    fireEvent.click(screen.getByRole('button', { name: 'Dining' }))

    expect(onChange).toHaveBeenCalledWith('2')
    expect(bigButtons()).toEqual(['Groceries', 'Dining'])
    expect(document.querySelector('.fund-top-avail.neg').textContent).toBe('-$5.00 left')
    expect(screen.getByText('More funds (4)')).toBeTruthy()
  })

  it('shows every fund as before when there is no ranking', async () => {
    mount({ fund_ids: [], source: 'usage' })
    await screen.findByText('Groceries')
    expect(document.querySelectorAll('.fund-pill').length).toBe(6)
    expect(screen.queryByText(/More funds/)).toBeNull()
  })

  it('shows every fund when the ranking fails to load', async () => {
    mount(new ApiError(500, 'boom', keys.fundPicks('Costco')))
    await screen.findByText('Gifts')
    expect(document.querySelectorAll('.fund-pill').length).toBe(6)
  })
})
