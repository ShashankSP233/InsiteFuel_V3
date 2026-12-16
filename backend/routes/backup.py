import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from backend.dependencies import db_session, require_roles
from backend.models.user import User, UserRole
from backend.services.audit_service import AuditService
from backend.services.backup_service import BackupError, BackupService


router = APIRouter(prefix="/api/backup", tags=["Backup"])
logger = logging.getLogger(__name__)


@router.post("")
def create_backup(
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(db_session),
):
    try:
        backup_path = BackupService.create_backup()
    except BackupError as exc:
        raise HTTPException(status_code=500, detail=f"Backup failed: {exc}")
    except Exception:
        logger.exception("Backup failed")
        raise HTTPException(
            status_code=500,
            detail="Backup failed. The server log has the details.",
        )

    AuditService.log(
        db=db,
        user_id=current_user.id,
        action="CREATE_BACKUP",
        entity="backups",
        new_values={"filename": backup_path.name, "size_bytes": backup_path.stat().st_size},
        details="Database and attachments backed up.",
    )
    db.commit()

    return {
        "message": "Backup created successfully",
        "filename": backup_path.name,
    }


@router.get("")
def list_backups(
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
):
    return BackupService.list_backups()


@router.get("/{filename}/download")
def download_backup(
    filename: str,
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
    db: Session = Depends(db_session),
):
    backup_path = BackupService.get_backup(filename)

    if not backup_path:
        raise HTTPException(
            status_code=404,
            detail="Backup not found",
        )

    # A backup holds every record and password hash, so downloads are audited.
    AuditService.log(
        db=db,
        user_id=current_user.id,
        action="DOWNLOAD_BACKUP",
        entity="backups",
        new_values={"filename": backup_path.name},
        details="Backup downloaded.",
    )
    db.commit()

    return FileResponse(
        path=backup_path,
        filename=backup_path.name,
        media_type="application/zip",
    )
