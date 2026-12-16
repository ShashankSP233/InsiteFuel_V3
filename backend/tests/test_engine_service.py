import unittest
from datetime import datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock, patch

from backend.services.audit_service import AuditService
from backend.services.engine_service import EngineService
from backend.models.equipment import Equipment
from backend.services.fuel_service import FuelService
from backend.tests.support import SqliteTestCase, dec
from backend.utils.time import IST


def _db():
    db = Mock()
    db.get.side_effect = [
        SimpleNamespace(is_active=True, vessel_id=1, equipment_type="ME"),
        SimpleNamespace(
            id=1,
            vessel_id=1,
            status="OPEN",
            shift_date=datetime(2026, 10, 12).date(),
            shift_name="MORNING",
        ),
    ]
    return db


class CreateEngineEventTest(unittest.TestCase):
    START = datetime(2026, 10, 12, 0, 0)

    def _create(self, db, **overrides):
        values = dict(
            db=db,
            equipment_id=1,
            shift_id=1,
            start_time=self.START,
            stop_time=self.START + timedelta(hours=7),
            lph_rate=Decimal("72.714"),
            created_by_user_id=1,
        )
        values.update(overrides)
        return EngineService.create_engine_event(**values)

    def test_preserves_submitted_consumption(self):
        db = _db()
        with (
            patch.object(FuelService, "has_later_shift", return_value=False),
            patch.object(EngineService, "ensure_no_overlap"),
            patch.object(FuelService, "record_engine_consumption") as record_consumption,
            patch.object(AuditService, "log"),
        ):
            event = self._create(db, consumption=Decimal("509"))

        self.assertEqual(event.consumption, Decimal("509.000"))
        self.assertEqual(record_consumption.call_args.kwargs["quantity"], Decimal("509.000"))

    def test_zero_consumption_is_rejected_with_a_clear_message(self):
        db = _db()
        with (
            patch.object(FuelService, "has_later_shift", return_value=False),
            patch.object(EngineService, "ensure_no_overlap"),
            patch.object(FuelService, "record_engine_consumption") as record_consumption,
        ):
            with self.assertRaisesRegex(ValueError, "consumption must be greater than zero"):
                self._create(db, lph_rate=Decimal("0"))
        record_consumption.assert_not_called()
        db.add.assert_not_called()


class EngineOverlapTest(SqliteTestCase):
    START = datetime(2026, 12, 1, 6, 0, tzinfo=IST)

    def setUp(self):
        super().setUp()
        vessel = self.make_vessel()
        self.shift = FuelService.establish_initial_opening_fuel(self.db, vessel, self.START.date(), dec(5000), 1)
        self.engine_row = Equipment(vessel_id=vessel, name="Main", equipment_type="ME", code="ME1", is_active=True)
        self.db.add(self.engine_row)
        self.db.flush()

    def _run(self, start_hour, stop_hour):
        return EngineService.create_engine_event(
            self.db, self.engine_row.id, self.shift.id,
            self.START.replace(hour=start_hour), self.START.replace(hour=stop_hour), dec(10), 1,
        )

    def test_overlapping_run_on_the_same_engine_is_rejected(self):
        self._run(6, 9)
        with self.assertRaisesRegex(ValueError, "overlaps"):
            self._run(8, 10)

    def test_back_to_back_runs_are_allowed(self):
        self._run(6, 9)
        self._run(9, 11)

    def test_correcting_a_run_does_not_clash_with_itself(self):
        event = self._run(6, 9)
        EngineService.update_engine_event(
            self.db, event_id=event.id, shift_id=self.shift.id, equipment_id=self.engine_row.id,
            start_time=self.START.replace(hour=7), stop_time=self.START.replace(hour=9),
            lph_rate=dec(10), corrected_by_user_id=1, reason="Start time typo",
        )


if __name__ == "__main__":
    unittest.main()
