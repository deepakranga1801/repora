from celery import Celery
import httpx
from app.db import SessionLocal
from app.models import Transaction

celery_app = Celery("ledger", broker="redis://localhost:6379/0")


@celery_app.task
def reconcile_account(account_id):
    db = SessionLocal()
    total = sum(t.amount for t in db.query(Transaction).filter(Transaction.account_id == account_id))
    httpx.post("https://audit.example.com/api/reconciliations", json={"account": account_id, "total": float(total)})
    return total
