"""Insights: the ledger readings and the AI recap / questions built on them.

The readings (pace, subscriptions, goal pacing) are deterministic, so these pin
the rules that decide what gets flagged — including what must *not* be: a rent
payment on the 1st is not a fund "on pace" to blow up, and a weekly coffee is
not a subscription. The AI endpoints are tested against a fake provider: gated
on the key, a provider failure is a 502, and what is sent is the ledger figures.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from app.models import Fund, FundKind, GoalType, Transaction

OLD = datetime(2020, 1, 1, tzinfo=UTC)
MARCH = date(2026, 3, 1)
MID_MARCH = date(2026, 3, 15)


def _fund(s, name, *, kind=FundKind.operational, **kw):
    f = Fund(name=name, kind=kind, created_at=OLD, **kw)
    s.add(f)
    s.flush()
    return f


def _tx(s, fund, amount, day, *, type="expense", merchant=""):
    s.add(
        Transaction(
            fund_id=fund.id if fund else None,
            type=type,
            amount=Decimal(str(amount)),
            date=day,
            merchant=merchant,
        )
    )


def _session():
    from app.db import new_session

    return new_session()


# --- pace -----------------------------------------------------------------------


def _pace_seed():
    """Groceries: a habit of small purchases, on pace to overrun.
    Rent: one payment on the 1st, the whole budget — must not be flagged.
    Dining: already spent more than it had."""
    with _session() as s:
        groceries = _fund(s, "Groceries")
        rent = _fund(s, "Rent")
        dining = _fund(s, "Dining")
        # Three months of grocery habit: five trips a month.
        for month in (12, 1, 2):
            year = 2025 if month == 12 else 2026
            _tx(s, groceries, 100, date(year, month, 1), type="assignment")
            for d in range(1, 6):
                _tx(s, groceries, -20, date(year, month, d * 4), merchant="Grocer")
        _tx(s, groceries, 400, MARCH, type="assignment")
        _tx(s, groceries, -150, date(2026, 3, 3), merchant="Warehouse")
        _tx(s, groceries, -100, date(2026, 3, 10), merchant="Grocer")

        _tx(s, rent, 1500, MARCH, type="assignment")
        _tx(s, rent, -1500, MARCH, merchant="Landlord")

        _tx(s, dining, 100, MARCH, type="assignment")
        _tx(s, dining, -130, date(2026, 3, 8), merchant="Taco Stand")
        s.commit()


def test_pace_flags_overruns_and_leaves_bills_alone(client):
    from app.services import insights

    _pace_seed()
    with _session() as s:
        warnings = insights.pace_warnings(s, MARCH, today=MID_MARCH)

    by_name = {w.fund_name: w for w in warnings}
    assert set(by_name) == {"Groceries", "Dining"}

    # Over comes first, and carries no projection: it has already happened.
    assert warnings[0].fund_name == "Dining"
    assert by_name["Dining"].status == "over"
    assert by_name["Dining"].projected is None

    g = by_name["Groceries"]
    assert g.status == "at_risk"
    # $250 by day 15 of 31 → about $516 by month end, against $400.
    assert g.projected == Decimal("516.67")
    assert [m["merchant"] for m in g.top_merchants] == ["Warehouse", "Grocer"]


def test_pace_is_only_for_the_current_month(client):
    from app.services import insights

    _pace_seed()
    with _session() as s:
        assert insights.pace_warnings(s, MARCH, today=date(2026, 4, 2)) == []


def test_pace_holds_off_projecting_early_in_the_month(client):
    from app.services import insights

    _pace_seed()
    with _session() as s:
        early = insights.pace_warnings(s, MARCH, today=date(2026, 3, 3))
    # Dining is already over, so it still shows; Groceries is not projected yet.
    assert [w.fund_name for w in early] == ["Dining"]


# --- subscriptions --------------------------------------------------------------


def _subs_seed():
    with _session() as s:
        f = _fund(s, "Subscriptions")
        food = _fund(s, "Food")
        # Steady monthly bill.
        for m in range(1, 7):
            _tx(s, f, -15.49, date(2026, m, 8), merchant="STREAMCO.COM")
        # Price rise on the latest charge.
        for m in range(1, 6):
            _tx(s, f, -10.99, date(2026, m, 12), merchant="Tunes #4821")
        _tx(s, f, -11.99, date(2026, 6, 12), merchant="Tunes #4821")
        # New: first seen within the last 100 days.
        for m in (4, 5, 6):
            _tx(s, f, -20.00, date(2026, m, 2), merchant="NoteApp")
        # Weekly habit, not a bill.
        for m in range(1, 7):
            for d in (3, 10, 17, 24):
                _tx(s, food, -6.50, date(2026, m, d), merchant="Coffee Spot")
        # Cancelled: last charge long ago.
        for m in (1, 2, 3):
            _tx(s, f, -9.99, date(2026, m, 20), merchant="OldStream")
        # Recurring but the price is all over the place.
        for m, amt in zip(range(1, 7), (40, 120, 15, 90, 33, 70), strict=True):
            _tx(s, food, -amt, date(2026, m, 5), merchant="Warehouse")
        s.commit()


def test_subscriptions_find_steady_monthly_charges(client):
    from app.services import insights

    _subs_seed()
    with _session() as s:
        subs = insights.subscriptions(s, today=date(2026, 6, 20))

    by_name = {x.merchant: x for x in subs}
    assert set(by_name) == {"NoteApp", "STREAMCO.COM", "Tunes #4821"}
    # Most expensive first.
    assert [x.merchant for x in subs][0] == "NoteApp"

    assert by_name["NoteApp"].is_new
    assert not by_name["STREAMCO.COM"].is_new
    assert by_name["STREAMCO.COM"].annual == Decimal("185.88")

    tunes = by_name["Tunes #4821"]
    assert tunes.monthly == Decimal("11.99")
    assert tunes.previous_amount == Decimal("10.99")
    assert by_name["STREAMCO.COM"].previous_amount is None


def test_merchant_names_fold_store_numbers_and_case():
    from app.services.insights import _normalize_merchant

    assert _normalize_merchant("TUNES  #4821") == _normalize_merchant("tunes")
    assert _normalize_merchant("Gas Mart 57444") == "gas mart"


# --- goal pacing ----------------------------------------------------------------


def test_goal_pacing_averages_from_the_first_contribution(client):
    from app.services import insights

    with _session() as s:
        goal = _fund(
            s,
            "Index fund",
            kind=FundKind.goal,
            goal_type=GoalType.savings,
            target=10000,
        )
        car = _fund(
            s,
            "Car",
            kind=FundKind.goal,
            goal_type=GoalType.savings,
            target=6000,
            target_date=date(2026, 8, 31),
        )
        # Started in January; nothing in December must not drag the average down.
        _tx(s, goal, 1000, date(2026, 1, 1), type="assignment")
        _tx(s, goal, 2000, date(2026, 2, 1), type="assignment")
        _tx(s, car, 500, date(2025, 12, 1), type="assignment")
        _tx(s, car, 500, date(2026, 1, 1), type="assignment")
        _tx(s, car, 500, date(2026, 2, 1), type="assignment")
        s.commit()

    with _session() as s:
        paces = {g.name: g for g in insights.goal_pacing(s, MARCH)}

    b = paces["Index fund"]
    assert b.avg_monthly == Decimal("1500.00")
    assert b.remaining == Decimal("7000")
    # 7000 / 1500 → 5 months, March counted as the first.
    assert b.months_to_go == 5
    assert b.projected_month == date(2026, 7, 1)
    assert b.on_track is None

    c = paces["Car"]
    # 4500 left over March–August is 750/month; 500/month is behind.
    assert c.required_monthly == Decimal("750.00")
    assert c.on_track is False


# --- API ------------------------------------------------------------------------


class _Reply:
    def __init__(self, content):
        self._content = content

    def raise_for_status(self):
        pass

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


@pytest.fixture()
def model(monkeypatch):
    from app.services import openrouter

    calls = []

    def fake(url, *, headers=None, json=None, timeout=None):
        assert "openrouter.ai" in url
        calls.append(json)
        return _Reply("You spent $130.00 at Taco Stand.")

    monkeypatch.setattr(openrouter.httpx, "post", fake)
    monkeypatch.setattr(openrouter.settings, "openrouter_api_key", "test-key")
    return calls


def test_get_insights_shape(client):
    _pace_seed()
    r = client.get("/insights?month=2026-03")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {
        "month",
        "ai_enabled",
        "pace",
        "subscriptions",
        "goals",
        "spending",
    }
    # Not the current month, so there is no pace to report.
    assert body["pace"] == []
    # March spend beside February's, biggest first.
    spending = {r["fund"]: r for r in body["spending"]}
    assert [r["fund"] for r in body["spending"]] == ["Rent", "Groceries", "Dining"]
    assert Decimal(spending["Groceries"]["this_month"]) == Decimal("250")
    assert Decimal(spending["Groceries"]["last_month"]) == Decimal("100")


def test_ai_endpoints_are_gated_off_without_a_key(client, monkeypatch):
    from app.services import openrouter

    def boom(*a, **k):
        raise AssertionError("no request may go out without a key")

    monkeypatch.setattr(openrouter.httpx, "post", boom)
    monkeypatch.setattr(openrouter.settings, "openrouter_api_key", "")
    assert client.get("/insights").json()["ai_enabled"] is False
    assert client.post("/insights/recap").status_code == 503
    assert client.post("/insights/ask", json={"question": "hi"}).status_code == 503


def test_recap_sends_the_ledger_figures(client, model):
    _pace_seed()
    r = client.post("/insights/recap?month=2026-03")
    assert r.status_code == 200
    assert r.json()["text"] == "You spent $130.00 at Taco Stand."

    sent = model[0]["messages"][1]["content"]
    assert '"month": "2026-03-01"' in sent
    assert "Taco Stand" in sent


def test_ask_answers_and_bounds_the_question(client, model):
    r = client.post("/insights/ask", json={"question": "How much on dining?"})
    assert r.status_code == 200
    assert r.json()["answer"].startswith("You spent")
    assert "How much on dining?" in model[0]["messages"][1]["content"]

    assert client.post("/insights/ask", json={"question": ""}).status_code == 422
    assert client.post("/insights/ask", json={"question": "x" * 501}).status_code == 422


def test_a_provider_failure_is_a_502(client, monkeypatch):
    import httpx
    from app.services import openrouter

    def down(*a, **k):
        raise httpx.ConnectError("unreachable")

    monkeypatch.setattr(openrouter.httpx, "post", down)
    monkeypatch.setattr(openrouter.settings, "openrouter_api_key", "test-key")
    assert client.post("/insights/ask", json={"question": "hi"}).status_code == 502


def test_question_context_lists_spend_largest_first(client):
    from app.services import insights_ai

    _pace_seed()
    with _session() as s:
        ctx = insights_ai.question_context(s, today=MID_MARCH)

    march = ctx["spend_by_fund_by_month"]["2026-03"]
    assert [f["fund"] for f in march["funds_largest_first"]] == [
        "Rent",
        "Groceries",
        "Dining",
    ]
    assert march["total"] == "1880.00"
