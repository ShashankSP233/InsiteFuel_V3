"""The simplified transfer workflow: INITIATED -> RECEIVED -> APPROVED | REJECTED."""
import unittest
from datetime import date

from sqlalchemy import select

from backend.models.fuel import FuelTransaction
from backend.models.transfer import FuelTransfer, TransferStatus
from backend.services.fuel_service import FuelService
from backend.services.transfer_service import TransferService
from backend.tests.support import SqliteTestCase, dec

D1 = date(2026, 12, 1)


class TransferWorkflowTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.make_vessel("Alpha", "A1")
        self.b = self.make_vessel("Bravo", "B1")
        self.shift_a = FuelService.establish_initial_opening_fuel(self.db, self.a, D1, dec(1000), 1)
        self.shift_b = FuelService.establish_initial_opening_fuel(self.db, self.b, D1, dec(0), 1)

    def _received(self, sent=200, received=190):
        transfer = TransferService.initiate_transfer(
            self.db, self.a, self.shift_a.id, self.b, self.shift_b.id, dec(sent), 1,
        )
        TransferService.confirm_receiving(self.db, transfer.id, dec(received), 1)
        return transfer

    def test_received_transfer_goes_straight_to_approval(self):
        transfer = self._received()
        self.assertEqual(transfer.status, TransferStatus.RECEIVED.value)
        self.assertEqual(TransferStatus.RECEIVED.value, "RECEIVING_CONFIRMED", "stored value is unchanged")

        TransferService.approve_transfer(self.db, transfer.id, 2)

        self.assertEqual(transfer.status, TransferStatus.APPROVED.value)
        self.assertEqual(TransferStatus.APPROVED.value, "BALANCES_UPDATED", "stored value is unchanged")
        self.assertEqual(FuelService.calculate_shift_balance(self.db, self.shift_a.id)["closing_fuel"], dec(800))
        self.assertEqual(FuelService.calculate_shift_balance(self.db, self.shift_b.id)["closing_fuel"], dec(190))

    def test_received_transfer_can_be_rejected_without_ledger_entries(self):
        transfer = self._received()
        TransferService.reject_transfer(self.db, transfer.id, 2, "Wrong vessel")
        self.assertEqual(transfer.status, TransferStatus.REJECTED.value)
        self.assertEqual(self.db.scalars(select(FuelTransaction)).all(), [])

    def test_initiated_transfer_cannot_be_approved(self):
        transfer = TransferService.initiate_transfer(
            self.db, self.a, self.shift_a.id, self.b, self.shift_b.id, dec(100), 1,
        )
        with self.assertRaisesRegex(ValueError, "awaiting approval"):
            TransferService.approve_transfer(self.db, transfer.id, 2)

    def test_legacy_manager_review_rows_behave_like_received(self):
        transfer = self._received()
        transfer.status = "MANAGER_REVIEW"  # as stored by the old workflow
        self.db.flush()

        matching = self.db.scalars(
            select(FuelTransfer.id).where(
                FuelTransfer.status.in_(TransferStatus.filter_values(TransferStatus.RECEIVED.value))
            )
        ).all()
        self.assertEqual(matching, [transfer.id])

        TransferService.approve_transfer(self.db, transfer.id, 2)
        self.assertEqual(transfer.status, TransferStatus.APPROVED.value)

    def test_approved_transfer_without_note_blocks_shift_close(self):
        transfer = self._received()
        TransferService.approve_transfer(self.db, transfer.id, 2)
        with self.assertRaisesRegex(ValueError, f"approved Transfer #{transfer.id} has no transfer note"):
            # system_close waives sounding and dredger data, not transfer notes.
            FuelService.close_shift(self.db, self.shift_a.id, 1, system_close=True)


if __name__ == "__main__":
    unittest.main()
