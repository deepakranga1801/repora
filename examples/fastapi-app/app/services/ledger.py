from app.models import Transaction, Account


def post_transaction(db, account_id, amount):
    account = db.query(Account).get(account_id)
    if account is None:
        raise ValueError("unknown account")
    if amount == 0:
        raise ValueError("empty transaction")
    tx = Transaction(account_id=account_id, amount=amount)
    db.add(tx)
    db.commit()
    return tx
