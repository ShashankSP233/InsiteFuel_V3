from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.attachment import Attachment
from backend.models.shift import Shift
from backend.models.transfer import FuelTransfer
from backend.models.transfer_attachment import TransferAttachment
from backend.models.user import User
from backend.services.audit_service import AuditService
from backend.services.ownership import ensure_can_correct, is_admin


class TransferAttachmentService:
    MAX_ATTACHMENTS_PER_TRANSFER = 5

    @staticmethod
    def add_attachment(
        db: Session,
        transfer_id: int,
        attachment_id: int,
        created_by_user_id: int,
    ) -> TransferAttachment:

        transfer = db.scalar(
            select(FuelTransfer)
            .where(FuelTransfer.id == transfer_id)
            .with_for_update()
        )

        if transfer is None:
            raise ValueError("Transfer not found.")

        attachment = db.get(Attachment, attachment_id)

        if attachment is None:
            raise ValueError("Attachment not found.")

        attachment_count = db.scalar(
            select(func.count(TransferAttachment.id))
            .where(
                TransferAttachment.transfer_id == transfer_id
            )
        ) or 0

        if attachment_count >= TransferAttachmentService.MAX_ATTACHMENTS_PER_TRANSFER:
            raise ValueError(
                "This transfer already has the maximum of 5 transfer notes."
            )

        # Prevent the same attachment from being linked twice.
        existing = db.scalar(
            select(TransferAttachment)
            .where(
                TransferAttachment.transfer_id == transfer_id,
                TransferAttachment.attachment_id == attachment_id,
            )
        )

        if existing is not None:
            raise ValueError(
                "This attachment is already linked to the transfer."
            )

        transfer_attachment = TransferAttachment(
            transfer_id=transfer_id,
            attachment_id=attachment_id,
        )

        db.add(transfer_attachment)
        db.flush()

        AuditService.log(
            db=db,
            user_id=created_by_user_id,
            action="ADD_TRANSFER_ATTACHMENT",
            entity="transfer_attachments",
            entity_id=transfer_attachment.id,
            new_values={
                "transfer_id": transfer_id,
                "attachment_id": attachment_id,
            },
            details=(
                f"Transfer note attached to Transfer #{transfer_id}."
            ),
        )

        return transfer_attachment

    @staticmethod
    def list_attachments(
        db: Session,
        transfer_id: int,
    ) -> list[TransferAttachment]:

        transfer = db.scalar(
            select(FuelTransfer)
            .where(FuelTransfer.id == transfer_id)
            .with_for_update()
        )

        if transfer is None:
            raise ValueError("Transfer not found.")

        statement = (
            select(TransferAttachment)
            .where(
                TransferAttachment.transfer_id == transfer_id
            )
            .order_by(TransferAttachment.created_at.asc())
        )

        return list(db.scalars(statement).all())

    @staticmethod
    def count_attachments(
        db: Session,
        transfer_id: int,
    ) -> int:

        return (
            db.scalar(
                select(func.count(TransferAttachment.id))
                .where(
                    TransferAttachment.transfer_id == transfer_id
                )
            )
            or 0
        )
    @staticmethod
    def remove_attachment(
        db: Session,
        *,
        transfer_id: int,
        link_id: int,
        user: User,
        reason: str,
    ) -> None:
        """
        Unlink a transfer note, e.g. when the wrong picture was chosen.

        Administrators can remove any note. Other users can remove notes they
        uploaded themselves while one of the transfer's shifts is still open
        (and has no later shift), the same rule as other own-entry fixes. The
        file itself is kept; only the link is removed, and the removal is
        audited. Closing still needs a note on every approved transfer, so a
        replacement must be attached before the shift can close.
        """
        transfer = db.scalar(
            select(FuelTransfer)
            .where(FuelTransfer.id == transfer_id)
            .with_for_update()
        )
        if transfer is None:
            raise ValueError("Transfer not found.")

        link = db.get(TransferAttachment, link_id)
        if link is None or link.transfer_id != transfer_id:
            raise ValueError("Transfer note not found on this transfer.")

        reason = reason.strip() if reason else ""
        if not reason:
            raise ValueError("A reason is required to remove a transfer note.")

        attachment = db.get(Attachment, link.attachment_id)
        uploaded_by = attachment.uploaded_by_user_id if attachment else None

        if not is_admin(user):
            shifts = [
                db.get(Shift, shift_id)
                for shift_id in (transfer.from_shift_id, transfer.to_shift_id)
                if shift_id is not None
            ]
            refusal = "Shift not found."
            for shift in shifts:
                try:
                    ensure_can_correct(
                        db, user,
                        created_by_user_id=uploaded_by,
                        shift=shift,
                        what="transfer notes",
                    )
                    break
                except ValueError as exc:
                    refusal = str(exc)
            else:
                raise ValueError(refusal)

        old_values = {
            "transfer_id": transfer_id,
            "attachment_id": link.attachment_id,
            "original_filename": attachment.original_filename if attachment else None,
            "uploaded_by_user_id": uploaded_by,
        }
        link_id = link.id
        db.delete(link)
        db.flush()

        AuditService.log(
            db=db,
            user_id=user.id,
            action="REMOVE_TRANSFER_ATTACHMENT",
            entity="transfer_attachments",
            entity_id=link_id,
            old_values=old_values,
            new_values=None,
            reason=reason,
            details=(
                f"Transfer note removed from Transfer #{transfer_id}; "
                "the uploaded file was kept."
            ),
        )
