from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.db import get_db
from app.schemas import AccountIn
from app.security import get_current_user
from app.services.account_service import AccountService

router = APIRouter(prefix="/accounts", tags=["accounts"])


@router.get("/")
def list_accounts(db: Session = Depends(get_db), user=Depends(get_current_user)):
    return AccountService(db).list_for(user)


@router.post("/")
def create_account(payload: AccountIn, db: Session = Depends(get_db), user=Depends(get_current_user)):
    return AccountService(db).create(user, payload.name)


@router.get("/{account_id}")
def get_account(account_id: int, db: Session = Depends(get_db)):
    return AccountService(db).get(account_id)
