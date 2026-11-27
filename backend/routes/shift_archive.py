from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.dependencies import require_roles
from backend.models.user import User, UserRole
from backend.services.shift_archive_service import ShiftArchiveService


router = APIRouter(prefix="/api/admin", tags=["Admin Shift Archive"])


@router.get("/shift-archive.zip")
def download_shift_archive(
    from_date: date = Query(...),
    to_date: date = Query(...),
    vessel_ids: list[int] = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    try:
        archive = ShiftArchiveService.create_archive(
            db,
            from_date=from_date,
            to_date=to_date,
            vessel_ids=vessel_ids,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail="Unable to read an attachment file for the shift archive.",
        ) from exc

    return Response(
        content=archive.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": (
                f'attachment; filename="shifts_{from_date}_{to_date}.zip"'
            )
        },
    )
