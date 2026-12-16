from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.vessel import Vessel
from backend.models.vessel_type import VesselType
from backend.services.audit_service import AuditService


LEGACY_DREDGER_TYPE = "Dredger"


def effective_requires_dredging_data(name: str | None, flag: bool | None) -> bool:
    """A type's own setting, or the old name rule when it was never set."""
    if flag is not None:
        return flag
    return name == LEGACY_DREDGER_TYPE


def requires_dredging_data(db: Session, vessel_type_name: str | None) -> bool:
    """Whether shifts of a vessel of this type need advancement and dredging hours."""
    if not vessel_type_name:
        return False
    flag = db.scalar(
        select(VesselType.requires_dredging_data).where(VesselType.name == vessel_type_name)
    )
    return effective_requires_dredging_data(vessel_type_name, flag)


def list_vessel_types(db: Session) -> list[dict]:
    counts = dict(
        db.execute(
            select(Vessel.vessel_type, func.count(Vessel.id))
            .group_by(Vessel.vessel_type)
        ).all()
    )
    rows = db.scalars(select(VesselType).order_by(VesselType.name)).all()
    return [
        {
            "id": row.id,
            "name": row.name,
            "is_active": row.is_active,
            "requires_dredging_data": effective_requires_dredging_data(
                row.name, row.requires_dredging_data
            ),
            "vessel_count": counts.get(row.name, 0),
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }
        for row in rows
    ]


def get_vessel_type_by_name(db: Session, name: str) -> VesselType | None:
    # Case-insensitive so "tanker" cannot be added next to "Tanker".
    return db.scalar(
        select(VesselType).where(func.lower(VesselType.name) == name.strip().lower())
    )


def is_active_vessel_type(db: Session, name: str) -> bool:
    row = db.scalar(select(VesselType).where(VesselType.name == name))
    return row is not None and row.is_active


def create_vessel_type(
    db: Session,
    *,
    name: str,
    requires_dredging_data: bool | None = None,
    created_by_user_id: int | None = None,
) -> VesselType:
    name = " ".join(name.split())
    if not name:
        raise ValueError("Vessel type name cannot be empty.")

    if get_vessel_type_by_name(db, name) is not None:
        raise ValueError(f"Vessel type '{name}' already exists.")

    row = VesselType(name=name, is_active=True, requires_dredging_data=requires_dredging_data)
    db.add(row)
    db.flush()

    AuditService.log(
        db=db,
        user_id=created_by_user_id,
        action="CREATE_VESSEL_TYPE",
        entity="vessel_types",
        entity_id=row.id,
        new_values={
            "name": row.name,
            "is_active": row.is_active,
            "requires_dredging_data": row.requires_dredging_data,
        },
    )
    return row


def set_vessel_type_dredging_data(
    db: Session,
    row: VesselType,
    *,
    requires_dredging_data: bool,
    updated_by_user_id: int | None = None,
) -> VesselType:
    old = effective_requires_dredging_data(row.name, row.requires_dredging_data)
    row.requires_dredging_data = requires_dredging_data
    db.flush()

    AuditService.log(
        db=db,
        user_id=updated_by_user_id,
        action="UPDATE_VESSEL_TYPE",
        entity="vessel_types",
        entity_id=row.id,
        old_values={"requires_dredging_data": old},
        new_values={"requires_dredging_data": requires_dredging_data},
    )
    return row


def set_vessel_type_active(
    db: Session,
    row: VesselType,
    *,
    is_active: bool,
    updated_by_user_id: int | None = None,
) -> VesselType:
    old = row.is_active
    row.is_active = is_active
    db.flush()

    AuditService.log(
        db=db,
        user_id=updated_by_user_id,
        action="UPDATE_VESSEL_TYPE",
        entity="vessel_types",
        entity_id=row.id,
        old_values={"is_active": old},
        new_values={"is_active": row.is_active},
    )
    return row
