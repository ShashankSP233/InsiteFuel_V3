"""
Displayed transfer totals net out corrections and voids, while shift balances
keep using every ledger row. Runs against an in-memory SQLite database.
"""
import unittest
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

import backend.models  # noqa: F401  (registers every table on Base.metadata)
from backend.database import Base
from backend.models.vessel import Vessel
from backend.services.dashboard_service import DashboardService
from backend.services.fuel_service import FuelService
from backend.services.shift_fuel_report_service import ShiftFuelReportService
from backend.services.transfer_service import TransferService


@compiles(JSONB, "sqlite")
def _jsonb_as_json_on_sqlite(type_, compiler, **kw):
    return "JSON"


def dec(value):
    return Decimal(str(value))


class TransferReportTotalsTest(unittest.TestCase):
    D1 = date(2026, 10, 13)

    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine, autoflush=False)()
        self.a = self._vessel("Alpha", "A1")
        self.b = self._vessel("Bravo", "B1")
        self.c = self._vessel("Charlie", "C1")
        self.shift = {
            vessel: FuelService.establish_initial_opening_fuel(
                self.db, vessel, self.D1, dec(1000), created_by_user_id=1
            )
            for vessel in (self.a, self.b, self.c)
        }
        self.db.flush()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def _vessel(self, name, code):
        vessel = Vessel(
            project_id=1, name=name, code=code, vessel_type="Dredger",
            is_active=True, fuel_threshold_litres=dec(0),
        )
        self.db.add(vessel)
        self.db.flush()
        return vessel.id

    def _approved(self, source, dest, sent, received):
        transfer = TransferService.initiate_transfer(
            self.db, source, self.shift[source].id, dest, self.shift[dest].id, dec(sent), 1,
        )
        TransferService.confirm_receiving(self.db, transfer.id, dec(received), 1)
        TransferService.submit_for_manager_review(self.db, transfer.id, 1)
        TransferService.approve_transfer(self.db, transfer.id, 1)
        self.db.flush()
        return transfer

    def _balance(self, vessel):
        return FuelService.calculate_shift_balance(self.db, self.shift[vessel].id)

    def _report(self, vessel):
        rows = ShiftFuelReportService.get_rows(
            self.db, from_date=self.D1, to_date=self.D1, vessel_id=vessel
        )
        self.assertEqual(len(rows), 1)
        return rows[0]

    def _dashboard(self, vessel):
        return DashboardService._get_shift_balances(self.db, [self.shift[vessel]])[self.shift[vessel].id]

    def _assert_transfers(self, vessel, transfer_in, transfer_out):
        balance = self._balance(vessel)
        self.assertEqual((dec(balance["transfer_in"]), dec(balance["transfer_out"])), (dec(transfer_in), dec(transfer_out)))
        dashboard = self._dashboard(vessel)
        self.assertEqual((dashboard["transfer_in"], dashboard["transfer_out"]), (dec(transfer_in), dec(transfer_out)))
        report = self._report(vessel)
        self.assertEqual((dec(report["transfer_in_quantity"]), dec(report["transfer_out_quantity"])), (dec(transfer_in), dec(transfer_out)))
        return report

    def test_plain_transfer(self):
        self._approved(self.a, self.b, 200, 190)
        report = self._assert_transfers(self.a, 0, 200)
        self.assertEqual(report["transfer_out_vessels"], "Bravo")
        report = self._assert_transfers(self.b, 190, 0)
        self.assertEqual(report["transfer_in_vessels"], "Alpha")

    def test_voided_transfer_disappears_from_totals(self):
        transfer = self._approved(self.a, self.b, 200, 190)
        TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="Duplicate")
        self.db.flush()
        report = self._assert_transfers(self.a, 0, 0)
        self.assertIsNone(report["transfer_out_vessels"])
        self.assertIsNone(report["transfer_in_vessels"])
        self._assert_transfers(self.b, 0, 0)
        # Balances are back to the opening fuel.
        self.assertEqual(dec(self._balance(self.a)["closing_fuel"]), dec(1000))
        self.assertEqual(dec(self._dashboard(self.b)["closing_fuel"]), dec(1000))

    def test_corrected_transfer_shows_corrected_quantity(self):
        transfer = self._approved(self.a, self.b, 200, 190)
        TransferService.correct_approved_transfer(
            self.db, transfer_id=transfer.id, corrected_by_user_id=1,
            initiated_quantity=dec(150), received_quantity=dec(145), correction_reason="Fix",
        )
        self.db.flush()
        TransferService.correct_approved_transfer(
            self.db, transfer_id=transfer.id, corrected_by_user_id=1,
            initiated_quantity=dec(160), received_quantity=dec(155), correction_reason="Fix again",
        )
        self.db.flush()
        self._assert_transfers(self.a, 0, 160)
        self._assert_transfers(self.b, 155, 0)
        self.assertEqual(dec(self._balance(self.a)["closing_fuel"]), dec(840))
        self.assertEqual(dec(self._balance(self.b)["closing_fuel"]), dec(1155))

    def test_correction_to_zero_received_then_void(self):
        transfer = self._approved(self.a, self.b, 200, 190)
        TransferService.correct_approved_transfer(
            self.db, transfer_id=transfer.id, corrected_by_user_id=1,
            initiated_quantity=dec(150), received_quantity=dec(0), correction_reason="Fix",
        )
        self.db.flush()
        self._assert_transfers(self.a, 0, 150)
        self._assert_transfers(self.b, 0, 0)
        TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=1, reason="Never happened")
        self.db.flush()
        self._assert_transfers(self.a, 0, 0)
        self._assert_transfers(self.b, 0, 0)

    def test_sending_and_receiving_in_one_shift_stay_separate(self):
        self._approved(self.a, self.b, 300, 300)
        self._approved(self.c, self.a, 100, 100)
        report = self._assert_transfers(self.a, 100, 300)
        self.assertEqual(report["transfer_out_vessels"], "Bravo")
        self.assertEqual(report["transfer_in_vessels"], "Charlie")

    def test_voiding_one_of_two_transfers_keeps_the_other(self):
        first = self._approved(self.a, self.b, 200, 200)
        self._approved(self.a, self.c, 50, 50)
        TransferService.void_transfer(self.db, transfer_id=first.id, voided_by_user_id=1, reason="Duplicate")
        self.db.flush()
        report = self._assert_transfers(self.a, 0, 50)
        self.assertEqual(report["transfer_out_vessels"], "Charlie")
        self._assert_transfers(self.b, 0, 0)


if __name__ == "__main__":
    unittest.main()
