"""
Impact preview (dry run) for corrections on a shift that has later shifts.

Runs against an in-memory SQLite database so the real reconciliation,
flush and rollback behaviour is exercised.
"""
import unittest
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

import backend.models  # noqa: F401  (registers every table on Base.metadata)
from backend.database import Base
from backend.models.fuel import AdjustmentDirection, FuelTransaction, FuelTransactionType
from backend.models.shift import Shift
from backend.models.vessel import Vessel
from backend.services.fuel_service import FuelService
from backend.services.impact_service import preview_impact


@compiles(JSONB, "sqlite")
def _jsonb_as_json_on_sqlite(type_, compiler, **kw):
    return "JSON"


class ImpactPreviewTest(unittest.TestCase):
    D1 = date(2026, 10, 13)

    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine, autoflush=False)()
        vessel = Vessel(
            project_id=1, name="Preview Vessel", code="PV1", vessel_type="Dredger",
            is_active=True, fuel_threshold_litres=Decimal("0"),
        )
        self.db.add(vessel)
        self.db.flush()
        self.vessel_id = vessel.id

        # Morning opens at 1000 L, evening burns 900 L, then morning is
        # reopened for a correction while the evening already exists.
        self.morning = FuelService.establish_initial_opening_fuel(
            self.db, self.vessel_id, self.D1, Decimal("1000"), created_by_user_id=1
        )
        self._close(self.morning)
        self.evening = FuelService.get_or_create_shift(self.db, self.vessel_id, self.D1, "EVENING", 1)
        FuelService.add_transaction(
            self.db, self.vessel_id, self.D1, "EVENING",
            FuelTransactionType.ENGINE_CONSUMPTION, Decimal("900"), 1,
        )
        self._close(self.evening)
        FuelService.reopen_shift(self.db, self.morning.id, 1, "fix morning")
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _close(self, shift):
        FuelService.recalculate_shift(self.db, shift.id)
        shift.status = "CLOSED"
        self.db.flush()

    def _record_on_morning(self, transaction_type, quantity, direction=None):
        def action():
            FuelService.add_transaction(
                self.db, self.vessel_id, self.D1, "MORNING", transaction_type,
                Decimal(quantity), 1, adjustment_direction=direction,
                allow_downstream_reconciliation=True,
            )
            FuelService.reconcile_downstream_shifts(
                self.db, shift_id=self.morning.id, reconciled_by_user_id=1, reason="preview",
            )
        return action

    def _transaction_count(self):
        return self.db.scalar(select(func.count(FuelTransaction.id)))

    def test_preview_lists_changed_shifts_and_commits_nothing(self):
        before = self._transaction_count()

        result = preview_impact(self.db, self._record_on_morning(FuelTransactionType.RECEIPT, "100"))

        self.assertFalse(result["blocked"])
        self.assertIsNone(result["error"])
        rows = {row["shift_id"]: row for row in result["affected_shifts"]}
        self.assertEqual(set(rows), {self.morning.id, self.evening.id})
        self.assertEqual(rows[self.morning.id]["old_closing"], Decimal("1000"))
        self.assertEqual(rows[self.morning.id]["new_closing"], Decimal("1100"))
        self.assertEqual(rows[self.evening.id]["old_opening"], Decimal("1000"))
        self.assertEqual(rows[self.evening.id]["new_opening"], Decimal("1100"))
        self.assertEqual(rows[self.evening.id]["new_closing"], Decimal("200"))
        self.assertIn("Preview Vessel", rows[self.evening.id]["label"])

        # Nothing was persisted and the dry-run flag was cleared.
        self.assertEqual(self._transaction_count(), before)
        morning = self.db.get(Shift, self.morning.id)
        evening = self.db.get(Shift, self.evening.id)
        self.assertEqual(Decimal(str(morning.calculated_closing_fuel)), Decimal("1000"))
        self.assertEqual(Decimal(str(evening.opening_fuel)), Decimal("1000"))
        self.assertNotIn("dry_run", self.db.info)

    def test_preview_flags_negative_later_shift_instead_of_raising(self):
        result = preview_impact(
            self.db,
            self._record_on_morning(FuelTransactionType.ADJUSTMENT, "200", AdjustmentDirection.OUT),
        )

        self.assertTrue(result["blocked"])
        self.assertIsNone(result["error"])
        evening = next(r for r in result["affected_shifts"] if r["shift_id"] == self.evening.id)
        self.assertTrue(evening["negative"])
        self.assertEqual(evening["new_closing"], Decimal("-100"))

    def test_real_run_raises_readable_error_for_negative_later_shift(self):
        with self.assertRaisesRegex(ValueError, r"Preview Vessel · 13 Oct 2026 · Evening at -100 L"):
            self._record_on_morning(FuelTransactionType.ADJUSTMENT, "200", AdjustmentDirection.OUT)()

    def test_preview_reports_validation_errors(self):
        def action():
            raise ValueError("Correction reason is required.")

        result = preview_impact(self.db, action)

        self.assertTrue(result["blocked"])
        self.assertEqual(result["error"], "Correction reason is required.")
        self.assertEqual(result["affected_shifts"], [])

    def test_annotate_later_shift(self):
        FuelService.annotate_later_shift(self.db, self.morning)
        FuelService.annotate_later_shift(self.db, self.evening)

        self.assertTrue(self.morning.has_later_shift)
        self.assertEqual(self.morning.next_shift_label, "Preview Vessel · 13 Oct 2026 · Evening")
        self.assertFalse(self.evening.has_later_shift)
        self.assertIsNone(self.evening.next_shift_label)


if __name__ == "__main__":
    unittest.main()
