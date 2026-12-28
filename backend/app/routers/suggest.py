from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from .. import schemas
from ..db import get_db
from ..services.suggest import rank_funds, suggest_fund

router = APIRouter(prefix="/suggest", tags=["suggest"])


@router.post("", response_model=schemas.SuggestResponse)
def suggest(body: schemas.SuggestRequest, db: Session = Depends(get_db)):
    fund_id, fund_name, source = suggest_fund(db, body.merchant)
    return {"fund_id": fund_id, "fund_name": fund_name, "source": source}


@router.get("/funds", response_model=schemas.FundPicksResponse)
def fund_picks(
    merchant: str = "",
    limit: int = Query(4, ge=1, le=10),
    db: Session = Depends(get_db),
):
    """A short, ranked list of funds for the transaction picker. A GET so the
    frontend can cache it as a read alongside the fund list."""
    fund_ids, source = rank_funds(db, merchant, limit)
    return {"fund_ids": fund_ids, "source": source}
