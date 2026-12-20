from passlib.context import CryptContext
from app.models import User

pwd = CryptContext(schemes=["bcrypt"])


def authenticate(db, email, password):
    user = db.query(User).filter(User.email == email).first()
    if not user or not pwd.verify(password, user.hashed_password):
        return None
    return {"access_token": str(user.id)}
