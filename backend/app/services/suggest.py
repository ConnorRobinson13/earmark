"""Fund suggestion: nearest past transaction by embedding, computed locally."""

from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.orm import Session

from .embeddings import backfill_missing_embeddings, embed_text_or_none

VECTOR_MATCH_THRESHOLD = 0.35  # cosine distance — lower means more similar


def suggest_fund(db: Session, merchant: str) -> tuple[int | None, str | None, str]:
    """Return (fund_id, fund_name, source) where source ∈ {"vector","none"}.

    There is no hosted-model fallback. Suggestions come from local embeddings
    alone, so nothing about a transaction leaves the machine here. The AI
    auto-sort in services/autosort.py is a separate, opt-in path (OpenRouter).
    """
    merchant = (merchant or "").strip()
    if not merchant:
        return None, None, "none"

    vec = embed_text_or_none(merchant)
    if vec is not None:
        # Writes leave `embedding` NULL so posting doesn't wait on Ollama, which
        # makes recent transactions invisible to the search below — a neighbour
        # that isn't embedded is a neighbour we can't find. Catch them up first.
        # Only reached when the call above just succeeded, so the model is up.
        backfill_missing_embeddings()

        # nearest past transaction by cosine distance with a tagged fund
        row = db.execute(
            text(
                """
                SELECT t.fund_id, f.name, t.embedding <=> CAST(:vec AS vector) AS dist
                FROM transactions t
                JOIN funds f ON f.id = t.fund_id
                WHERE t.embedding IS NOT NULL AND t.fund_id IS NOT NULL
                ORDER BY t.embedding <=> CAST(:vec AS vector) ASC
                LIMIT 1
                """
            ),
            {"vec": str(vec)},
        ).first()
        if row and row.dist is not None and row.dist <= VECTOR_MATCH_THRESHOLD:
            return row.fund_id, row.name, "vector"

    return None, None, "none"


# How many past transactions the ranked search reads before collapsing them to
# distinct funds. Generous on purpose: one fund can own most of the nearest
# rows, and we want the runners-up too.
_RANK_NEIGHBOURS = 50
# How far back "funds you use a lot" looks.
_RECENT_DAYS = 90


def rank_funds(db: Session, merchant: str, limit: int = 4) -> tuple[list[int], str]:
    """The funds most likely to fit `merchant`, best first, for the picker's
    short list. Returns (fund_ids, source) with source ∈ {"vector","history","usage"},
    naming where the first pick came from.

    Three passes, each filling slots the one before left open:
      1. funds of past transactions that embed close to `merchant` (as
         `suggest_fund`, but keeping the runners-up);
      2. funds this merchant name was filed under before, most often first —
         works with no embedding model running;
      3. funds with the most spending lately, so an unknown merchant (or an
         empty Quick Add) still gets a useful short list.
    Archived funds never appear.
    """
    merchant = (merchant or "").strip()
    picks: list[int] = []
    source = "usage"

    def take(ids, src):
        nonlocal source
        for fid in ids:
            if len(picks) >= limit:
                return
            if fid not in picks:
                if not picks:
                    source = src
                picks.append(fid)

    vec = embed_text_or_none(merchant) if merchant else None
    if vec is not None:
        backfill_missing_embeddings()
        rows = db.execute(
            text(
                """
                SELECT t.fund_id, t.embedding <=> CAST(:vec AS vector) AS dist
                FROM transactions t
                JOIN funds f ON f.id = t.fund_id
                WHERE t.embedding IS NOT NULL AND t.fund_id IS NOT NULL
                  AND f.archived_at IS NULL
                ORDER BY t.embedding <=> CAST(:vec AS vector) ASC
                LIMIT :n
                """
            ),
            {"vec": str(vec), "n": _RANK_NEIGHBOURS},
        ).all()
        take(
            (
                r.fund_id
                for r in rows
                if r.dist is not None and r.dist <= VECTOR_MATCH_THRESHOLD
            ),
            "vector",
        )

    if merchant and len(picks) < limit:
        rows = db.execute(
            text(
                """
                SELECT t.fund_id
                FROM transactions t
                JOIN funds f ON f.id = t.fund_id
                WHERE lower(t.merchant) = lower(:merchant)
                  AND t.type IN ('expense', 'income')
                  AND f.archived_at IS NULL
                GROUP BY t.fund_id
                ORDER BY count(*) DESC, max(t.date) DESC
                """
            ),
            {"merchant": merchant},
        ).all()
        take((r.fund_id for r in rows), "history")

    if len(picks) < limit:
        rows = db.execute(
            text(
                """
                SELECT t.fund_id
                FROM transactions t
                JOIN funds f ON f.id = t.fund_id
                WHERE t.type = 'expense'
                  AND t.date >= CURRENT_DATE - CAST(:days AS integer)
                  AND f.archived_at IS NULL
                GROUP BY t.fund_id
                ORDER BY count(*) DESC, max(t.date) DESC
                """
            ),
            {"days": _RECENT_DAYS},
        ).all()
        take((r.fund_id for r in rows), "usage")

    return picks, source
