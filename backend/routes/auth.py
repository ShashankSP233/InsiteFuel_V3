from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.config import settings
from backend.models.user import User
from backend.services.audit_service import AuditService
from backend.services.auth_service import (
    change_own_password,
    check_credentials,
    create_session,
    purge_expired_sessions,
)
from backend.services.login_guard import LoginGuard

from backend.dependencies import (
    db_session,
    get_authenticated_session,
    get_current_user,
)
from backend.models.session import Session as UserSession

router = APIRouter(
    prefix="/api/auth",
    tags=["Authentication"],
)

login_guard = LoginGuard(
    max_failures=settings.login_max_failures,
    address_factor=settings.login_address_failure_factor,
    window_seconds=settings.login_window_minutes * 60,
)


class LoginRequest(BaseModel):
    username: str
    password: str


class LoginResponse(BaseModel):
    session_token: str
    expires_at: str
    user_id: int
    username: str
    role: str
    full_name: str | None


class PasswordChangeRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


def _too_many_attempts(retry_after: int) -> HTTPException:
    minutes = max(1, -(-retry_after // 60))
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=(
            "Too many failed sign-in attempts. "
            f"Try again in {minutes} minute{'s' if minutes != 1 else ''}."
        ),
        headers={"Retry-After": str(retry_after)},
    )


@router.post("/login", response_model=LoginResponse)
def login(
    payload: LoginRequest,
    request: Request,
    db: Session = Depends(db_session),
):
    username = payload.username.strip()
    address = request.client.host if request.client else None

    retry_after = login_guard.retry_after(username, address)
    if retry_after:
        raise _too_many_attempts(retry_after)

    user = check_credentials(db, username, payload.password)

    if user is None:
        login_guard.record_failure(username, address)
        locked_for = login_guard.retry_after(username, address)
        known = db.scalar(select(User.id).where(User.username == username))
        AuditService.log(
            db=db,
            user_id=None,
            action="SIGN_IN_LOCKED" if locked_for else "SIGN_IN_FAILED",
            entity="users",
            entity_id=known,
            new_values={"username": username[:150], "address": address},
            details=(
                "Sign-ins refused for a while after repeated failures."
                if locked_for
                else "Sign-in failed: wrong username or password, or the account is inactive."
            ),
        )
        db.commit()
        if locked_for:
            raise _too_many_attempts(locked_for)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password.",
        )

    login_guard.record_success(username)
    purge_expired_sessions(db)
    session_token, user_session = create_session(
        db,
        user,
    )
    AuditService.log(
        db=db,
        user_id=user.id,
        action="SIGN_IN",
        entity="users",
        entity_id=user.id,
        new_values={"address": address},
        details="Signed in.",
    )

    db.commit()

    return LoginResponse(
        session_token=session_token,
        expires_at=user_session.expires_at.isoformat(),
        user_id=user.id,
        username=user.username,
        role=user.role,
        full_name=user.full_name,
    )


@router.post("/password")
def change_password(
    payload: PasswordChangeRequest,
    authenticated: tuple[User, UserSession] = Depends(get_authenticated_session),
    db: Session = Depends(db_session),
):
    """Change your own password. Your other sessions are signed out."""
    user, user_session = authenticated
    signed_out = change_own_password(
        db, user, user_session, payload.current_password, payload.new_password,
    )
    db.commit()
    return {
        "message": "Password changed."
        + (f" {signed_out} other session(s) were signed out." if signed_out else ""),
    }


@router.post("/logout")
def logout(
    authenticated: tuple[User, UserSession] = Depends(
        get_authenticated_session
    ),
    db: Session = Depends(db_session),
):
    _, user_session = authenticated

    db.delete(user_session)
    db.commit()

    return {
        "message": "Logged out successfully."
    }

@router.get("/me")
def get_me(
    current_user: User = Depends(get_current_user),
):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "role": current_user.role,
        "full_name": current_user.full_name,
        "is_active": current_user.is_active,
        "project_ids": current_user.project_ids,
    }
