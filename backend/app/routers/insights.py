"""Insights: overspend pace, subscriptions, goal pacing, and the AI recap and Q&A.

`GET /insights` is computed from the ledger and always works. The two POSTs ask
the OpenRouter model to write about those numbers; without OPENROUTER_API_KEY
they return 503, and a provider failure is a 502 rather than a 500, so the page
can say "the model didn't answer" instead of "the app broke". Nothing here
writes to the ledger.
"""

import logging
from dataclasses import asdict

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from .. import schemas
from ..db import get_db
from ..month import parse_month_or_current
from ..services import insights, insights_ai, openrouter

log = logging.getLogger(__name__)

router = APIRouter(prefix="/insights", tags=["insights"])

_DISABLED = "AI insights are disabled; set OPENROUTER_API_KEY to enable them"


@router.get("", response_model=schemas.InsightsOut)
def get_insights(
    month: str | None = Query(None, description="YYYY-MM or YYYY-MM-DD"),
    db: Session = Depends(get_db),
):
    m = parse_month_or_current(month)
    return {
        "month": m,
        "ai_enabled": openrouter.available(),
        "pace": [asdict(w) for w in insights.pace_warnings(db, m)],
        "subscriptions": [asdict(s) for s in insights.subscriptions(db)],
        "goals": [asdict(g) for g in insights.goal_pacing(db, m)],
        "spending": insights.spending_comparison(db, m),
    }


def _ask_model(fn):
    try:
        return fn()
    except openrouter.OpenRouterDisabled:
        raise HTTPException(503, _DISABLED) from None
    except (httpx.HTTPError, KeyError, IndexError, ValueError) as e:
        log.warning("OpenRouter call failed: %s", type(e).__name__)
        raise HTTPException(502, "the AI model did not answer; try again") from None


@router.post("/recap", response_model=schemas.RecapOut)
def recap(
    month: str | None = Query(None, description="YYYY-MM or YYYY-MM-DD"),
    db: Session = Depends(get_db),
):
    m = parse_month_or_current(month)
    text = _ask_model(lambda: insights_ai.write_recap(db, m))
    return {"month": m, "text": text}


@router.post("/ask", response_model=schemas.AskOut)
def ask(body: schemas.AskIn, db: Session = Depends(get_db)):
    text = _ask_model(lambda: insights_ai.answer(db, body.question.strip()))
    return {"answer": text}
