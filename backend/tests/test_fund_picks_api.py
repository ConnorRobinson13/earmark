"""The transaction picker's short list: GET /suggest/funds.

Tests run with no embedding model, so these pin the two passes that work
without one — this merchant's own history, then recent spending — and the
rules that hold across all three: best first, no repeats, no archived funds.
"""

from __future__ import annotations

from datetime import date, timedelta


def a_fund(client, name: str) -> int:
    return client.post("/funds", json={"name": name}).json()["id"]


def spend(client, fund_id: int, merchant: str, days_ago: int = 1) -> None:
    r = client.post(
        "/transactions/quick-add",
        json={
            "fund_id": fund_id,
            "amount": "10.00",
            "date": (date.today() - timedelta(days=days_ago)).isoformat(),
            "merchant": merchant,
        },
    )
    assert r.status_code == 201, r.text


def picks(client, merchant: str = "", **params) -> dict:
    r = client.get("/suggest/funds", params={"merchant": merchant, **params})
    assert r.status_code == 200, r.text
    return r.json()


def test_empty_ledger_gives_an_empty_list(client):
    a_fund(client, "Groceries")
    assert picks(client, "Trader Joes") == {"fund_ids": [], "source": "usage"}


def test_merchant_history_comes_first_most_used_first(client):
    groceries = a_fund(client, "Groceries")
    dining = a_fund(client, "Dining")
    gas = a_fund(client, "Gas")
    for _ in range(3):
        spend(client, gas, "Shell")  # the most-used fund overall
    spend(client, dining, "Trader Joes")
    spend(client, groceries, "Trader Joes")
    spend(client, groceries, "trader joes")  # case doesn't split history

    out = picks(client, "Trader Joes")
    assert out["source"] == "history"
    # This merchant's funds first, by how often; recent spending fills the rest.
    assert out["fund_ids"] == [groceries, dining, gas]


def test_unknown_merchant_falls_back_to_recent_spending(client):
    groceries = a_fund(client, "Groceries")
    gas = a_fund(client, "Gas")
    old = a_fund(client, "Old habit")
    spend(client, groceries, "A")
    spend(client, gas, "B")
    spend(client, gas, "C")
    spend(client, old, "D", days_ago=200)  # outside the recent window

    out = picks(client, "Never seen before")
    assert out == {"fund_ids": [gas, groceries], "source": "usage"}
    # An empty merchant (a fresh Quick Add) gets the same list.
    assert picks(client)["fund_ids"] == [gas, groceries]


def test_limit_and_archived_funds(client):
    ids = [a_fund(client, f"Fund {i}") for i in range(5)]
    for n, fid in enumerate(ids):
        for _ in range(n + 1):
            spend(client, fid, "Shop")
    client.delete(f"/funds/{ids[-1]}")  # archive the most-used one

    out = picks(client, "Shop", limit=2)
    assert out["fund_ids"] == [ids[3], ids[2]]
