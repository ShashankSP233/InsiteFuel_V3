from datetime import date, timedelta
from decimal import Decimal
import math
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from backend.models.shift import ShiftStatus
from backend.database import get_db
from backend.dependencies import get_current_user, require_roles
from backend.models.user import User, UserRole
from backend.schemas.dashboard import (
    FuelDashboardResponse,
    FuelEfficiencyResponse,
    VesselFuelBalance,
)
from backend.services.dashboard_service import DashboardService


# Fleet-wide figures are for managers and administrators only.
router = APIRouter(
    prefix="/api/dashboard",
    tags=["Dashboard"],
    dependencies=[Depends(require_roles(UserRole.MANAGER))],
)


@router.get("/fuel", response_model=FuelDashboardResponse)
def get_fuel_dashboard(
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    project_id: int | None = Query(None),
    vessel_id: int | None = Query(None),
    shift_name: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    offset: int | None = Query(None, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if to_date is None:
        to_date = date.today()

    if from_date is None:
        from_date = to_date - timedelta(days=29)

    rows = DashboardService.get_fuel_dashboard(
        db=db,
        from_date=from_date,
        to_date=to_date,
        project_id=project_id,
        vessel_id=vessel_id,
        shift_name=shift_name,
    )
    total_records = len(rows)

    total_pages = (
        math.ceil(total_records / page_size)
        if total_records > 0
        else 0
    )

    start_index = offset if offset is not None else (page - 1) * page_size
    end_index = start_index + page_size

    paginated_rows = rows[start_index:end_index]


    total_received = sum(
        (row["received_fuel"] for row in rows),
        Decimal("0"),
    )
    total_transfer_in = sum(
        (row["transfer_in"] for row in rows),
        Decimal("0"),
    )

    total_consumption = sum(
        (row["total_engine_consumption"] for row in rows),
        Decimal("0"),
    )
    days_with_shifts = len({row["shift_date"] for row in rows})
    average_daily_consumption = (
        total_consumption / Decimal(days_with_shifts)
        if days_with_shifts
        else Decimal("0")
    )

    total_transfer_out = sum(
        (row["transfer_out"] for row in rows),
        Decimal("0"),
    )
    total_issue_out = sum((row["issue_out"] for row in rows), Decimal("0"))

    total_advancement_m = sum(
        (
            Decimal(str(row["advancement_m"]))
            if row["advancement_m"] is not None
            else Decimal("0")
            for row in rows
        ),
        Decimal("0"),
    )

    total_dredging_hours = sum(
        (
            Decimal(str(row["dredging_hours"]))
            if row["dredging_hours"] is not None
            else Decimal("0")
            for row in rows
        ),
        Decimal("0"),
    )

    negative_balance_count = sum(
        1 for row in rows
        if "NEGATIVE_BALANCE" in row["flags"]
    )

    low_fuel_count = sum(
        1 for row in rows
        if "LOW_FUEL" in row["flags"]
    )

    # Latest closing balance per vessel.
    # Do not sum every shift's closing balance.
    vessel_ids = list({row["vessel_id"] for row in rows})

    latest_closing = DashboardService.get_latest_closing_by_vessel(
        db=db,
        vessel_ids=vessel_ids,
        to_date=to_date,
    )

    total_fuel = sum(
        latest_closing.values(),
        Decimal("0"),
    )

    submitted_count = sum(
        1 for row in rows
        if row["status"] != ShiftStatus.OPEN
    )

    return FuelDashboardResponse(
        rows=paginated_rows,
        total_fuel=total_fuel,
        total_received=total_received,
        total_transfer_in=total_transfer_in,
        total_consumption=total_consumption,
        average_daily_consumption=average_daily_consumption,
        total_transfer_out=total_transfer_out,
        total_issue_out=total_issue_out,
        total_advancement_m=total_advancement_m,
        total_dredging_hours=total_dredging_hours,
        record_count=len(paginated_rows),
        submitted_count=submitted_count,
        negative_balance_count=negative_balance_count,
        low_fuel_count=low_fuel_count,
        page=page,
        page_size=page_size,
        total_records=total_records,
        total_pages=total_pages,
    )


@router.get(
    "/vessel-balances",
    response_model=list[VesselFuelBalance],
)
def get_vessel_balances(
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    project_id: int | None = Query(None),
    vessel_id: int | None = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if to_date is None:
        to_date = date.today()

    if from_date is None:
        from_date = to_date - timedelta(days=6)

    return DashboardService.get_vessel_balances(
        db=db,
        from_date=from_date,
        to_date=to_date,
        project_id=project_id,
        vessel_id=vessel_id,
    )



@router.get(
    "/efficiency",
    response_model=FuelEfficiencyResponse,
)
def get_fuel_efficiency(
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    project_id: int | None = Query(None),
    vessel_id: int | None = Query(None),
    shift_name: str | None = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if to_date is None:
        to_date = date.today()

    if from_date is None:
        from_date = to_date - timedelta(days=29)

    return DashboardService.get_fuel_efficiency(
        db=db,
        from_date=from_date,
        to_date=to_date,
        project_id=project_id,
        vessel_id=vessel_id,
        shift_name=shift_name,
    )


