import unittest
from datetime import datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock, patch

from backend.services.audit_service import AuditService
from backend.services.engine_service import EngineService
from backend.services.fuel_service import FuelService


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
            patch.object(FuelService, "record_engine_consumption") as record_consumption,
        ):
            with self.assertRaisesRegex(ValueError, "consumption must be greater than zero"):
                self._create(db, lph_rate=Decimal("0"))
        record_consumption.assert_not_called()
        db.add.assert_not_called()


if __name__ == "__main__":
    unittest.main()
