"""Shift creation guards and latest-shift lookup."""
import unittest
from datetime import date, timedelta
from unittest.mock import patch

from backend.routes.fuel import list_latest_vessel_shifts
from backend.models.vessel_type import VesselType
from backend.services.fuel_service import FuelService
from backend.services.vessel_type_service import requires_dredging_data
from backend.tests.support import SqliteTestCase, dec
from backend.utils.time import now_ist


class FutureShiftTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.vessel = self.make_vessel()

    def test_initial_opening_cannot_be_in_the_future(self):
        tomorrow = now_ist().date() + timedelta(days=1)
        with self.assertRaisesRegex(ValueError, "after today"):
            FuelService.establish_initial_opening_fuel(self.db, self.vessel, tomorrow, dec(100), 1)

    def test_next_shift_cannot_be_in_the_future(self):
        today = now_ist().date()
        first = FuelService.establish_initial_opening_fuel(self.db, self.vessel, today, dec(100), 1)
        first.status = "CLOSED"
        first.calculated_closing_fuel = dec(100)
        self.db.flush()
        evening = FuelService.get_or_create_shift(self.db, self.vessel, today, "EVENING", 1)
        evening.status = "CLOSED"
        evening.calculated_closing_fuel = dec(100)
        self.db.flush()

        with self.assertRaisesRegex(ValueError, "after today"):
            FuelService.get_or_create_shift(self.db, self.vessel, today + timedelta(days=1), "MORNING", 1)

    def test_existing_future_shift_can_still_be_loaded(self):
        """Old data may hold future-dated shifts; reading them must keep working."""
        future = now_ist().date() + timedelta(days=3)
        with patch.object(FuelService, "ensure_not_future"):
            created = FuelService.establish_initial_opening_fuel(self.db, self.vessel, future, dec(100), 1)
        self.assertEqual(
            FuelService.get_or_create_shift(self.db, self.vessel, future, "MORNING", 1).id, created.id
        )


class LatestShiftTest(SqliteTestCase):
    def test_latest_shift_is_the_evening_of_the_last_day(self):
        vessel = self.make_vessel()
        day = date(2026, 12, 1)
        morning = FuelService.establish_initial_opening_fuel(self.db, vessel, day, dec(100), 1)
        morning.status = "CLOSED"
        morning.calculated_closing_fuel = dec(100)
        self.db.flush()
        evening = FuelService.get_or_create_shift(self.db, vessel, day, "EVENING", 1)
        self.db.commit()

        rows = list_latest_vessel_shifts(db=self.db, current_user=None)
        self.assertEqual([(row["vessel_id"], row["shift_id"]) for row in rows], [(vessel, evening.id)])

    def test_vessel_without_shifts_is_listed(self):
        vessel = self.make_vessel()
        rows = list_latest_vessel_shifts(db=self.db, current_user=None)
        self.assertEqual(rows[0]["vessel_id"], vessel)
        self.assertIsNone(rows[0]["shift_id"])



class DredgingDataRuleTest(SqliteTestCase):
    def add_type(self, name, flag):
        self.db.add(VesselType(name=name, is_active=True, requires_dredging_data=flag))
        self.db.flush()

    def test_unset_flag_keeps_the_old_name_rule(self):
        self.add_type("Dredger", None)
        self.add_type("Tanker", None)
        self.assertTrue(requires_dredging_data(self.db, "Dredger"))
        self.assertFalse(requires_dredging_data(self.db, "Tanker"))
        # A type text with no row in the list behaves as before too.
        self.assertFalse(requires_dredging_data(self.db, "Barge"))

    def test_flag_overrides_the_name(self):
        self.add_type("Cutter Suction Dredger", True)
        self.add_type("Dredger", False)
        self.assertTrue(requires_dredging_data(self.db, "Cutter Suction Dredger"))
        self.assertFalse(requires_dredging_data(self.db, "Dredger"))

    def test_close_requires_dredging_data_for_flagged_type(self):
        self.add_type("Cutter", True)
        vessel = self.make_vessel(vessel_type="Cutter")
        shift = FuelService.establish_initial_opening_fuel(self.db, vessel, date(2026, 12, 1), dec(100), 1)
        with self.assertRaisesRegex(ValueError, "advancement is required"):
            FuelService.close_shift(self.db, shift.id, 1)


if __name__ == "__main__":
    unittest.main()
