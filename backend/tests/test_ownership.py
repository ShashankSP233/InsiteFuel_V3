"""Operators may correct their own entries on an open, latest shift; admins anything."""
import unittest
from datetime import datetime

from fastapi import HTTPException

from backend.models.equipment import Equipment
from backend.routes.engine import admin_delete_engine_event
from backend.routes.fuel import admin_correct_receipt
from backend.schemas.engine import EngineEventDeleteRequest
from backend.schemas.fuel import AdminReceiptCorrection
from backend.services.engine_service import EngineService
from backend.services.fuel_service import FuelService
from backend.tests.support import SqliteTestCase, dec
from backend.utils.time import IST

DAY = datetime(2026, 12, 1, tzinfo=IST).date()


class OwnEntryCorrectionTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.owner = self.make_user("owner", role="OPERATOR")
        self.other = self.make_user("other", role="OPERATOR")
        self.admin = self.make_user("boss", role="ADMIN")
        self.vessel = self.make_vessel(vessel_type="Barge")
        self.shift = FuelService.establish_initial_opening_fuel(self.db, self.vessel, DAY, dec(1000), self.admin.id)
        self.receipt = FuelService.record_receipt(self.db, self.vessel, DAY, "MORNING", dec(100), self.owner.id)
        self.db.commit()

    def _correct_receipt(self, user, quantity=90):
        return admin_correct_receipt(
            self.receipt.id,
            AdminReceiptCorrection(quantity=dec(quantity), reason="Meter misread"),
            db=self.db, current_user=user,
        )

    def test_owner_corrects_own_receipt_on_open_latest_shift(self):
        corrected = self._correct_receipt(self.owner)
        self.assertEqual(corrected.quantity, dec(90))

    def test_other_operator_cannot_correct_it(self):
        with self.assertRaises(HTTPException) as caught:
            self._correct_receipt(self.other)
        self.assertIn("you entered yourself", caught.exception.detail)

    def test_owner_cannot_correct_after_shift_closes(self):
        self.shift.status = "CLOSED"
        self.db.commit()
        with self.assertRaises(HTTPException) as caught:
            self._correct_receipt(self.owner)
        self.assertIn("closed", caught.exception.detail)

    def test_owner_cannot_correct_when_later_shifts_exist(self):
        self.shift.status = "CLOSED"
        self.shift.calculated_closing_fuel = dec(1100)
        self.db.flush()
        FuelService.get_or_create_shift(self.db, self.vessel, DAY, "EVENING", self.admin.id)
        self.shift.status = "OPEN"
        self.db.commit()
        with self.assertRaises(HTTPException) as caught:
            self._correct_receipt(self.owner)
        self.assertIn("Later shifts exist", caught.exception.detail)

    def test_admin_corrects_anyones_receipt(self):
        corrected = self._correct_receipt(self.admin, quantity=80)
        self.assertEqual(corrected.quantity, dec(80))

    def test_owner_deletes_own_engine_event(self):
        engine = Equipment(vessel_id=self.vessel, name="Main", equipment_type="ME", code="ME1", is_active=True)
        self.db.add(engine)
        self.db.flush()
        start = datetime(2026, 12, 1, 6, tzinfo=IST)
        event = EngineService.create_engine_event(
            self.db, engine.id, self.shift.id, start, start.replace(hour=8), dec(10), self.owner.id,
        )
        self.db.commit()

        with self.assertRaises(HTTPException):
            admin_delete_engine_event(
                self.shift.id, event.id, EngineEventDeleteRequest(reason="Duplicate"),
                db=self.db, current_user=self.other,
            )
        result = admin_delete_engine_event(
            self.shift.id, event.id, EngineEventDeleteRequest(reason="Duplicate"),
            db=self.db, current_user=self.owner,
        )
        self.assertTrue(result["deleted"])


if __name__ == "__main__":
    unittest.main()
