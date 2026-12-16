"""Removing a wrongly attached transfer note."""
from datetime import date

from sqlalchemy import select

from backend.models.attachment import Attachment
from backend.models.audit_log import AuditLog
from backend.models.shift import ShiftStatus
from backend.models.transfer_attachment import TransferAttachment
from backend.services.fuel_service import FuelService
from backend.services.transfer_attachment_service import TransferAttachmentService
from backend.services.transfer_service import TransferService
from backend.tests.support import SqliteTestCase, dec

D1 = date(2026, 12, 1)


class TransferNoteRemovalTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.admin = self.make_user("admin", "ADMIN")
        self.operator = self.make_user("operator", "OPERATOR")
        self.other = self.make_user("other", "OPERATOR")
        a = self.make_vessel("Alpha", "A1")
        b = self.make_vessel("Bravo", "B1")
        self.shift_a = FuelService.establish_initial_opening_fuel(self.db, a, D1, dec(1000), 1)
        self.shift_b = FuelService.establish_initial_opening_fuel(self.db, b, D1, dec(0), 1)
        self.transfer = TransferService.initiate_transfer(
            self.db, a, self.shift_a.id, b, self.shift_b.id, dec(100), self.operator.id,
        )
        TransferService.confirm_receiving(self.db, self.transfer.id, dec(100), self.operator.id)
        TransferService.approve_transfer(self.db, self.transfer.id, self.admin.id)
        self.link = self._attach(self.operator)

    def _attach(self, user):
        self.files = getattr(self, "files", 0) + 1
        attachment = Attachment(
            original_filename="wrong.jpg", stored_filename=f"stored{self.files}.jpg", storage_path="x",
            content_type="image/jpeg", file_size=1, uploaded_by_user_id=user.id,
        )
        self.db.add(attachment)
        self.db.flush()
        return TransferAttachmentService.add_attachment(self.db, self.transfer.id, attachment.id, user.id)

    def _remove(self, user, reason="Wrong picture", link=None):
        TransferAttachmentService.remove_attachment(
            self.db, transfer_id=self.transfer.id, link_id=(link or self.link).id,
            user=user, reason=reason,
        )

    def _notes(self):
        return self.db.scalars(select(TransferAttachment)).all()

    def test_uploader_can_remove_own_note_on_open_shift(self):
        self._remove(self.operator)
        self.assertEqual(self._notes(), [])
        log = self.db.scalars(
            select(AuditLog).where(AuditLog.action == "REMOVE_TRANSFER_ATTACHMENT")
        ).one()
        self.assertEqual(log.reason, "Wrong picture")
        self.assertEqual(log.user_id, self.operator.id)
        # The file record is kept.
        self.assertIsNotNone(self.db.get(Attachment, self.link.attachment_id))

    def test_reason_is_required(self):
        with self.assertRaisesRegex(ValueError, "reason"):
            self._remove(self.operator, reason="  ")
        self.assertEqual(len(self._notes()), 1)

    def test_other_users_note_cannot_be_removed(self):
        with self.assertRaisesRegex(ValueError, "entered yourself"):
            self._remove(self.other)
        self.assertEqual(len(self._notes()), 1)

    def test_closed_shifts_need_an_administrator(self):
        self.shift_a.status = ShiftStatus.CLOSED.value
        self.shift_b.status = ShiftStatus.CLOSED.value
        self.db.flush()
        with self.assertRaisesRegex(ValueError, "closed"):
            self._remove(self.operator)
        self._remove(self.admin)
        self.assertEqual(self._notes(), [])

    def test_one_open_side_is_enough(self):
        self.shift_a.status = ShiftStatus.CLOSED.value
        self.db.flush()
        self._remove(self.operator)
        self.assertEqual(self._notes(), [])

    def test_note_must_belong_to_the_transfer(self):
        with self.assertRaisesRegex(ValueError, "not found"):
            TransferAttachmentService.remove_attachment(
                self.db, transfer_id=self.transfer.id, link_id=self.link.id + 99,
                user=self.admin, reason="x",
            )

    def test_removed_note_counts_again_toward_the_limit_and_close_check(self):
        self._remove(self.operator)
        self.assertEqual(TransferAttachmentService.count_attachments(self.db, self.transfer.id), 0)
        for _ in range(5):
            self._attach(self.operator)
        self.assertEqual(TransferAttachmentService.count_attachments(self.db, self.transfer.id), 5)
