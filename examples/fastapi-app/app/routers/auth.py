from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.db import get_db
from app.services import user_service

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/token")
def login(email: str, password: str, db: Session = Depends(get_db)):
    return user_service.authenticate(db, email, password)
