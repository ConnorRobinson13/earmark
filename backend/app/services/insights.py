"""Insights: what the ledger says about how the month is going.

Three readings are computed here, straight from the ledger, with no model involved:

* **pace** — operational funds that are already over, or on pace to run over
  before the month ends, with the merchants driving it;
* **subscriptions** — charges that recur about once a month at a steady price,
  with the new ones and the price rises called out;
* **goal pacing** — when each savings or debt goal lands at the rate money has
  actually been going in, and whether that beats its deadline.

They are deterministic on purpose: a warning that a fund is overspent has to be
right, not plausible. The AI features (`insights_ai`) narrate these numbers and
answer questions about them; they never produce a figure of their own.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, literal_column, select
from sqlalchemy.orm import Session

from ..models import Fund, FundKind, GoalType, Transaction
from ..month import (
    current_month,
    days_in_month,
    month_bounds,
    next_month,
    previous_month,
)
from .balances import active_funds_in_month, enrich_funds

# Spend types that count against an operational fund. Same rule as the
# dashboard's headline spend: income on a fund is a reimbursement and offsets.
_SPEND_TYPES = ("expense", "transfer", "income")

# --- pace ---------------------------------------------------------------------

# Too early in the month to extrapolate: three days of groceries say nothing
# about thirty. Funds that are already over are still reported.
PACE_MIN_DAY = 5
# How far past what's available a projection has to land before it is a warning.
PACE_TOLERANCE = Decimal("1.10")
# Ignore pocket change: a $4 fund on pace for $6 is not news.
PACE_MIN_SPENT = Decimal("20")
# Bills are paid in one go near the start of the month, which a straight-line
# projection reads as a fund about to blow up. Only funds that are usually spent
# a little at a time — this many transactions a month, on average, over the last
# three months — are projected.
PACE_MIN_TXNS_PER_MONTH = 4


@dataclass
class PaceWarning:
    fund_id: int
    fund_name: str
    status: str  # "over" (already spent more than available) | "at_risk"
    spent: Decimal
    available: Decimal
    projected: Decimal | None  # straight-line month-end spend; None when "over"
    top_merchants: list[dict] = field(default_factory=list)


def _top_merchants(
    db: Session, fund_id: int, first: date, nxt: date, limit: int = 3
) -> list[dict]:
    rows = db.execute(
        select(Transaction.merchant, func.sum(Transaction.amount), func.count())
        .where(
            Transaction.fund_id == fund_id,
            Transaction.date >= first,
            Transaction.date < nxt,
            Transaction.type == "expense",
        )
        .group_by(Transaction.merchant)
        .order_by(func.sum(Transaction.amount).asc())
        .limit(limit)
    ).all()
    return [
        {"merchant": m or "(no merchant)", "spent": -Decimal(total), "count": n}
        for m, total, n in rows
        if total < 0
    ]


def _txns_per_month(db: Session, fund_ids: list[int], month: date) -> dict[int, float]:
    """Average expense count per month for each fund over the three months
    before `month`."""
    start = previous_month(previous_month(previous_month(month)))
    rows = db.execute(
        select(Transaction.fund_id, func.count())
        .where(
            Transaction.fund_id.in_(fund_ids),
            Transaction.date >= start,
            Transaction.date < month,
            Transaction.type == "expense",
        )
        .group_by(Transaction.fund_id)
    ).all()
    return {fid: n / 3 for fid, n in rows}


def pace_warnings(
    db: Session, month: date, today: date | None = None
) -> list[PaceWarning]:
    """Operational funds that are over, or heading over, in `month`.

    Only the current month has a pace; a past month is settled and a future one
    has not started, so both return nothing.
    """
    today = today or date.today()
    if month != current_month(today):
        return []

    first, nxt = month_bounds(month)
    funds = [
        f for f in active_funds_in_month(db, month) if f.kind == FundKind.operational
    ]
    enriched = enrich_funds(db, funds, month=month)
    habits = _txns_per_month(db, [f.id for f in funds], month)
    elapsed = Decimal(today.day) / Decimal(days_in_month(month))

    out: list[PaceWarning] = []
    for f in enriched:
        spent = f.net_spent_this_month
        available = f.available_this_month
        if spent < PACE_MIN_SPENT:
            continue
        if spent > available + Decimal("0.005"):
            status, projected = "over", None
        elif (
            today.day >= PACE_MIN_DAY
            and available > 0
            and habits.get(f.id, 0) >= PACE_MIN_TXNS_PER_MONTH
        ):
            projected = (spent / elapsed).quantize(Decimal("0.01"))
            if projected <= available * PACE_TOLERANCE:
                continue
            status = "at_risk"
        else:
            continue
        out.append(
            PaceWarning(
                fund_id=f.id,
                fund_name=f.name,
                status=status,
                spent=spent,
                available=available,
                projected=projected,
                top_merchants=_top_merchants(db, f.id, first, nxt),
            )
        )
    # Already-over first, then the biggest projected overrun.
    out.sort(
        key=lambda w: (
            w.status != "over",
            -((w.projected or w.spent) - w.available),
        )
    )
    return out


# --- subscriptions ------------------------------------------------------------

# How far back to look for a charge pattern.
SUBS_LOOKBACK_DAYS = 400
# A subscription has billed in at least this many different months...
SUBS_MIN_MONTHS = 3
# ...about once in each (a coffee shop visited weekly is a habit, not a bill)...
SUBS_MAX_CHARGES_PER_MONTH = 1.5
# ...at a price that holds still: the last three charges within this spread.
SUBS_MAX_SPREAD = Decimal("0.10")
# Still running: billed within this many days.
SUBS_ACTIVE_DAYS = 45
# "New" when the first charge we can see is this recent.
SUBS_NEW_DAYS = 100
# A rise smaller than this is rounding or tax, not a price change.
SUBS_MIN_RISE = Decimal("0.50")


@dataclass
class Subscription:
    merchant: str
    monthly: Decimal  # the most recent charge
    annual: Decimal
    last_charged: date
    first_seen: date
    charges: int
    is_new: bool
    previous_amount: Decimal | None  # set only when the price went up


_TRAILING_NOISE = re.compile(r"[\s#*]*\d[\d\s#*-]*$")


def _normalize_merchant(raw: str) -> str:
    """Fold the variations a bank feed puts on one merchant: case, spacing and a
    trailing store or reference number ("NETFLIX #1234", "netflix  ")."""
    m = " ".join((raw or "").lower().split())
    return _TRAILING_NOISE.sub("", m).strip()


def subscriptions(db: Session, today: date | None = None) -> list[Subscription]:
    """Recurring monthly charges, most expensive first."""
    today = today or date.today()
    since = today - timedelta(days=SUBS_LOOKBACK_DAYS)
    rows = db.execute(
        select(Transaction.merchant, Transaction.date, Transaction.amount)
        .where(
            Transaction.type == "expense",
            Transaction.amount < 0,
            Transaction.date >= since,
            Transaction.date <= today,
        )
        .order_by(Transaction.date.asc(), Transaction.id.asc())
    ).all()

    by_merchant: dict[str, list[tuple[date, Decimal, str]]] = defaultdict(list)
    for merchant, day, amount in rows:
        key = _normalize_merchant(merchant)
        if key:
            by_merchant[key].append((day, -Decimal(amount), merchant))

    out: list[Subscription] = []
    for charges in by_merchant.values():
        months = {(d.year, d.month) for d, _, _ in charges}
        if len(months) < SUBS_MIN_MONTHS:
            continue
        if len(charges) > len(months) * SUBS_MAX_CHARGES_PER_MONTH:
            continue
        last_day = charges[-1][0]
        if (today - last_day).days > SUBS_ACTIVE_DAYS:
            continue
        recent = [a for _, a, _ in charges[-3:]]
        hi, lo = max(recent), min(recent)
        if hi <= 0 or (hi - lo) / hi > SUBS_MAX_SPREAD:
            continue

        latest = charges[-1][1]
        before = charges[-2][1]
        rose = latest - before >= SUBS_MIN_RISE
        first_seen = charges[0][0]
        out.append(
            Subscription(
                merchant=charges[-1][2],
                monthly=latest,
                annual=latest * 12,
                last_charged=last_day,
                first_seen=first_seen,
                charges=len(charges),
                is_new=(today - first_seen).days <= SUBS_NEW_DAYS,
                previous_amount=before if rose else None,
            )
        )
    out.sort(key=lambda s: -s.monthly)
    return out


# --- goal pacing --------------------------------------------------------------

# The average monthly contribution is taken over up to this many complete months
# before the one being viewed, starting from the goal's first contribution in
# that window — so a goal started two months ago is not averaged against zeros.
GOAL_PACE_MONTHS = 3


@dataclass
class GoalPace:
    fund_id: int
    name: str
    goal_type: str
    target: Decimal
    balance: Decimal
    remaining: Decimal
    avg_monthly: Decimal  # 0 when nothing has gone in lately
    months_to_go: int | None  # None when done, or when nothing is going in
    projected_month: date | None
    target_date: date | None
    required_monthly: Decimal | None  # to finish by target_date
    on_track: bool | None  # None without a deadline


def _months_between(a: date, b: date) -> int:
    """Whole months from month `a` to month `b`, counting both ends."""
    return (b.year - a.year) * 12 + (b.month - a.month) + 1


def goal_pacing(db: Session, month: date) -> list[GoalPace]:
    """Savings and debt goals with a target, and when each one lands."""
    goals = [
        f
        for f in active_funds_in_month(db, month)
        if f.kind == FundKind.goal
        and f.target
        and f.goal_type in (GoalType.savings, GoalType.debt)
    ]
    if not goals:
        return []
    enriched = {f.id: f for f in enrich_funds(db, goals, month=month)}

    window_start = month
    for _ in range(GOAL_PACE_MONTHS):
        window_start = previous_month(window_start)
    # A literal, not a bound parameter: Postgres only matches the GROUP BY to
    # the select list when both spell the expression identically.
    bucket = func.date_trunc(literal_column("'month'"), Transaction.date)
    rows = db.execute(
        select(Transaction.fund_id, bucket, func.sum(Transaction.amount))
        .where(
            Transaction.fund_id.in_([g.id for g in goals]),
            Transaction.type == "assignment",
            Transaction.date >= window_start,
            Transaction.date < month,
        )
        .group_by(Transaction.fund_id, bucket)
    ).all()
    per_goal: dict[int, dict[date, Decimal]] = defaultdict(dict)
    for fid, m, total in rows:
        m = m.date() if hasattr(m, "date") else m
        per_goal[fid][m] = Decimal(total)

    out: list[GoalPace] = []
    for g in goals:
        e = enriched[g.id]
        target = Decimal(g.target)
        remaining = max(Decimal("0"), target - e.balance)

        months = per_goal.get(g.id, {})
        active = [m for m, v in months.items() if v > 0]
        if active:
            span = _months_between(min(active), previous_month(month))
            avg = (sum(months.values(), Decimal("0")) / span).quantize(Decimal("0.01"))
        else:
            avg = Decimal("0")
        avg = max(avg, Decimal("0"))

        months_to_go = projected = None
        if remaining > 0 and avg > 0:
            months_to_go = math.ceil(remaining / avg)
            projected = month
            # The month being viewed is the first of the months still to fill.
            for _ in range(months_to_go - 1):
                projected = next_month(projected)

        required = on_track = None
        if g.target_date and remaining > 0:
            left = max(1, _months_between(month, g.target_date))
            required = (remaining / left).quantize(Decimal("0.01"))
            on_track = avg >= required
        elif g.target_date:
            on_track = True

        out.append(
            GoalPace(
                fund_id=g.id,
                name=g.name,
                goal_type=g.goal_type.value,
                target=target,
                balance=e.balance,
                remaining=remaining,
                avg_monthly=avg,
                months_to_go=months_to_go,
                projected_month=projected,
                target_date=g.target_date,
                required_monthly=required,
                on_track=on_track,
            )
        )
    return out


# --- per-fund history, for the recap and for questions -------------------------


def spend_by_fund(db: Session, month: date) -> dict[str, Decimal]:
    """Net spend per operational fund in `month`, positive when spent."""
    first, nxt = month_bounds(month)
    rows = db.execute(
        select(Fund.name, func.sum(Transaction.amount))
        .join(Fund, Fund.id == Transaction.fund_id)
        .where(
            Fund.kind == FundKind.operational,
            Transaction.date >= first,
            Transaction.date < nxt,
            Transaction.type.in_(_SPEND_TYPES),
        )
        .group_by(Fund.name)
    ).all()
    return {name: -Decimal(total) for name, total in rows if total}


def spending_comparison(db: Session, month: date) -> list[dict]:
    """Per-fund spend in `month` beside the month before, biggest first.

    Funds with nothing spent in either month are left out; refunds that net a
    fund below zero show as zero so a bar chart never draws backwards.
    """
    now = spend_by_fund(db, month)
    before = spend_by_fund(db, previous_month(month))
    rows = [
        {
            "fund": name,
            "this_month": max(now.get(name, Decimal("0")), Decimal("0")),
            "last_month": max(before.get(name, Decimal("0")), Decimal("0")),
        }
        for name in set(now) | set(before)
    ]
    rows = [r for r in rows if r["this_month"] or r["last_month"]]
    return sorted(rows, key=lambda r: (-r["this_month"], -r["last_month"], r["fund"]))


def top_merchants(db: Session, first: date, nxt: date, limit: int = 10) -> list[dict]:
    """Biggest merchants by spend between two dates, across every fund."""
    rows = db.execute(
        select(Transaction.merchant, func.sum(Transaction.amount), func.count())
        .where(
            Transaction.date >= first,
            Transaction.date < nxt,
            Transaction.type == "expense",
            Transaction.amount < 0,
        )
        .group_by(Transaction.merchant)
        .order_by(func.sum(Transaction.amount).asc())
        .limit(limit)
    ).all()
    return [
        {"merchant": m or "(no merchant)", "spent": -Decimal(t), "count": n}
        for m, t, n in rows
    ]
