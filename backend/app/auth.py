from datetime import datetime, timedelta, timezone
from typing import Literal
import uuid
import bcrypt
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.app.config import get_settings
from backend.app.db import User, get_db


router = APIRouter(tags=["auth"])
bearer_scheme = HTTPBearer(auto_error=False)

DietMode = Literal["veg", "jain", "eggetarian", "nonveg"]


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))
    except Exception:
        return False


def create_jwt_token(user_id: str, email: str) -> str:
    settings = get_settings()
    exp = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    return jwt.encode(
        {"sub": user_id, "email": email, "exp": exp},
        settings.jwt_secret,
        algorithm=settings.jwt_algorithm,
    )


def decode_user_from_token(token: str, db: Session) -> User | None:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        user_id = payload.get("sub")
        if not user_id:
            return None
        return db.query(User).filter(User.id == user_id).first()
    except JWTError:
        return None


def decode_user_from_bearer(auth_header: str | None, db: Session) -> User | None:
    if not auth_header or not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header.split(" ", 1)[1].strip()
    if not token:
        return None
    return decode_user_from_token(token, db)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if not credentials or not credentials.credentials:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing bearer token")
    user = decode_user_from_token(credentials.credentials, db)
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")
    return user


def serialize_user(user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "address": user.address,
        "city": user.city,
        "diet": user.diet,
        "allergens": user.allergens,
        "default_budget": user.default_budget,
    }


class SignupRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=4, max_length=128)
    address: str = "Indiranagar, Bengaluru"
    city: str = "Bengaluru"
    diet: DietMode = "veg"
    allergens: list[str] = Field(default_factory=list)
    default_budget: int = Field(default=500, ge=50)


class LoginRequest(BaseModel):
    email: str
    password: str


class ProfileUpdateRequest(BaseModel):
    name: str | None = None
    address: str | None = None
    city: str | None = None
    diet: DietMode | None = None
    allergens: list[str] | None = None
    default_budget: int | None = Field(default=None, ge=50)


class EvalTokenRequest(BaseModel):
    diet: DietMode = "veg"
    allergens: list[str] = Field(default_factory=list)
    city: str = "Bengaluru"
    budget: int = Field(default=500, ge=50)


@router.post("/api/auth/signup", status_code=status.HTTP_201_CREATED)
def signup(req: SignupRequest, db: Session = Depends(get_db)):
    email = req.email.strip().lower()
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="Email already registered")

    user = User(
        name=req.name.strip(),
        email=email,
        password_hash=hash_password(req.password),
        address=req.address.strip(),
        city=req.city.strip(),
        diet=req.diet,
        default_budget=req.default_budget,
    )
    user.allergens = req.allergens
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"token": create_jwt_token(user.id, user.email), "user": serialize_user(user)}


@router.post("/api/auth/login")
def login(req: LoginRequest, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == req.email.strip().lower()).first()
    if not user or not verify_password(req.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")
    return {"token": create_jwt_token(user.id, user.email), "user": serialize_user(user)}


@router.get("/api/auth/me")
def me(current_user: User = Depends(get_current_user)):
    return serialize_user(current_user)


@router.put("/api/auth/profile")
def update_profile(
    req: ProfileUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if req.name is not None:
        current_user.name = req.name.strip()
    if req.address is not None:
        current_user.address = req.address.strip()
    if req.city is not None:
        current_user.city = req.city.strip()
    if req.diet is not None:
        current_user.diet = req.diet
    if req.allergens is not None:
        current_user.allergens = req.allergens
    if req.default_budget is not None:
        current_user.default_budget = req.default_budget

    db.commit()
    db.refresh(current_user)
    return serialize_user(current_user)


@router.post("/api/eval/token")
def create_eval_token(req: EvalTokenRequest, db: Session = Depends(get_db)):
    """Create an isolated fresh user with the exact profile and return a valid JWT."""
    uid = f"usr_eval_{uuid.uuid4().hex[:10]}"
    email = f"{uid}@eval.twiggy.local"
    user = User(
        id=uid,
        name=f"Eval User ({req.diet})",
        email=email,
        password_hash=hash_password("eval-secret"),
        address=f"Central {req.city}",
        city=req.city,
        diet=req.diet,
        default_budget=req.budget,
    )
    user.allergens = req.allergens
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"token": create_jwt_token(user.id, user.email), "user": serialize_user(user)}
