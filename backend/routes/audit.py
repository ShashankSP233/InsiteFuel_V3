from datetime import date, datetime

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from backend.dependencies import get_db, require_roles
from backend.models.audit_log import AuditLog
from backend.models.user import User, UserRole
from backend.services.audit_service import build_audit_query, enrich_audit_rows


class AuditLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int | None
    user_name: str | None = None
    action: str
    category: str = "other"
    entity: str
    entity_id: int | None
    old_values: dict | None
    new_values: dict | None
    reason: str | None
    details: str | None
    created_at: datetime
    context: dict = {}
    refs: dict[str, str | None] = {}


router = APIRouter(
    prefix="/api/audit",
    tags=["Audit"],
)


@router.get("", response_model=list[AuditLogResponse])
def get_audit_logs(
    action: str | None = Query(default=None),
    entity: str | None = Query(default=None),
    entity_id: int | None = Query(default=None),
    user_id: int | None = Query(default=None),
    category: str | None = Query(default=None),
    from_date: date | None = Query(default=None),
    to_date: date | None = Query(default=None),
    vessel_id: int | None = Query(default=None),
    shift_id: int | None = Query(default=None),
    search: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    query = (
        build_audit_query(
            action=action,
            entity=entity,
            entity_id=entity_id,
            user_id=user_id,
            category=category,
            from_date=from_date,
            to_date=to_date,
            vessel_id=vessel_id,
            shift_id=shift_id,
            search=search,
        )
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .offset(offset)
        .limit(limit)
    )

    return enrich_audit_rows(db, db.scalars(query).all())
