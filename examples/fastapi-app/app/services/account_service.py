from app.models import Account


class AccountService:
    def __init__(self, db):
        self.db = db

    def list_for(self, user):
        return self.db.query(Account).filter(Account.owner_id == user).all()

    def create(self, user, name):
        account = Account(name=name, owner_id=user)
        self.db.add(account)
        self.db.commit()
        return account

    def get(self, account_id):
        return self.db.query(Account).get(account_id)
