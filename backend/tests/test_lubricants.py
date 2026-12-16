"""Lubricant stock per vessel: admin-only, dated changes, append-only."""
import io
import unittest
from datetime import date, timedelta
from unittest.mock import patch

from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy import select

from backend.dependencies import require_roles
from backend.models.audit_log import AuditLog
from backend.models.lubricant import LubricantTransaction, VesselLubricant
from backend.models.user import UserRole
from backend.services import lubricant_service
from backend.services.lubricant_service import LubricantService, register_workbook, registers_workbook
from backend.tests.support import SqliteTestCase, dec

D1, D2, D3 = date(2026, 11, 1), date(2026, 11, 8), date(2026, 11, 20)


class LubricantTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        # Row locks are PostgreSQL-only; SQLite ignores FOR UPDATE anyway.
        patcher = patch.object(lubricant_service.FuelService, "lock_vessels", return_value={})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.a = self.make_vessel("Alpha", "A1")
        self.b = self.make_vessel("Bravo", "B1")
        self.oil = LubricantService.create_lubricant(self.db, name="Engine oil 15W40", unit="L", user_id=1)
        self.grease = LubricantService.create_lubricant(self.db, name="Grease MP3", unit="kg", user_id=1)
        LubricantService.add_to_vessel(self.db, vessel_id=self.a, lubricant_id=self.oil.id,
                                       opening_quantity=dec(200), opening_date=D1, user_id=1)

    def balance(self, vessel, lubricant):
        rows = {r["lubricant_id"]: r for r in LubricantService.vessel_summary(self.db, vessel)}
        return rows[lubricant.id]["balance"] if lubricant.id in rows else None

    def entry(self, kind, qty, day=D2, vessel=None, lubricant=None, remarks=None):
        return LubricantService.record_entry(
            self.db, vessel_id=vessel or self.a, lubricant_id=(lubricant or self.oil).id,
            entry_date=day, transaction_type=kind, quantity=dec(qty), remarks=remarks, user_id=1)

    def test_master_names_are_unique_and_units_checked(self):
        with self.assertRaisesRegex(ValueError, "already exists"):
            LubricantService.create_lubricant(self.db, name="engine OIL 15w40", unit="L", user_id=1)
        with self.assertRaisesRegex(ValueError, "Unit"):
            LubricantService.create_lubricant(self.db, name="Other", unit="gal", user_id=1)
        with self.assertRaisesRegex(ValueError, "unit cannot change"):
            LubricantService.update_lubricant(self.db, self.oil.id, unit="kg", user_id=1)

    def test_receipt_consumption_and_adjustments(self):
        self.entry("RECEIPT", 50)
        self.entry("CONSUMPTION", 30, D3)
        self.entry("ADJUSTMENT_OUT", 5, D3)
        self.entry("ADJUSTMENT_IN", 1.5, D3)
        self.assertEqual(self.balance(self.a, self.oil), dec("216.5"))

    def test_stock_cannot_go_below_zero_even_when_back_dated(self):
        self.entry("CONSUMPTION", 150, D3)
        with self.assertRaisesRegex(ValueError, "cannot go below zero"):
            self.entry("CONSUMPTION", 100, D2)

    def test_changes_need_a_carried_lubricant_and_a_date_after_the_opening(self):
        with self.assertRaisesRegex(ValueError, "does not carry"):
            self.entry("RECEIPT", 5, lubricant=self.grease)
        with self.assertRaisesRegex(ValueError, "cannot be earlier"):
            self.entry("RECEIPT", 5, day=D1 - timedelta(days=1))
        with self.assertRaisesRegex(ValueError, "future"):
            self.entry("RECEIPT", 5, day=date.today() + timedelta(days=2))

    def test_transfer_moves_stock_and_starts_tracking_on_the_receiver(self):
        out_row, in_row = LubricantService.record_transfer(
            self.db, from_vessel_id=self.a, to_vessel_id=self.b, lubricant_id=self.oil.id,
            entry_date=D2, quantity=dec(40), remarks="For the winch", user_id=1)
        self.assertEqual((out_row.paired_transaction_id, in_row.paired_transaction_id), (in_row.id, out_row.id))
        self.assertEqual(self.balance(self.a, self.oil), dec(160))
        self.assertEqual(self.balance(self.b, self.oil), dec(40))
        link = self.db.scalar(select(VesselLubricant).where(VesselLubricant.vessel_id == self.b))
        self.assertTrue(link.is_active)

    def test_transfer_more_than_stock_is_refused(self):
        with self.assertRaisesRegex(ValueError, "below zero"):
            LubricantService.record_transfer(
                self.db, from_vessel_id=self.a, to_vessel_id=self.b, lubricant_id=self.oil.id,
                entry_date=D2, quantity=dec(201), remarks=None, user_id=1)

    def test_void_reverses_both_sides_of_a_transfer(self):
        out_row, _ = LubricantService.record_transfer(
            self.db, from_vessel_id=self.a, to_vessel_id=self.b, lubricant_id=self.oil.id,
            entry_date=D2, quantity=dec(40), remarks=None, user_id=1)
        reversals = LubricantService.void_entry(self.db, transaction_id=out_row.id, reason="Wrong vessel", user_id=1)
        self.assertEqual(len(reversals), 2)
        self.assertEqual(self.balance(self.a, self.oil), dec(200))
        self.assertEqual(self.balance(self.b, self.oil), dec(0))
        with self.assertRaisesRegex(ValueError, "already been voided"):
            LubricantService.void_entry(self.db, transaction_id=out_row.id, reason="again", user_id=1)
        # Nothing was edited or deleted: two openings, the pair, two reversals.
        self.assertEqual(self.db.query(LubricantTransaction).count(), 6)

    def test_void_that_would_go_negative_is_refused(self):
        receipt = self.entry("RECEIPT", 100, D2)
        self.entry("CONSUMPTION", 250, D3)
        with self.assertRaisesRegex(ValueError, "below zero"):
            LubricantService.void_entry(self.db, transaction_id=receipt.id, reason="typo", user_id=1)

    def test_opening_cannot_be_voided(self):
        opening = self.db.scalar(select(LubricantTransaction).where(LubricantTransaction.transaction_type == "OPENING"))
        with self.assertRaisesRegex(ValueError, "adjustment"):
            LubricantService.void_entry(self.db, transaction_id=opening.id, reason="x", user_id=1)

    def test_stop_tracking_needs_zero_stock(self):
        with self.assertRaisesRegex(ValueError, "still has 200"):
            LubricantService.set_vessel_lubricant_active(
                self.db, vessel_id=self.a, lubricant_id=self.oil.id, is_active=False, user_id=1)
        self.entry("CONSUMPTION", 200)
        LubricantService.set_vessel_lubricant_active(
            self.db, vessel_id=self.a, lubricant_id=self.oil.id, is_active=False, user_id=1)
        with self.assertRaisesRegex(ValueError, "does not carry"):
            self.entry("RECEIPT", 5, D3)

    def test_register_rows_like_the_spreadsheet(self):
        LubricantService.add_to_vessel(self.db, vessel_id=self.a, lubricant_id=self.grease.id,
                                       opening_quantity=dec(10), opening_date=D1, user_id=1)
        self.entry("RECEIPT", 50, D2, remarks="Supplier X")
        self.entry("CONSUMPTION", 20, D2)
        LubricantService.record_transfer(
            self.db, from_vessel_id=self.a, to_vessel_id=self.b, lubricant_id=self.oil.id,
            entry_date=D3, quantity=dec(30), remarks=None, user_id=1)
        consumed = self.entry("CONSUMPTION", 2, D3, lubricant=self.grease)
        LubricantService.void_entry(self.db, transaction_id=consumed.id, reason="Not used", user_id=1)

        reg = LubricantService.register(self.db, vessel_id=self.a, from_date=D2, to_date=None)
        oil, grease = str(self.oil.id), str(self.grease.id)
        self.assertEqual([r["date"] for r in reg["rows"]], [D2, D3])
        day2 = reg["rows"][0]["cells"][oil]
        self.assertEqual((day2["opening"], day2["received"], day2["consumption"], day2["balance"]),
                         (dec(200), dec(50), dec(20), dec(230)))
        self.assertEqual(day2["remarks"], "Supplier X")
        day3 = reg["rows"][1]["cells"]
        self.assertEqual((day3[oil]["transferred"], day3[oil]["balance"]), (dec(30), dec(200)))
        self.assertIn("To Bravo", day3[oil]["remarks"])
        self.assertEqual((day3[grease]["consumption"], day3[grease]["balance"]), (dec(0), dec(10)))
        self.assertIn("Voided: Not used", day3[grease]["remarks"])
        self.assertEqual(reg["start"], {oil: dec(200), grease: dec(10)})
        self.assertEqual(reg["closing"], {oil: dec(200), grease: dec(10)})
        voided = [e for e in reg["entries"] if e["is_voided"]]
        self.assertEqual([e["id"] for e in voided], [consumed.id])

        sheet = load_workbook(io.BytesIO(register_workbook(reg))).active
        self.assertEqual(sheet["A1"].value, "DATE")
        self.assertEqual(sheet["B1"].value, "Engine oil 15W40 (L)")
        self.assertEqual([sheet.cell(row=2, column=c).value for c in range(2, 8)],
                         ["Opening Balance", "Received", "Consumption", "Transferred", "Balance", "Remarks"])
        self.assertEqual(sheet["H1"].value, "Grease MP3 (kg)")
        # Day 2: grease did not change, its stock is carried.
        self.assertEqual((sheet["H3"].value, sheet["L3"].value), (10, 10))
        self.assertEqual(sheet["F3"].value, 230)

    def test_export_of_several_vessels_has_one_tab_each(self):
        self.entry("CONSUMPTION", 20)
        long_a = self.make_vessel("Very long vessel name number one: dredger/A", "L1")
        long_b = self.make_vessel("Very long vessel name number one: dredger/B", "L2")
        registers = [LubricantService.register(self.db, vessel_id=v, from_date=None, to_date=None) for v in (self.a, self.b, long_a, long_b)]
        book = load_workbook(io.BytesIO(registers_workbook(registers)))
        self.assertEqual(book.sheetnames[:2], ["Alpha", "Bravo"])
        # Excel tab names: at most 31 characters, no ":" or "/", and unique.
        self.assertEqual(book.sheetnames[2], "Very long vessel name number on")
        self.assertEqual(book.sheetnames[3], "Very long vessel name numbe (2)")
        self.assertTrue(all(len(n) <= 31 and ":" not in n and "/" not in n for n in book.sheetnames))
        alpha = book["Alpha"]
        self.assertEqual((alpha["A1"].value, alpha["B1"].value), ("DATE", "Engine oil 15W40 (L)"))
        self.assertEqual(alpha["F4"].value, 180)
        self.assertIn("No lubricants", book["Bravo"]["A2"].value)

    def test_changes_are_audited(self):
        self.entry("RECEIPT", 5)
        actions = set(self.db.scalars(select(AuditLog.action)))
        self.assertTrue({"CREATE_LUBRICANT", "ADD_VESSEL_LUBRICANT", "RECORD_LUBRICANT_CHANGE"} <= actions)


class LubricantAccessTest(unittest.TestCase):
    def test_only_administrators(self):
        dependency = require_roles(UserRole.ADMIN)
        for role in ("MANAGER", "OPERATOR"):
            with self.assertRaises(HTTPException) as caught:
                dependency(current_user=type("U", (), {"role": role})())
            self.assertEqual(caught.exception.status_code, 403)

    def test_every_lubricant_route_requires_admin(self):
        from backend.routes import lubricants
        for route in lubricants.router.routes:
            deps = [d.call for d in route.dependant.dependencies]
            self.assertIn(lubricants.admin_only, deps, route.path)


if __name__ == "__main__":
    unittest.main()
