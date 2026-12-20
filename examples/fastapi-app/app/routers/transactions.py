from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.db import get_db
from app.schemas import TransactionIn
from app.services.ledger import post_transaction
from app.tasks import reconcile_account

router = APIRouter(prefix="/transactions")


@router.post("/")
def create_transaction(payload: TransactionIn, db: Session = Depends(get_db)):
    tx = post_transaction(db, payload.account_id, payload.amount)
    reconcile_account.delay(payload.account_id)
    return tx
