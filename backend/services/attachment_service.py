from pathlib import Path
from uuid import uuid4

from fastapi import UploadFile
from sqlalchemy.orm import Session

from backend.config import settings
from backend.models.attachment import Attachment
from backend.services.audit_service import AuditService


ATTACHMENT_STORAGE_DIR = settings.storage_dir / "attachments"
# The form stored in attachments.storage_path, kept for every new row.
_STORED_PATH_PREFIX = Path("storage") / "attachments"


def attachment_file_path(attachment: Attachment) -> Path:
    """Where an attachment's file is on disk.

    An absolute storage_path is used as it is. The relative form stored
    since the start (storage/attachments/<file>) is found by its stored
    filename inside the configured storage folder.
    """
    stored = Path(attachment.storage_path)
    if stored.is_absolute():
        return stored
    return ATTACHMENT_STORAGE_DIR / attachment.stored_filename

ALLOWED_CONTENT_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf",
}

# The stored file's extension, from the type its content shows.
EXTENSION_FOR_TYPE = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
}

MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB


def detect_content_type(data: bytes) -> str | None:
    """The file's type from its first bytes (its signature), or None.

    The type the browser declared and the filename's extension are not
    trusted: a renamed file is judged by what it actually is.
    """
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    # PDF readers accept a little junk before the header; so do we.
    if b"%PDF-" in data[:1024]:
        return "application/pdf"
    return None


class AttachmentService:

    @staticmethod
    def create_attachment(
        db: Session,
        *,
        file: UploadFile,
        uploaded_by_user_id: int,
    ) -> Attachment:

        if not file.filename:
            raise ValueError(
                "Uploaded file must have a filename."
            )

        original_filename = Path(file.filename).name

        if not original_filename:
            raise ValueError(
                "Invalid filename."
            )

        # Read one byte past the limit, so an oversized file is caught
        # without reading all of it.
        file_bytes = file.file.read(MAX_FILE_SIZE + 1)

        if not file_bytes:
            raise ValueError(
                "Uploaded file is empty."
            )

        file_size = len(file_bytes)

        if file_size > MAX_FILE_SIZE:
            raise ValueError(
                "File size cannot exceed 10 MB."
            )

        content_type = detect_content_type(file_bytes)
        if content_type not in ALLOWED_CONTENT_TYPES:
            raise ValueError(
                "Unsupported file type. "
                "Only JPEG, PNG, WebP, PDF files are allowed."
            )

        ATTACHMENT_STORAGE_DIR.mkdir(
            parents=True,
            exist_ok=True,
        )

        stored_filename = f"{uuid4().hex}{EXTENSION_FOR_TYPE[content_type]}"

        storage_path = (
            ATTACHMENT_STORAGE_DIR
            / stored_filename
        )

        storage_path.write_bytes(file_bytes)

        attachment = Attachment(
            original_filename=original_filename,
            stored_filename=stored_filename,
            storage_path=str(_STORED_PATH_PREFIX / stored_filename),
            content_type=content_type,
            file_size=file_size,
            uploaded_by_user_id=uploaded_by_user_id,
        )

        db.add(attachment)
        db.flush()

        AuditService.log(
            db,
            user_id=uploaded_by_user_id,
            action="UPLOAD_ATTACHMENT",
            entity="attachments",
            entity_id=attachment.id,
            new_values={
                "original_filename": original_filename,
                "stored_filename": stored_filename,
                "content_type": content_type,
                "declared_content_type": file.content_type,
                "file_size": file_size,
            },
        )

        return attachment

    @staticmethod
    def get_attachment(
        db: Session,
        attachment_id: int,
    ) -> Attachment | None:
        return db.get(
            Attachment,
            attachment_id,
        )

    @staticmethod
    def linked_record(db: Session, attachment_id: int) -> str | None:
        """Name of a record that uses this attachment, or None if unused."""
        from sqlalchemy import select

        from backend.models.shift_attachments import ShiftAttachment
        from backend.models.sounding import Sounding
        from backend.models.transfer_attachment import TransferAttachment

        checks = (
            (Sounding.attachment_id, "a sounding"),
            (ShiftAttachment.attachment_id, "a shift"),
            (TransferAttachment.attachment_id, "a transfer note"),
        )
        for column, label in checks:
            if db.scalar(select(column).where(column == attachment_id).limit(1)) is not None:
                return label
        return None

    @staticmethod
    def delete_attachment(
        db: Session,
        *,
        attachment: Attachment,
        deleted_by_user_id: int,
    ) -> Path:
        """Delete the attachment record and return its file path.

        The caller removes the file only after the transaction commits, so a
        failed commit never leaves a record pointing at a missing file.
        """
        linked = AttachmentService.linked_record(db, attachment.id)
        if linked is not None:
            raise ValueError(
                f"Attachment is used by {linked} and cannot be deleted. Unlink it first."
            )

        AuditService.log(
            db,
            user_id=deleted_by_user_id,
            action="DELETE_ATTACHMENT",
            entity="attachments",
            entity_id=attachment.id,
            old_values={
                "original_filename": attachment.original_filename,
                "stored_filename": attachment.stored_filename,
                "storage_path": attachment.storage_path,
                "content_type": attachment.content_type,
                "file_size": attachment.file_size,
            },
        )

        storage_path = attachment_file_path(attachment)
        db.delete(attachment)
        db.flush()
        return storage_path
