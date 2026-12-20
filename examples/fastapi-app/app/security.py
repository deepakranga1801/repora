from fastapi import Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
from jose import jwt

oauth2 = OAuth2PasswordBearer(tokenUrl="/api/auth/token")
SECRET_KEY = "change-me-in-production-9f8a7b6c5d4e3f2a1b0c"


def get_current_user(token: str = Depends(oauth2)):
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=["HS256"])
    except Exception:
        raise HTTPException(status_code=401)
    return payload["sub"]
