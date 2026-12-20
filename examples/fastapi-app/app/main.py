from fastapi import FastAPI
from app.routers import accounts, transactions, auth

app = FastAPI(title="Ledger API")
app.include_router(auth.router, prefix="/api")
app.include_router(accounts.router, prefix="/api")
app.include_router(transactions.router, prefix="/api")


@app.get("/health")
def health():
    return {"status": "ok"}
