from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from backend.dependencies import db_session, get_current_user, require_roles
from backend.models.engine import EngineEvent
from backend.models.shift import Shift
from backend.models.user import User, UserRole
from backend.schemas.engine import (
    EngineEventCreate,
    EngineEventAdminUpdate,
    EngineEventDeleteRequest,
    EngineEventResponse,
)
from backend.services.engine_service import EngineService
from backend.services.impact_service import preview_response
from backend.services.ownership import ensure_can_correct, is_admin


router = APIRouter(
    prefix="/api/engine",
    tags=["Engine"],
)


@router.post(
    "/event",
    response_model=EngineEventResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_engine_event(
    data: EngineEventCreate,
    db: Session = Depends(db_session),
    current_user: User = Depends(get_current_user),
):
    try:
        event = EngineService.create_engine_event(
            db=db,
            equipment_id=data.equipment_id,
            shift_id=data.shift_id,
            start_time=data.start_time,
            stop_time=data.stop_time,
            lph_rate=data.lph_rate,
            created_by_user_id=current_user.id,
            consumption=data.consumption,
            remarks=data.remarks,
        )

        db.commit()
        db.refresh(event)

        return event

    except ValueError as exc:
        db.rollback()

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


@router.post(
    "/shift/{shift_id}/events",
    response_model=EngineEventResponse,
    status_code=status.HTTP_201_CREATED,
)
def admin_create_engine_event(
    shift_id: int,
    data: EngineEventCreate,
    dry_run: bool = False,
    db: Session = Depends(db_session),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    if data.shift_id != shift_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Request shift_id does not match the selected shift.",
        )

    def action():
        return EngineService.create_engine_event(
            db=db,
            equipment_id=data.equipment_id,
            shift_id=shift_id,
            start_time=data.start_time,
            stop_time=data.stop_time,
            lph_rate=data.lph_rate,
            created_by_user_id=current_user.id,
            consumption=data.consumption,
            remarks=data.remarks,
            reconcile_downstream=data.reconcile_downstream or dry_run,
        )

    if dry_run:
        return preview_response(db, action)
    try:
        event = action()
        db.commit()
        db.refresh(event)
        return event
    except ValueError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


def _ensure_can_correct_event(db: Session, user: User, event_id: int) -> None:
    event = db.get(EngineEvent, event_id)
    if event is None:
        raise ValueError("Engine event not found")
    ensure_can_correct(
        db, user, created_by_user_id=event.created_by_user_id,
        shift=db.get(Shift, event.shift_id), what="engine events",
    )


@router.put(
    "/shift/{shift_id}/events/{event_id}",
    response_model=EngineEventResponse,
)
def admin_update_engine_event(
    shift_id: int,
    event_id: int,
    data: EngineEventAdminUpdate,
    dry_run: bool = False,
    db: Session = Depends(db_session),
    current_user: User = Depends(get_current_user),
):
    """Correct an engine event: any event for admins, own events otherwise."""
    def action():
        _ensure_can_correct_event(db, current_user, event_id)
        return EngineService.update_engine_event(
            db=db,
            event_id=event_id,
            shift_id=shift_id,
            equipment_id=data.equipment_id,
            start_time=data.start_time,
            stop_time=data.stop_time,
            lph_rate=data.lph_rate,
            consumption=data.consumption,
            remarks=data.remarks,
            corrected_by_user_id=current_user.id,
            reason=data.reason,
            reconcile_downstream=is_admin(current_user) and (data.reconcile_downstream or dry_run),
        )

    if dry_run:
        return preview_response(db, action)
    try:
        event = action()
        db.commit()
        db.refresh(event)
        return event
    except ValueError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


@router.delete(
    "/shift/{shift_id}/events/{event_id}",
    response_model=dict,
)
def admin_delete_engine_event(
    shift_id: int,
    event_id: int,
    data: EngineEventDeleteRequest,
    dry_run: bool = False,
    db: Session = Depends(db_session),
    current_user: User = Depends(get_current_user),
):
    """Delete an engine event: any event for admins, own events otherwise."""
    def action():
        _ensure_can_correct_event(db, current_user, event_id)
        EngineService.delete_engine_event(
            db=db,
            event_id=event_id,
            shift_id=shift_id,
            deleted_by_user_id=current_user.id,
            reason=data.reason,
            reconcile_downstream=is_admin(current_user) and (data.reconcile_downstream or dry_run),
        )

    if dry_run:
        return preview_response(db, action)
    try:
        action()
        db.commit()
        return {"deleted": True, "event_id": event_id}
    except ValueError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )

@router.get(
    "/events",
    response_model=list[EngineEventResponse],
)
def get_engine_events(
    shift_id: int | None = None,
    equipment_id: int | None = None,
    db: Session = Depends(db_session),
    current_user: User = Depends(get_current_user),
):
    return EngineService.get_engine_events(
        db=db,
        shift_id=shift_id,
        equipment_id=equipment_id,
    )

@router.get(
    "/event/{event_id}",
    response_model=EngineEventResponse,
)
def get_engine_event(
    event_id: int,
    db: Session = Depends(db_session),
    current_user: User = Depends(get_current_user),
):
    try:
        return EngineService.get_engine_event(
            db=db,
            event_id=event_id,
        )

    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        )
