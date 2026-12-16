"""
Voiding a transfer: reversal ledger entries, rebalanced shifts and reconciled
later shifts. Runs against an in-memory SQLite database.
"""
import unittest
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

import backend.models  # noqa: F401  (registers every table on Base.metadata)
from backend.database import Base
from backend.models.audit_log import AuditLog
from backend.models.fuel import FuelTransaction
from backend.models.shift import Shift
from backend.models.transfer import TransferStatus
from backend.models.vessel import Vessel
from backend.services.fuel_service import FuelService
from backend.services.impact_service import preview_impact
from backend.services.transfer_service import TransferService


@compiles(JSONB, "sqlite")
def _jsonb_as_json_on_sqlite(type_, compiler, **kw):
    return "JSON"


def dec(value):
    return Decimal(str(value))


class TransferVoidTest(unittest.TestCase):
    D1 = date(2026, 10, 13)

    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine, autoflush=False)()
        self.source_id = self._vessel("Source Vessel", "SV1")
        self.dest_id = self._vessel("Dest Vessel", "DV1")
        self.source_morning = FuelService.establish_initial_opening_fuel(
            self.db, self.source_id, self.D1, dec(1000), created_by_user_id=1
        )
        self.dest_morning = FuelService.establish_initial_opening_fuel(
            self.db, self.dest_id, self.D1, dec(100), created_by_user_id=1
        )
        self.db.flush()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    # -- helpers ---------------------------------------------------------
    def _vessel(self, name, code):
        vessel = Vessel(
            project_id=1, name=name, code=code, vessel_type="Dredger",
            is_active=True, fuel_threshold_litres=dec(0),
        )
        self.db.add(vessel)
        self.db.flush()
        return vessel.id

    def _transfer(self, sent, received=None, approve=False):
        transfer = TransferService.initiate_transfer(
            self.db, self.source_id, self.source_morning.id,
            self.dest_id, self.dest_morning.id, dec(sent), 1,
        )
        if received is not None:
            TransferService.confirm_receiving(self.db, transfer.id, dec(received), 1)
            TransferService.submit_for_manager_review(self.db, transfer.id, 1)
            if approve:
                TransferService.approve_transfer(self.db, transfer.id, 1)
        self.db.flush()
        return transfer

    def _closing(self, shift):
        return dec(FuelService.calculate_shift_balance(self.db, shift.id)["closing_fuel"])

    def _close(self, shift):
        FuelService.recalculate_shift(self.db, shift.id)
        shift.status = "CLOSED"
        self.db.flush()

    # -- tests -------------------------------------------------------------
    def test_void_approved_transfer_restores_both_balances(self):
        transfer = self._transfer(200, 190, approve=True)
        self.assertEqual(self._closing(self.source_morning), dec(800))
        self.assertEqual(self._closing(self.dest_morning), dec(290))

        TransferService.void_transfer(
            self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="Entered twice"
        )

        self.assertEqual(self._closing(self.source_morning), dec(1000))
        self.assertEqual(self._closing(self.dest_morning), dec(100))
        self.assertEqual(transfer.status, TransferStatus.VOIDED)
        self.assertEqual(transfer.void_reason, "Entered twice")
        reversals = self.db.scalars(
            select(FuelTransaction).where(FuelTransaction.reference_type == "TRANSFER_VOID_REVERSAL")
        ).all()
        self.assertEqual(sorted((r.transaction_type, dec(r.quantity)) for r in reversals),
                         [("TRANSFER_IN", dec(200)), ("TRANSFER_OUT", dec(190))])
        audit = self.db.scalars(select(AuditLog).where(AuditLog.action == "VOID_TRANSFER")).one()
        self.assertEqual(audit.entity_id, transfer.id)

    def test_void_reconciles_later_shifts(self):
        transfer = self._transfer(200, 200, approve=True)
        self._close(self.source_morning)
        source_evening = FuelService.get_or_create_shift(self.db, self.source_id, self.D1, "EVENING", 1)
        self.db.flush()
        self.assertEqual(dec(source_evening.opening_fuel), dec(800))

        TransferService.void_transfer(
            self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="Wrong vessel"
        )

        self.assertEqual(dec(source_evening.opening_fuel), dec(1000))
        self.assertEqual(dec(source_evening.calculated_closing_fuel), dec(1000))

    def test_void_after_correction_reverses_only_the_net_effect(self):
        transfer = self._transfer(200, 190, approve=True)
        TransferService.correct_approved_transfer(
            self.db, transfer_id=transfer.id, corrected_by_user_id=1,
            initiated_quantity=dec(150), received_quantity=dec(0),
            correction_reason="Fix",
        )
        self.db.flush()
        self.assertEqual(self._closing(self.source_morning), dec(850))
        self.assertEqual(self._closing(self.dest_morning), dec(100))

        TransferService.void_transfer(
            self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="Never happened"
        )

        self.assertEqual(self._closing(self.source_morning), dec(1000))
        self.assertEqual(self._closing(self.dest_morning), dec(100))

    def test_void_unapproved_transfer_only_changes_status(self):
        transfer = self._transfer(200)
        before = len(self.db.scalars(select(FuelTransaction)).all())

        TransferService.void_transfer(
            self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="Cancelled"
        )

        self.assertEqual(transfer.status, TransferStatus.VOIDED)
        self.assertEqual(len(self.db.scalars(select(FuelTransaction)).all()), before)

    def test_cannot_void_twice_or_void_rejected(self):
        transfer = self._transfer(200, 200, approve=True)
        TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="x")
        with self.assertRaisesRegex(ValueError, "already been voided"):
            TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="x")

        rejected = self._transfer(50, 50)
        TransferService.reject_transfer(self.db, rejected.id, 1, "no")
        with self.assertRaisesRegex(ValueError, "Rejected transfers"):
            TransferService.void_transfer(self.db, transfer_id=rejected.id, voided_by_user_id=1, reason="x")

    def test_void_requires_reason(self):
        transfer = self._transfer(200)
        with self.assertRaisesRegex(ValueError, "reason is required"):
            TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="  ")

    def test_void_preview_lists_both_vessels_and_commits_nothing(self):
        transfer = self._transfer(200, 190, approve=True)
        self.db.commit()

        result = preview_impact(
            self.db,
            lambda: TransferService.void_transfer(
                self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="preview"
            ),
        )

        self.assertFalse(result["blocked"])
        self.assertEqual({row["vessel_id"] for row in result["affected_shifts"]},
                         {self.source_id, self.dest_id})
        refreshed = self.db.get(type(transfer), transfer.id)
        self.assertEqual(refreshed.status, TransferStatus.BALANCES_UPDATED.value)
        self.assertEqual(self._closing(self.db.get(Shift, self.source_morning.id)), dec(800))


if __name__ == "__main__":
    unittest.main()
