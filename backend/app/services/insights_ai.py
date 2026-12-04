"""The two insights that need a model: the monthly recap and "ask your money".

Both work the same way. The numbers are gathered here from the ledger — the
same deterministic readings the insights page shows — and handed to the model
as facts. The model writes prose around them; it is told to use only the figures
it was given, and nothing it says is ever written back to the ledger.

What leaves the server: fund, goal, account and merchant names with their
amounts. Account numbers, Plaid ids and raw bank payloads are never included.
Gated on OPENROUTER_API_KEY like auto-sort: no key, no outbound request.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Account
from ..month import current_month, month_bounds, previous_month
from . import insights, openrouter
from .balances import (
    active_funds_in_month,
    enrich_funds,
    goals_saved_in_month,
    gross_spent_in_month,
    planned_income_for_month,
    untagged_income_in_month,
)

# A recap or an answer is a few paragraphs; give a slow model room to write
# them, but not so much that a wedged provider hangs the page.
AI_TIMEOUT = 60.0

# Longest question accepted. Long enough for a real question, short enough that
# the endpoint is not a free general-purpose prompt.
MAX_QUESTION = 500

# Months of per-fund spend handed over for a question.
HISTORY_MONTHS = 6

Disabled = openrouter.OpenRouterDisabled


def _money(d: Decimal | None) -> str | None:
    return None if d is None else f"{Decimal(d):.2f}"


def _subs_facts(subs: list[insights.Subscription]) -> dict:
    return {
        "total_monthly": _money(sum((s.monthly for s in subs), Decimal("0"))),
        "total_annual": _money(sum((s.annual for s in subs), Decimal("0"))),
        "items": [
            {
                "merchant": s.merchant,
                "monthly": _money(s.monthly),
                "annual": _money(s.annual),
                "new": s.is_new,
                "previous_amount": _money(s.previous_amount),
            }
            for s in subs
        ],
    }


def _goal_facts(goals: list[insights.GoalPace]) -> list[dict]:
    return [
        {
            "name": g.name,
            "type": g.goal_type,
            "target": _money(g.target),
            "balance": _money(g.balance),
            "avg_monthly_lately": _money(g.avg_monthly),
            "projected_finish_month": g.projected_month.isoformat()
            if g.projected_month
            else None,
            "deadline": g.target_date.isoformat() if g.target_date else None,
            "needed_monthly_for_deadline": _money(g.required_monthly),
        }
        for g in goals
    ]


def recap_facts(db: Session, month: date, today: date | None = None) -> dict:
    """Everything the recap is allowed to talk about, as plain JSON-able data."""
    today = today or date.today()
    prev = previous_month(month)
    first, nxt = month_bounds(month)
    now = insights.spend_by_fund(db, month)
    before = insights.spend_by_fund(db, prev)
    changes = sorted(
        (
            {
                "fund": name,
                "this_month": _money(now.get(name, Decimal("0"))),
                "last_month": _money(before.get(name, Decimal("0"))),
                "change": _money(
                    now.get(name, Decimal("0")) - before.get(name, Decimal("0"))
                ),
            }
            for name in set(now) | set(before)
        ),
        key=lambda c: -abs(Decimal(c["change"])),
    )[:8]

    funds = enrich_funds(db, active_funds_in_month(db, month), month=month)
    over = [
        {
            "fund": f.name,
            "spent": _money(f.net_spent_this_month),
            "available": _money(f.available_this_month),
        }
        for f in funds
        if f.kind.value == "operational"
        and f.net_spent_this_month > f.available_this_month + Decimal("0.005")
        and f.net_spent_this_month > 0
    ]
    goal_moves = [
        {"goal": f.name, "assigned_this_month": _money(f.assigned_this_month)}
        for f in funds
        if f.kind.value == "goal" and f.assigned_this_month
    ]
    return {
        "month": month.isoformat(),
        "month_in_progress": month == current_month(today),
        "as_of": today.isoformat(),
        "income": _money(untagged_income_in_month(db, month)),
        "planned_income": _money(planned_income_for_month(db, month)),
        "spent": _money(gross_spent_in_month(db, month)),
        "spent_last_month": _money(gross_spent_in_month(db, prev)),
        "saved_into_goals": _money(goals_saved_in_month(db, month)),
        "biggest_fund_changes_vs_last_month": changes,
        "overspent_funds": over,
        "goal_contributions": goal_moves,
        "top_merchants": [
            {**m, "spent": _money(m["spent"])}
            for m in insights.top_merchants(db, first, nxt, limit=8)
        ],
        "subscriptions": _subs_facts(insights.subscriptions(db, today)),
        "goals": _goal_facts(insights.goal_pacing(db, month)),
    }


_RECAP_SYSTEM = (
    "You write a short monthly recap for a personal zero-based budget. Use only "
    "the figures in the JSON you are given; never invent or estimate a number "
    "that is not there. Write 4 to 6 plain sentences in the second person, no "
    "headings, no bullet points, no markdown. Lead with the most notable thing: "
    "a fund that ran over, a big change from last month, or a merchant driving "
    "spend. Mention goal progress if there was any. If month_in_progress is "
    "true, say the month is not over yet. Finish with one sentence naming one or "
    "two subscriptions worth reconsidering, preferring new ones and price rises, "
    "with their monthly cost — or skip that sentence if there are none. Dollar "
    "amounts like $1,234.56."
)


def write_recap(db: Session, month: date, today: date | None = None) -> str:
    facts = recap_facts(db, month, today)
    return openrouter.complete(
        [
            {"role": "system", "content": _RECAP_SYSTEM},
            {"role": "user", "content": json.dumps(facts, default=str)},
        ],
        timeout=AI_TIMEOUT,
    )


def question_context(db: Session, today: date | None = None) -> dict:
    """The snapshot a question is answered from."""
    today = today or date.today()
    month = current_month(today)
    funds = enrich_funds(db, active_funds_in_month(db, month), month=month)

    # Biggest first, with the month's total worked out here. Handed an
    # unordered map, the model picked the wrong "most spent" fund; sorting and
    # summing on our side leaves it less arithmetic to get wrong.
    history = {}
    m = month
    for _ in range(HISTORY_MONTHS):
        by_fund = sorted(
            insights.spend_by_fund(db, m).items(), key=lambda kv: (-kv[1], kv[0])
        )
        history[m.isoformat()[:7]] = {
            "total": _money(sum((v for _, v in by_fund), Decimal("0"))),
            "funds_largest_first": [
                {"fund": k, "spent": _money(v)} for k, v in by_fund
            ],
        }
        m = previous_month(m)

    accounts = db.scalars(select(Account).order_by(Account.type, Account.name)).all()
    return {
        "today": today.isoformat(),
        "funds_this_month": [
            {
                "name": f.name,
                "kind": f.kind.value,
                "category": f.category,
                "goal_type": f.goal_type.value if f.goal_type else None,
                "target": _money(f.target),
                "balance": _money(f.balance),
                "assigned_this_month": _money(f.assigned_this_month),
                "spent_this_month": _money(f.net_spent_this_month),
            }
            for f in funds
        ],
        "spend_by_fund_by_month": history,
        "top_merchants_last_90_days": [
            {**x, "spent": _money(x["spent"])}
            for x in insights.top_merchants(
                db, today - timedelta(days=90), today + timedelta(days=1), limit=25
            )
        ],
        "subscriptions": _subs_facts(insights.subscriptions(db, today)),
        "goals": _goal_facts(insights.goal_pacing(db, month)),
        "accounts": [
            {
                "name": a.name,
                "type": a.type.value,
                "balance": _money(a.current_balance),
                "last_updated": a.last_synced_at.date().isoformat()
                if a.last_synced_at
                else None,
            }
            for a in accounts
        ],
        "this_month": {
            "income": _money(untagged_income_in_month(db, month)),
            "planned_income": _money(planned_income_for_month(db, month)),
            "spent": _money(gross_spent_in_month(db, month)),
        },
    }


_ASK_SYSTEM = (
    "You answer questions about the user's own budget. The JSON you are given is "
    "a snapshot of their data; answer only from it. If the answer is not in the "
    "data, say so plainly rather than guessing. Spending figures are net of "
    "refunds and positive when money was spent. Funds are envelopes in a "
    "zero-based budget; goals are savings, debt or contribution targets. Be "
    "brief: two to five sentences, plain text, no markdown, dollar amounts like "
    "$1,234.56. Do the arithmetic carefully."
)


def answer(db: Session, question: str, today: date | None = None) -> str:
    context = question_context(db, today)
    return openrouter.complete(
        [
            {"role": "system", "content": _ASK_SYSTEM},
            {
                "role": "user",
                "content": f"Data:\n{json.dumps(context, default=str)}\n\n"
                f"Question: {question}",
            },
        ],
        timeout=AI_TIMEOUT,
    )
