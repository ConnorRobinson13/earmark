import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderApp, emptyDashboard, shellRoutes } from '../test/renderApp'
import { api } from '../api'
import { ApiError, keys } from '../resource'
import { thisMonth, shiftMonth } from '../components/MonthSelector'

const MONTH = thisMonth()

const INSIGHTS = {
  month: MONTH,
  ai_enabled: true,
  pace: [
    {
      fund_id: 3, fund_name: 'Dining', status: 'over', spent: '130.00', available: '100.00',
      projected: null, top_merchants: [{ merchant: 'Taco Stand', spent: '130.00', count: 4 }],
    },
    {
      fund_id: 1, fund_name: 'Groceries', status: 'at_risk', spent: '250.00', available: '400.00',
      projected: '516.67', top_merchants: [],
    },
  ],
  subscriptions: [
    {
      merchant: 'StreamCo', monthly: '18.00', annual: '216.00', last_charged: '2026-11-08',
      first_seen: '2026-06-08', charges: 6, is_new: false, previous_amount: '16.00',
    },
    {
      merchant: 'NoteApp', monthly: '20.00', annual: '240.00', last_charged: '2026-11-02',
      first_seen: '2026-09-02', charges: 3, is_new: true, previous_amount: null,
    },
  ],
  goals: [
    {
      fund_id: 7, name: 'Index fund', goal_type: 'savings', target: '20000.00', balance: '2000.00',
      remaining: '18000.00', avg_monthly: '1000.00', months_to_go: 18, projected_month: '2028-05-01',
      target_date: null, required_monthly: null, on_track: null,
    },
    {
      fund_id: 5, name: 'Car', goal_type: 'savings', target: '6000.00', balance: '1500.00',
      remaining: '4500.00', avg_monthly: '500.00', months_to_go: 9, projected_month: '2027-08-01',
      target_date: '2027-05-31', required_monthly: '750.00', on_track: false,
    },
  ],
  spending: [
    { fund: 'Rent', this_month: '1500.00', last_month: '1500.00' },
    { fund: 'Fuel', this_month: '180.00', last_month: '120.00' },
    { fund: '529', this_month: '0', last_month: '50.00' },
  ],
}

function routes(overrides = {}) {
  return {
    ...shellRoutes({ dashboard: emptyDashboard() }),
    [keys.insights(MONTH)]: INSIGHTS,
    ...overrides,
  }
}

afterEach(() => vi.restoreAllMocks())

describe('Insights', () => {
  it('shows pace, goal pacing and subscriptions from the ledger read', async () => {
    renderApp(routes(), { route: '/insights' })

    expect(await screen.findByText('Dining')).toBeTruthy()
    expect(screen.getByText(/\$30\.00 over/)).toBeTruthy()
    expect(screen.getByText(/mostly Taco Stand/)).toBeTruthy()
    expect(screen.getByText(/heading for \$516\.67/)).toBeTruthy()

    expect(screen.getByText(/At \$1,000\.00\/mo → May 2028/)).toBeTruthy()
    expect(screen.getByText('behind')).toBeTruthy()
    expect(screen.getByText(/\$250\.00\/mo more finishes by May 31, 2027/)).toBeTruthy()

    expect(screen.getByText('price up')).toBeTruthy()
    expect(screen.getByText('new')).toBeTruthy()
    expect(screen.getByText(/2 recurring · \$38\.00\/mo/)).toBeTruthy()
  })

  it('charts spending by fund against last month', async () => {
    renderApp(routes(), { route: '/insights' })

    expect(await screen.findByText('Where the money went')).toBeTruthy()
    expect(screen.getByText('Fuel')).toBeTruthy()
    // A fund named like a number stays a name.
    expect(screen.getByText('529')).toBeTruthy()
    expect(screen.getByText('+$60')).toBeTruthy()
    // Headline total sums the chart.
    expect(screen.getByText('$1,680.00')).toBeTruthy()
    expect(screen.getByText(/▲ 1% vs/)).toBeTruthy()
  })

  it('writes a recap on request, not on page load', async () => {
    const recap = vi.spyOn(api.insights, 'recap').mockResolvedValue({ month: MONTH, text: 'A quiet month.' })
    renderApp(routes(), { route: '/insights' })

    await screen.findByText('Dining')
    expect(recap).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Write recap' }))
    expect(await screen.findByText('A quiet month.')).toBeTruthy()
    expect(recap).toHaveBeenCalledWith(MONTH)
  })

  it('answers a question', async () => {
    const ask = vi.spyOn(api.insights, 'ask').mockResolvedValue({ answer: 'You spent $130.00.' })
    renderApp(routes(), { route: '/insights' })

    fireEvent.change(await screen.findByLabelText('Question'), { target: { value: 'Dining this month?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))

    expect(await screen.findByText('You spent $130.00.')).toBeTruthy()
    expect(ask).toHaveBeenCalledWith('Dining this month?')
  })

  it('says when the model did not answer', async () => {
    vi.spyOn(api.insights, 'ask').mockRejectedValue(new ApiError(502, { detail: 'x' }, '/insights/ask'))
    renderApp(routes(), { route: '/insights' })

    fireEvent.change(await screen.findByLabelText('Question'), { target: { value: 'hi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText(/didn’t answer/)).toBeTruthy()
  })

  it('disables the AI parts when no key is configured', async () => {
    renderApp(routes({ [keys.insights(MONTH)]: { ...INSIGHTS, ai_enabled: false } }), { route: '/insights' })

    await screen.findByText('Dining')
    expect(screen.getByRole('button', { name: 'Write recap' }).disabled).toBe(true)
    expect(screen.getByLabelText('Question').disabled).toBe(true)
  })

  it('only tracks pace in the current month', async () => {
    const previous = shiftMonth(MONTH, -1)
    renderApp(routes({
      [keys.dashboard(previous)]: emptyDashboard({ month: previous }),
      [keys.insights(previous)]: { ...INSIGHTS, month: previous, pace: [] },
    }), { route: '/insights' })

    await screen.findByText('Dining')
    fireEvent.click(screen.getByLabelText('Previous month'))
    await waitFor(() => expect(screen.getByText(/only tracked for the current month/)).toBeTruthy())
  })
})

describe('Dashboard pace panel', () => {
  it('shows funds at risk and links to the insights page', async () => {
    renderApp({
      ...routes(),
      [keys.accounts()]: [],
      [keys.pendingSettlements(MONTH)]: [],
    })

    expect(await screen.findByText('Heads up')).toBeTruthy()
    expect(screen.getByText('Dining')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'All insights →' })).toBeTruthy()
  })

  it('stays out of the way when every fund is on pace', async () => {
    renderApp({
      ...routes({ [keys.insights(MONTH)]: { ...INSIGHTS, pace: [] } }),
      [keys.accounts()]: [],
      [keys.pendingSettlements(MONTH)]: [],
    })

    await screen.findByText('Funds')
    expect(screen.queryByText('Heads up')).toBe(null)
  })
})
