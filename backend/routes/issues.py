import csv
import io
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.dependencies import get_current_user, require_roles
from backend.models.issue import FuelIssue, IssueStatus
from backend.models.shift import Shift
from backend.models.vessel import Vessel
from backend.models.user import User, UserRole
from backend.schemas.issue import FuelIssueCreate, FuelIssueResponse, FuelIssueReview
from backend.services.issue_service import IssueService
from backend.services.impact_service import preview_response

router = APIRouter(prefix="/api/issues", tags=["Fuel issues"])


def _admin_issue_rows(db: Session, from_date: date | None, to_date: date | None,
                      issue_status: str | None, vessel_id: int | None):
    statement = select(FuelIssue, Shift.shift_date, Shift.shift_name, Vessel.name).join(
        Shift, FuelIssue.shift_id == Shift.id
    ).join(Vessel, FuelIssue.vessel_id == Vessel.id)
    if from_date:
        statement = statement.where(Shift.shift_date >= from_date)
    if to_date:
        statement = statement.where(Shift.shift_date <= to_date)
    if issue_status:
        statement = statement.where(FuelIssue.status == issue_status)
    if vessel_id is not None:
        statement = statement.where(FuelIssue.vessel_id == vessel_id)
    rows = db.execute(statement.order_by(Shift.shift_date.desc(), FuelIssue.id.desc())).all()
    return [{
        "id": issue.id,
        "source_vessel": vessel_name,
        "shift_date": shift_date.isoformat(),
        "shift": shift_name or "—",
        "receiving_vessel": issue.receiving_vessel,
        "quantity": str(issue.quantity),
        "status": issue.status,
        "notes": issue.notes,
        "admin_remark": issue.admin_remark,
    } for issue, shift_date, shift_name, vessel_name in rows]


@router.get("/admin/report")
def admin_issue_report(
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    issue_status: str | None = Query(None, alias="status"),
    vessel_id: int | None = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    if from_date and to_date and from_date > to_date:
        raise HTTPException(status_code=400, detail="From date cannot be later than to date.")
    if issue_status and issue_status not in {item.value for item in IssueStatus}:
        raise HTTPException(status_code=400, detail="Invalid fuel issue status.")
    return _admin_issue_rows(db, from_date, to_date, issue_status, vessel_id)


@router.get("/admin/report.csv")
def export_admin_issue_report(
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    issue_status: str | None = Query(None, alias="status"),
    vessel_id: int | None = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    if from_date and to_date and from_date > to_date:
        raise HTTPException(status_code=400, detail="From date cannot be later than to date.")
    if issue_status and issue_status not in {"PENDING", "APPROVED", "REJECTED"}:
        raise HTTPException(status_code=400, detail="Invalid fuel issue status.")
    rows = _admin_issue_rows(db, from_date, to_date, issue_status, vessel_id)
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    fields = ("id", "source_vessel", "shift_date", "shift", "receiving_vessel", "quantity", "status", "notes", "admin_remark")
    writer.writerow(["ID", "Source vessel", "Shift date", "Shift", "Receiving vessel", "Quantity (L)", "Status", "Notes", "Admin remark"])
    def safe_cell(value):
        text = "" if value is None else str(value)
        return f"'{text}" if text.startswith(("=", "+", "-", "@", "\t", "\r")) else text
    for row in rows:
        values = [row[key] for key in fields]
        values[5] = str(Decimal(values[5]).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        writer.writerow([safe_cell(value) for value in values])
    suffix = f"_{from_date}_{to_date}" if from_date and to_date else ""
    return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="insitefuel_issues{suffix}.csv"'})


@router.post("", response_model=FuelIssueResponse, status_code=status.HTTP_201_CREATED)
def create_issue(data: FuelIssueCreate, db: Session = Depends(get_db),
                 current_user: User = Depends(
                     require_roles(
                         UserRole.ADMIN,
                         UserRole.MANAGER,
                         UserRole.OPERATOR,
                     )
                 )):
    try:
        issue = IssueService.create(db, vessel_id=data.vessel_id, shift_id=data.shift_id,
                                    receiving_vessel=data.receiving_vessel,
                                    quantity=data.quantity, notes=data.notes,
                                    user_id=current_user.id)
        db.commit()
        db.refresh(issue)
        return issue
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("", response_model=list[FuelIssueResponse])
def list_issues(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return db.scalars(select(FuelIssue).order_by(FuelIssue.created_at.desc(), FuelIssue.id.desc())).all()


@router.post("/{issue_id}/approve", response_model=FuelIssueResponse)
def approve_issue(issue_id: int, data: FuelIssueReview, dry_run: bool = False,
                  db: Session = Depends(get_db),
                  current_user: User = Depends(require_roles(UserRole.MANAGER))):
    def action():
        return IssueService.review(db, issue_id=issue_id, approved=True,
                                   reviewer_id=current_user.id, remark=data.admin_remark,
                                   reconcile_downstream=data.reconcile_downstream or dry_run)

    if dry_run:
        return preview_response(db, action)
    try:
        issue = action()
        db.commit()
        db.refresh(issue)
        return issue
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{issue_id}/reject", response_model=FuelIssueResponse)
def reject_issue(issue_id: int, data: FuelIssueReview, db: Session = Depends(get_db),
                 current_user: User = Depends(require_roles(UserRole.MANAGER))):
    try:
        issue = IssueService.review(db, issue_id=issue_id, approved=False,
                                    reviewer_id=current_user.id, remark=data.admin_remark)
        db.commit()
        db.refresh(issue)
        return issue
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc
