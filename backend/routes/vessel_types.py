from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from backend.dependencies import db_session, get_current_user, require_roles
from backend.models.user import User, UserRole
from backend.models.vessel_type import VesselType
from backend.schemas.vessel_type import (
    VesselTypeCreate,
    VesselTypeResponse,
    VesselTypeUpdate,
)
from backend.services.vessel_type_service import (
    create_vessel_type,
    list_vessel_types,
    set_vessel_type_active,
)


router = APIRouter(
    prefix="/api/vessel-types",
    tags=["Vessel Types"],
)


@router.get("", response_model=list[VesselTypeResponse])
def get_vessel_types(
    db: Session = Depends(db_session),
    _: User = Depends(get_current_user),
):
    return list_vessel_types(db)


@router.post(
    "",
    response_model=VesselTypeResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_vessel_type(
    payload: VesselTypeCreate,
    db: Session = Depends(db_session),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    try:
        row = create_vessel_type(
            db,
            name=payload.name,
            created_by_user_id=current_user.id,
        )
        db.commit()
        db.refresh(row)
        return row
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.put("/{vessel_type_id}", response_model=VesselTypeResponse)
def update_vessel_type(
    vessel_type_id: int,
    payload: VesselTypeUpdate,
    db: Session = Depends(db_session),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    row = db.get(VesselType, vessel_type_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vessel type not found.")

    set_vessel_type_active(
        db,
        row,
        is_active=payload.is_active,
        updated_by_user_id=current_user.id,
    )
    db.commit()
    db.refresh(row)
    return row
