"""Single-shift days: a MORNING marked as the day's only shift records an
empty, closed EVENING when it closes."""
import unittest
from datetime import date, timedelta

from sqlalchemy import func, select

from backend.models.audit_log import AuditLog
from backend.models.fuel import FuelTransaction
from backend.models.shift import Shift
from backend.models.sounding import Sounding
from backend.services.fuel_service import FuelService
from backend.tests.support import SqliteTestCase, dec
from backend.utils.time import now_ist

DAY = date(2026, 12, 1)


class SingleShiftDayTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.vessel = self.make_vessel(vessel_type="Tug")
        self.morning = FuelService.establish_initial_opening_fuel(self.db, self.vessel, DAY, dec(500), 1)

    def add_sounding(self, shift):
        self.db.add(Sounding(shift_id=shift.id, vessel_id=self.vessel, report_date=shift.shift_date,
                             attachment_id=1, submitted_at=now_ist(), submitted_by_user_id=1))
        self.db.flush()

    def evening(self, day=DAY):
        return self.db.scalar(select(Shift).where(
            Shift.vessel_id == self.vessel, Shift.shift_date == day, Shift.shift_name == "EVENING"))

    def test_closing_a_marked_morning_records_an_empty_closed_evening(self):
        FuelService.set_single_shift_day(self.db, self.morning.id, True, 1)
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)

        evening = self.evening()
        self.assertIsNotNone(evening)
        self.assertEqual(evening.status, "CLOSED")
        self.assertEqual((evening.source, evening.close_source), ("SINGLE_SHIFT", "AUTO_SINGLE_SHIFT"))
        self.assertEqual(dec(evening.opening_fuel), dec(500))
        self.assertEqual(dec(evening.calculated_closing_fuel), dec(500))
        rows = self.db.scalar(select(func.count(FuelTransaction.id)).where(FuelTransaction.shift_id == evening.id))
        self.assertEqual(rows, 0)
        actions = list(self.db.scalars(select(AuditLog.action).where(AuditLog.entity_id == evening.id)))
        self.assertEqual(actions, ["CREATE_SHIFT", "CLOSE_SHIFT"])

        # The chain continues with the next day's morning, balance carried.
        nxt = FuelService.get_or_create_shift(self.db, self.vessel, DAY + timedelta(days=1), "MORNING", 1)
        self.assertEqual(dec(nxt.opening_fuel), dec(500))

    def test_flag_set_when_the_morning_is_started(self):
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        evening = FuelService.get_or_create_shift(self.db, self.vessel, DAY, "EVENING", 1)
        self.add_sounding(evening)
        FuelService.close_shift(self.db, evening.id, 1)
        nxt_day = DAY + timedelta(days=1)
        morning = FuelService.get_or_create_shift(self.db, self.vessel, nxt_day, "MORNING", 1, single_shift_day=True)
        self.assertTrue(morning.single_shift_day)
        self.add_sounding(morning)
        FuelService.close_shift(self.db, morning.id, 1)
        self.assertEqual(self.evening(nxt_day).source, "SINGLE_SHIFT")

    def test_unmarked_morning_creates_no_evening(self):
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        self.assertIsNone(self.evening())

    def test_flag_can_be_removed_while_open(self):
        FuelService.set_single_shift_day(self.db, self.morning.id, True, 1)
        FuelService.set_single_shift_day(self.db, self.morning.id, False, 1)
        self.assertIsNone(self.morning.single_shift_day)
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        self.assertIsNone(self.evening())

    def test_only_an_open_morning_can_be_marked(self):
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        with self.assertRaisesRegex(ValueError, "OPEN"):
            FuelService.set_single_shift_day(self.db, self.morning.id, True, 1)
        evening = FuelService.get_or_create_shift(self.db, self.vessel, DAY, "EVENING", 1)
        with self.assertRaisesRegex(ValueError, "MORNING"):
            FuelService.set_single_shift_day(self.db, evening.id, True, 1)

    def test_evening_cannot_be_started_as_single_shift(self):
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        with self.assertRaisesRegex(ValueError, "MORNING"):
            FuelService.get_or_create_shift(self.db, self.vessel, DAY, "EVENING", 1, single_shift_day=True)

    def test_no_second_evening_when_one_exists(self):
        FuelService.set_single_shift_day(self.db, self.morning.id, True, 1)
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        self.assertIsNone(FuelService._close_single_shift_evening(self.db, self.morning, 1))
        count = self.db.scalar(select(func.count(Shift.id)).where(Shift.shift_name == "EVENING"))
        self.assertEqual(count, 1)

    def test_iot_close_does_not_record_an_evening(self):
        FuelService.set_single_shift_day(self.db, self.morning.id, True, 1)
        FuelService.close_shift(self.db, self.morning.id, None, system_close=True)
        self.assertIsNone(self.evening())

    def test_evening_balance_matches_its_ledger(self):
        FuelService.set_single_shift_day(self.db, self.morning.id, True, 1)
        self.add_sounding(self.morning)
        FuelService.close_shift(self.db, self.morning.id, 1)
        evening = self.evening()
        from backend.services import ledger
        balances = ledger.shift_balances(self.db, [evening])[evening.id]
        self.assertEqual(dec(balances["closing_fuel"]), dec(500))


if __name__ == "__main__":
    unittest.main()
