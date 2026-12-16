"""The append-only fuel ledger: one summary for every balance, reversals
instead of edits, and the shared opening-fuel correction."""
import unittest
from datetime import date, datetime

from sqlalchemy import select

from backend.models.audit_log import AuditLog
from backend.models.engine import EngineEvent
from backend.models.equipment import Equipment
from backend.models.fuel import AdjustmentDirection, FuelTransaction, FuelTransactionType
from backend.services import ledger
from backend.services.engine_service import EngineService
from backend.services.fuel_service import FuelService
from backend.services.transfer_service import TransferService
from backend.tests.support import SqliteTestCase, dec
from backend.utils.time import IST

D1 = date(2026, 12, 1)
D2 = date(2026, 12, 2)


class LedgerTestCase(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.vessel = self.make_vessel()
        self.shift = FuelService.establish_initial_opening_fuel(self.db, self.vessel, D1, dec(1000), 1)

    def balance(self, shift):
        return FuelService.calculate_shift_balance(self.db, shift.id)

    def rows(self, **filters):
        statement = select(FuelTransaction).order_by(FuelTransaction.id)
        for name, value in filters.items():
            statement = statement.where(getattr(FuelTransaction, name) == value)
        return self.db.scalars(statement).all()

    def audits(self, action):
        return self.db.scalars(select(AuditLog).where(AuditLog.action == action)).all()

    def next_shift(self, shift, closing=None):
        """Close ``shift`` and open the one after it."""
        shift.status = "CLOSED"
        shift.calculated_closing_fuel = closing if closing is not None else self.balance(shift)["closing_fuel"]
        self.db.flush()
        if shift.shift_name == "MORNING":
            return FuelService.get_or_create_shift(self.db, self.vessel, shift.shift_date, "EVENING", 1)
        return FuelService.get_or_create_shift(self.db, self.vessel, D2, "MORNING", 1)

    def receipt(self, quantity, shift=None):
        shift = shift or self.shift
        return FuelService.record_receipt(self.db, self.vessel, shift.shift_date, shift.shift_name, dec(quantity), 1)


class SummaryTest(LedgerTestCase):
    def test_old_style_rows_keep_their_effect(self):
        """Rows written before the migration have no reversal link."""
        self.receipt(500)
        FuelService.record_engine_consumption(self.db, self.vessel, D1, "MORNING", dec(120), None, 1)
        FuelService.record_adjustment(self.db, self.vessel, D1, "MORNING", dec(30), AdjustmentDirection.OUT, 1, remarks="Spill")

        balance = self.balance(self.shift)
        self.assertEqual(balance["received_fuel"], dec(500))
        self.assertEqual(balance["engine_consumption"], dec(120))
        self.assertEqual(balance["adjustment_out"], dec(30))
        self.assertEqual(balance["closing_fuel"], dec(1000 + 500 - 120 - 30))

    def test_reversal_cancels_its_row_in_balance_and_display(self):
        original = self.receipt(500)
        self.db.add(ledger.reversal_of(original, created_by_user_id=1, remarks="test"))
        self.db.flush()

        balance = self.balance(self.shift)
        self.assertEqual(balance["received_fuel"], dec(0))
        self.assertEqual(balance["closing_fuel"], dec(1000))
        self.assertEqual(ledger.current_rows(self.rows()), [])

    def test_a_row_can_only_be_reversed_once(self):
        original = self.receipt(500)
        self.db.add(ledger.reversal_of(original, created_by_user_id=1, remarks="first"))
        self.db.flush()
        self.db.add(ledger.reversal_of(original, created_by_user_id=1, remarks="second"))
        with self.assertRaises(Exception):
            self.db.flush()

    def test_batched_balances_match_single_shift_balances(self):
        self.receipt(500)
        evening = self.next_shift(self.shift)
        self.receipt(40, evening)
        batched = ledger.shift_balances(self.db, [self.shift, evening])
        self.assertEqual(batched[self.shift.id], self.balance(self.shift))
        self.assertEqual(batched[evening.id], self.balance(evening))
        self.assertEqual(batched[evening.id]["closing_fuel"], dec(1540))


class ReceiptCorrectionTest(LedgerTestCase):
    def correct(self, transaction, quantity, **kwargs):
        values = dict(source_vessel_id=None, fuel_source=None, remarks=None, reason="Meter misread")
        values.update(kwargs)
        return FuelService.correct_admin_receipt(
            self.db, transaction_id=transaction.id, quantity=dec(quantity),
            corrected_by_user_id=2, **values,
        )

    def test_quantity_change_reverses_and_replaces_the_entry(self):
        original = self.receipt(1000)
        corrected = self.correct(original, 900, fuel_source="Barge 7")

        self.assertNotEqual(corrected.id, original.id)
        self.assertEqual(original.quantity, dec(1000), "the original row is never edited")
        reversal = self.rows(reverses_transaction_id=original.id)[0]
        self.assertEqual((reversal.transaction_type, reversal.quantity), ("RECEIPT", dec(1000)))
        self.assertEqual(corrected.quantity, dec(900))
        self.assertEqual(corrected.fuel_source, "Barge 7")
        self.assertEqual(corrected.transaction_date, original.transaction_date)

        balance = self.balance(self.shift)
        self.assertEqual(balance["received_fuel"], dec(900))
        self.assertEqual(balance["closing_fuel"], dec(1900))
        self.assertEqual(self.shift.calculated_closing_fuel, dec(1900))

        audit = self.audits("CORRECT_FUEL_RECEIPT")[-1]
        self.assertEqual(audit.old_values["quantity"], "1000.000")
        self.assertEqual(audit.new_values["current_transaction_id"], corrected.id)
        self.assertEqual(audit.new_values["reversal_transaction_id"], reversal.id)
        self.assertEqual(audit.reason, "Meter misread")

    def test_remarks_only_change_edits_in_place(self):
        original = self.receipt(1000)
        result = self.correct(original, 1000, remarks="Delivered late")
        self.assertEqual(result.id, original.id)
        self.assertEqual(original.remarks, "Delivered late")
        self.assertEqual(len(self.rows()), 1)

    def test_corrected_entry_can_be_corrected_again_but_not_the_original(self):
        original = self.receipt(1000)
        corrected = self.correct(original, 900)
        with self.assertRaisesRegex(ValueError, "already been corrected"):
            self.correct(original, 800)
        self.correct(corrected, 950)
        self.assertEqual(self.balance(self.shift)["received_fuel"], dec(950))

    def test_other_types_and_linked_receipts_are_refused(self):
        FuelService.record_adjustment(self.db, self.vessel, D1, "MORNING", dec(5), AdjustmentDirection.IN, 1, remarks="x")
        adjustment = self.rows(transaction_type="ADJUSTMENT")[0]
        with self.assertRaisesRegex(ValueError, "Only RECEIPT"):
            self.correct(adjustment, 6)

        linked = FuelService.add_transaction(
            self.db, self.vessel, D1, "MORNING", FuelTransactionType.RECEIPT, dec(10), 1,
            reference_type="IOT_PAYLOAD", reference_id=3,
        )
        with self.assertRaisesRegex(ValueError, "Linked receipt"):
            self.correct(linked, 12)

    def test_later_shifts_block_quantity_changes_unless_reconciled(self):
        original = self.receipt(1000)
        evening = self.next_shift(self.shift)
        self.assertEqual(evening.opening_fuel, dec(2000))
        self.shift.status = "OPEN"  # receipts are corrected on an open shift

        with self.assertRaisesRegex(ValueError, "later"):
            self.correct(original, 900)
        self.assertEqual(len(self.rows()), 1, "nothing was written")

        self.correct(original, 900, reconcile_downstream=True)
        self.assertEqual(evening.opening_fuel, dec(1900))
        self.assertEqual(evening.calculated_closing_fuel, dec(1900))


class EngineCorrectionTest(LedgerTestCase):
    START = datetime(2026, 12, 1, 6, 0, tzinfo=IST)

    def setUp(self):
        super().setUp()
        self.engine_row = Equipment(vessel_id=self.vessel, name="Main", equipment_type="ME", code="ME1", is_active=True)
        self.db.add(self.engine_row)
        self.db.flush()
        self.event = EngineService.create_engine_event(
            self.db, self.engine_row.id, self.shift.id,
            self.START, self.START.replace(hour=8), dec(10), 1, consumption=dec(20),
        )
        self.original = self.rows(transaction_type="ENGINE_CONSUMPTION")[0]

    def update(self, consumption, remarks=None, **kwargs):
        return EngineService.update_engine_event(
            self.db, event_id=self.event.id, shift_id=self.shift.id, equipment_id=self.engine_row.id,
            start_time=self.START, stop_time=self.START.replace(hour=8), lph_rate=dec(10),
            consumption=dec(consumption), remarks=remarks, corrected_by_user_id=2,
            reason="Wrong reading", **kwargs,
        )

    def test_consumption_change_reverses_and_replaces_the_entry(self):
        self.update(30)
        self.update(25)  # a second correction follows the chain

        self.assertEqual(self.original.quantity, dec(20), "the original row is never edited")
        current = EngineService._get_linked_fuel_transaction(self.db, self.event)
        self.assertEqual(current.quantity, dec(25))
        self.assertEqual(len(self.rows(reference_type="ENGINE_EVENT")), 5)  # 3 entries, 2 reversals
        balance = self.balance(self.shift)
        self.assertEqual(balance["engine_consumption"], dec(25))
        self.assertEqual(balance["closing_fuel"], dec(975))

        audit = self.audits("UPDATE_ENGINE_EVENT")[-1]
        self.assertEqual(audit.old_values["fuel_transaction"]["quantity"], "30.000")
        self.assertEqual(audit.new_values["fuel_transaction"]["id"], current.id)

    def test_non_fuel_change_adds_no_ledger_rows(self):
        self.update(20, remarks="Logged by chief engineer")
        self.assertEqual(self.event.remarks, "Logged by chief engineer")
        self.assertEqual(len(self.rows()), 1)

    def test_delete_keeps_the_entry_and_reverses_it(self):
        event_id = self.event.id
        EngineService.delete_engine_event(
            self.db, event_id=event_id, shift_id=self.shift.id, deleted_by_user_id=2, reason="Duplicate",
        )
        self.assertIsNone(self.db.get(EngineEvent, event_id))
        reversal = self.rows(reverses_transaction_id=self.original.id)[0]
        self.assertEqual(reversal.quantity, dec(20))
        self.assertEqual(self.balance(self.shift)["closing_fuel"], dec(1000))
        audit = self.audits("DELETE_ENGINE_EVENT")[-1]
        self.assertEqual(audit.old_values["fuel_transaction"]["reversal_transaction_id"], reversal.id)

    def test_later_shifts_block_changes_unless_reconciled(self):
        evening = self.next_shift(self.shift)
        self.shift.status = "OPEN"
        with self.assertRaisesRegex(ValueError, "later|subsequent"):
            self.update(30)
        with self.assertRaisesRegex(ValueError, "later|subsequent"):
            EngineService.delete_engine_event(
                self.db, event_id=self.event.id, shift_id=self.shift.id, deleted_by_user_id=2, reason="x",
            )
        self.assertEqual(len(self.rows()), 1, "nothing was written")

        self.update(30, reconcile_downstream=True)
        self.assertEqual(evening.opening_fuel, dec(970))


class OpeningFuelCorrectionTest(LedgerTestCase):
    def test_manager_correction_recalculates_and_audits(self):
        self.receipt(100)
        FuelService.correct_opening_fuel(self.db, self.shift.id, dec(1050), 1, "Dip re-read")
        self.assertEqual(self.shift.opening_fuel, dec(1050))
        self.assertEqual(self.shift.calculated_closing_fuel, dec(1150))
        audit = self.audits("CORRECT_OPENING_FUEL")[-1]
        self.assertEqual(dec(audit.old_values["opening_fuel"]), dec(1000))
        self.assertEqual(dec(audit.new_values["opening_fuel"]), dec(1050))

    def test_manager_correction_is_refused_once_later_shifts_exist(self):
        evening = self.next_shift(self.shift)
        with self.assertRaisesRegex(ValueError, "later shifts exist"):
            FuelService.correct_opening_fuel(self.db, self.shift.id, dec(1050), 1, "x")
        self.assertEqual((self.shift.opening_fuel, evening.opening_fuel), (dec(1000), dec(1000)))

    def test_admin_correction_reconciles_every_later_shift(self):
        evening = self.next_shift(self.shift, closing=dec(1000))
        self.receipt(10, evening)
        next_morning = self.next_shift(evening)
        # Drift: the next morning opened from a stale closing figure.
        next_morning.opening_fuel = dec(990)
        evening.status = "OPEN"
        self.db.flush()

        FuelService.correct_admin_opening_fuel(
            self.db, shift_id=next_morning.id, new_opening_fuel=dec(1010),
            corrected_by_user_id=1, reason="Realign with previous closing",
        )
        self.assertEqual((next_morning.opening_fuel, next_morning.calculated_closing_fuel), (dec(1010), dec(1010)))
        audit = self.audits("CORRECT_SHIFT_OPENING_FUEL")[-1]
        self.assertEqual(dec(audit.old_values["opening_fuel"]), dec(990))

    def test_admin_correction_must_match_previous_closing(self):
        evening = self.next_shift(self.shift, closing=dec(1000))
        with self.assertRaisesRegex(ValueError, "must match the previous shift"):
            FuelService.correct_admin_opening_fuel(
                self.db, shift_id=evening.id, new_opening_fuel=dec(1200),
                corrected_by_user_id=1, reason="x",
            )

    def test_negative_downstream_balance_changes_nothing(self):
        self.receipt(100)
        evening = self.next_shift(self.shift)
        FuelService.record_engine_consumption(self.db, self.vessel, D1, "EVENING", dec(1050), None, 1)
        self.shift.status = "OPEN"
        self.shift.opening_fuel = dec(1000)
        self.db.flush()
        before = (self.shift.opening_fuel, self.shift.calculated_closing_fuel,
                  evening.opening_fuel, evening.calculated_closing_fuel)

        # No earlier shift, so the admin path accepts any value; 900 would
        # leave the evening at 1000 - 1050 = -50.
        with self.assertRaisesRegex(ValueError, "short by"):
            FuelService.correct_admin_opening_fuel(
                self.db, shift_id=self.shift.id, new_opening_fuel=dec(900),
                corrected_by_user_id=1, reason="x",
            )
        self.assertEqual(
            (self.shift.opening_fuel, self.shift.calculated_closing_fuel,
             evening.opening_fuel, evening.calculated_closing_fuel),
            before,
        )


class TransferLinkTest(LedgerTestCase):
    def setUp(self):
        super().setUp()
        self.other = self.make_vessel("Bravo", "B1")
        self.other_shift = FuelService.establish_initial_opening_fuel(self.db, self.other, D1, dec(0), 1)

    def approved(self, sent=200, received=190):
        transfer = TransferService.initiate_transfer(
            self.db, self.vessel, self.shift.id, self.other, self.other_shift.id, dec(sent), 1,
        )
        TransferService.confirm_receiving(self.db, transfer.id, dec(received), 1)
        TransferService.approve_transfer(self.db, transfer.id, 2)
        return transfer

    def test_new_transfer_rows_name_their_transfer(self):
        transfer = self.approved()
        TransferService.correct_approved_transfer(
            self.db, transfer.id, 2, initiated_quantity=dec(180), received_quantity=dec(175),
            correction_reason="Recount",
        )
        rows = self.rows()
        self.assertTrue(rows)
        self.assertEqual({row.transfer_id for row in rows}, {transfer.id})
        self.assertEqual(self.balance(self.shift)["transfer_out"], dec(180))
        self.assertEqual(self.balance(self.other_shift)["transfer_in"], dec(175))

    def test_void_cancels_corrected_transfer(self):
        transfer = self.approved()
        TransferService.correct_approved_transfer(
            self.db, transfer.id, 2, initiated_quantity=dec(180), received_quantity=dec(175),
            correction_reason="Recount",
        )
        TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=2, reason="Never happened")
        self.assertEqual(self.balance(self.shift)["closing_fuel"], dec(1000))
        self.assertEqual(self.balance(self.other_shift)["closing_fuel"], dec(0))
        self.assertEqual(self.balance(self.shift)["transfer_out"], dec(0))

    def test_old_rows_without_link_still_resolve(self):
        """Rows from before the migration carry no transfer_id."""
        transfer = self.approved()
        for row in self.rows():
            row.transfer_id = None
        self.db.flush()
        TransferService.correct_approved_transfer(
            self.db, transfer.id, 2, initiated_quantity=dec(150), received_quantity=dec(150),
            correction_reason="Recount",
        )
        self.assertEqual(self.balance(self.shift)["transfer_out"], dec(150))
        TransferService.void_transfer(self.db, transfer_id=transfer.id, voided_by_user_id=2, reason="x")
        self.assertEqual(self.balance(self.shift)["closing_fuel"], dec(1000))
        self.assertEqual(self.balance(self.other_shift)["closing_fuel"], dec(0))


if __name__ == "__main__":
    unittest.main()
