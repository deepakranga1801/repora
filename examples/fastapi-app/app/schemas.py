from pydantic import BaseModel


class AccountIn(BaseModel):
    name: str


class TransactionIn(BaseModel):
    account_id: int
    amount: float
