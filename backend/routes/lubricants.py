"""Lubricant stock per vessel. Administrators only; changes take effect at once."""
from datetime import date

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import Response
from sqlalchemy.orm import Session

from backend.dependencies import db_session, require_roles
from backend.models.user import User, UserRole
from backend.schemas.lubricant import (
    LubricantCreate,
    LubricantEntryCreate,
    LubricantEntryVoid,
    LubricantResponse,
    LubricantTransactionResponse,
    LubricantUpdate,
    VesselLubricantActive,
    VesselLubricantAdd,
    VesselLubricantSummary,
)
from backend.services.lubricant_service import LubricantService, register_workbook, registers_workbook

router = APIRouter(prefix="/api/lubricants", tags=["Lubricants"])

admin_only = require_roles(UserRole.ADMIN)


@router.get("", response_model=list[LubricantResponse])
def list_lubricants(db: Session = Depends(db_session), _: User = Depends(admin_only)):
    return LubricantService.list_lubricants(db)


@router.post("", response_model=LubricantResponse, status_code=status.HTTP_201_CREATED)
def create_lubricant(
    payload: LubricantCreate,
    db: Session = Depends(db_session),
    current_user: User = Depends(admin_only),
):
    row = LubricantService.create_lubricant(db, name=payload.name, unit=payload.unit, user_id=current_user.id)
    db.commit()
    return row


@router.patch("/{lubricant_id}", response_model=LubricantResponse)
def update_lubricant(
    lubricant_id: int,
    payload: LubricantUpdate,
    db: Session = Depends(db_session),
    current_user: User = Depends(admin_only),
):
    row = LubricantService.update_lubricant(
        db, lubricant_id, name=payload.name, unit=payload.unit, is_active=payload.is_active,
        user_id=current_user.id,
    )
    db.commit()
    return row


@router.get("/vessels/{vessel_id}", response_model=list[VesselLubricantSummary])
def vessel_lubricants(vessel_id: int, db: Session = Depends(db_session), _: User = Depends(admin_only)):
    return LubricantService.vessel_summary(db, vessel_id)


@router.post("/vessels/{vessel_id}", response_model=list[VesselLubricantSummary], status_code=status.HTTP_201_CREATED)
def add_vessel_lubricant(
    vessel_id: int,
    payload: VesselLubricantAdd,
    db: Session = Depends(db_session),
    current_user: User = Depends(admin_only),
):
    LubricantService.add_to_vessel(
        db, vessel_id=vessel_id, lubricant_id=payload.lubricant_id,
        opening_quantity=payload.opening_quantity, opening_date=payload.opening_date,
        remarks=payload.remarks, user_id=current_user.id,
    )
    db.commit()
    return LubricantService.vessel_summary(db, vessel_id)


@router.patch("/vessels/{vessel_id}/{lubricant_id}", response_model=list[VesselLubricantSummary])
def set_vessel_lubricant_active(
    vessel_id: int,
    lubricant_id: int,
    payload: VesselLubricantActive,
    db: Session = Depends(db_session),
    current_user: User = Depends(admin_only),
):
    LubricantService.set_vessel_lubricant_active(
        db, vessel_id=vessel_id, lubricant_id=lubricant_id, is_active=payload.is_active,
        user_id=current_user.id,
    )
    db.commit()
    return LubricantService.vessel_summary(db, vessel_id)


@router.post("/entries", response_model=list[LubricantTransactionResponse], status_code=status.HTTP_201_CREATED)
def record_entry(
    payload: LubricantEntryCreate,
    db: Session = Depends(db_session),
    current_user: User = Depends(admin_only),
):
    if payload.kind == "TRANSFER":
        if payload.to_vessel_id is None:
            raise ValueError("Choose the vessel the lubricant goes to.")
        rows = list(LubricantService.record_transfer(
            db, from_vessel_id=payload.vessel_id, to_vessel_id=payload.to_vessel_id,
            lubricant_id=payload.lubricant_id, entry_date=payload.entry_date,
            quantity=payload.quantity, remarks=payload.remarks, user_id=current_user.id,
        ))
    else:
        rows = [LubricantService.record_entry(
            db, vessel_id=payload.vessel_id, lubricant_id=payload.lubricant_id,
            entry_date=payload.entry_date, transaction_type=payload.kind, quantity=payload.quantity,
            remarks=payload.remarks, user_id=current_user.id,
        )]
    db.commit()
    return rows


@router.post("/entries/{transaction_id}/void", response_model=list[LubricantTransactionResponse])
def void_entry(
    transaction_id: int,
    payload: LubricantEntryVoid,
    db: Session = Depends(db_session),
    current_user: User = Depends(admin_only),
):
    rows = LubricantService.void_entry(
        db, transaction_id=transaction_id, reason=payload.reason, user_id=current_user.id,
    )
    db.commit()
    return rows


@router.get("/register")
def register(
    vessel_id: int,
    from_date: date | None = None,
    to_date: date | None = None,
    db: Session = Depends(db_session),
    _: User = Depends(admin_only),
):
    return LubricantService.register(db, vessel_id=vessel_id, from_date=from_date, to_date=to_date)


@router.get("/register.xlsx")
def register_xlsx(
    vessel_id: int,
    from_date: date | None = None,
    to_date: date | None = None,
    db: Session = Depends(db_session),
    _: User = Depends(admin_only),
):
    data = LubricantService.register(db, vessel_id=vessel_id, from_date=from_date, to_date=to_date)
    safe = "".join(ch if ch.isalnum() else "_" for ch in data["vessel_name"]).strip("_") or "vessel"
    return Response(
        content=register_workbook(data),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="lubricants_{safe}.xlsx"'},
    )


MAX_EXPORT_VESSELS = 500


@router.get("/registers.xlsx")
def registers_xlsx(
    vessel_ids: list[int] = Query(...),
    from_date: date | None = None,
    to_date: date | None = None,
    db: Session = Depends(db_session),
    _: User = Depends(admin_only),
):
    """Several vessels' registers in one workbook, one tab per vessel."""
    ids = list(dict.fromkeys(vessel_ids))
    if len(ids) > MAX_EXPORT_VESSELS:
        raise ValueError(f"Choose at most {MAX_EXPORT_VESSELS} vessels for one export.")
    if from_date and to_date and from_date > to_date:
        raise ValueError("The From date must be on or before the To date.")
    registers = [
        LubricantService.register(db, vessel_id=vessel_id, from_date=from_date, to_date=to_date)
        for vessel_id in ids
    ]
    registers.sort(key=lambda r: r["vessel_name"].lower())
    period = f"_{from_date or 'start'}_to_{to_date or 'today'}" if from_date or to_date else ""
    return Response(
        content=registers_workbook(registers),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="lubricants_{len(registers)}_vessels{period}.xlsx"'},
    )
