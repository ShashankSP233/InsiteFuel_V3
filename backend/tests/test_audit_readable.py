"""
Readable audit log: categories, filters (category, date, vessel, shift, search)
and name enrichment. Runs against an in-memory SQLite database.
"""
import re
import unittest
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker

import backend.models  # noqa: F401  (registers every table on Base.metadata)
from backend.database import Base
from backend.models.audit_log import AuditLog
from backend.models.user import User
from backend.models.vessel import Vessel
from backend.services.audit_service import (
    ACTION_CATEGORY,
    AuditService,
    build_audit_query,
    enrich_audit_rows,
)
from backend.services.fuel_service import FuelService
from backend.services.transfer_service import TransferService
from backend.utils.time import IST


@compiles(JSONB, "sqlite")
def _jsonb_as_json_on_sqlite(type_, compiler, **kw):
    return "JSON"


def dec(value):
    return Decimal(str(value))


class AuditReadableTest(unittest.TestCase):
    D1 = date(2026, 10, 13)

    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine, autoflush=False)()
        self.db.add(User(id=1, username="ravi", password_hash="x", role="ADMIN", full_name="Ravi Kumar", is_active=True))
        self.db.flush()
        self.source_id = self._vessel("Source Vessel", "SV1")
        self.dest_id = self._vessel("Dest Vessel", "DV1")
        self.other_id = self._vessel("Other Vessel", "OV1")
        self.source_morning = FuelService.establish_initial_opening_fuel(
            self.db, self.source_id, self.D1, dec(1000), created_by_user_id=1
        )
        self.dest_morning = FuelService.establish_initial_opening_fuel(
            self.db, self.dest_id, self.D1, dec(100), created_by_user_id=1
        )
        self.other_morning = FuelService.establish_initial_opening_fuel(
            self.db, self.other_id, self.D1, dec(50), created_by_user_id=1
        )
        self.transfer = TransferService.initiate_transfer(
            self.db, self.source_id, self.source_morning.id,
            self.dest_id, self.dest_morning.id, dec(200), 1,
        )
        TransferService.confirm_receiving(self.db, self.transfer.id, dec(190), 1)
        TransferService.submit_for_manager_review(self.db, self.transfer.id, 1)
        TransferService.approve_transfer(self.db, self.transfer.id, 1)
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

    def _rows(self, **filters):
        return self.db.scalars(build_audit_query(**filters)).all()

    def _actions(self, **filters):
        return {row.action for row in self._rows(**filters)}

    def test_every_logged_action_has_a_category(self):
        backend_dir = Path(__file__).resolve().parents[1]
        actions = set()
        for path in list((backend_dir / "services").glob("*.py")) + list((backend_dir / "routes").glob("*.py")):
            actions |= set(re.findall(r'action="([A-Z_]+)"', path.read_text(encoding="utf-8")))
        self.assertTrue(actions)
        self.assertEqual(sorted(actions - set(ACTION_CATEGORY)), [])

    def test_category_filter(self):
        transfer_actions = self._actions(category="transfers")
        self.assertIn("APPROVE_TRANSFER", transfer_actions)
        self.assertTrue(all(ACTION_CATEGORY[a] == "transfers" for a in transfer_actions))
        self.assertEqual(self._rows(category="no-such-category"), [])

    def test_corrections_filter(self):
        self.assertEqual(self._actions(category="corrections"), set())
        TransferService.void_transfer(
            self.db, transfer_id=self.transfer.id, voided_by_user_id=1, reason="Entered twice"
        )
        self.db.flush()
        self.assertIn("VOID_TRANSFER", self._actions(category="corrections"))
        self.assertNotIn("INITIATE_TRANSFER", self._actions(category="corrections"))

    def test_shift_filter_includes_related_records_only(self):
        rows = self._rows(shift_id=self.source_morning.id)
        actions = {row.action for row in rows}
        self.assertIn("ESTABLISH_INITIAL_OPENING_FUEL", actions)
        self.assertIn("APPROVE_TRANSFER", actions)
        self.assertIn("CREATE_FUEL_TRANSACTION", actions)
        shift_rows = [r for r in rows if r.entity == "shifts"]
        self.assertTrue(all(r.entity_id == self.source_morning.id for r in shift_rows))

        other = self._rows(shift_id=self.other_morning.id)
        self.assertFalse(any(r.entity == "transfers" for r in other))

    def test_vessel_filter(self):
        source_rows = self._rows(vessel_id=self.source_id)
        self.assertIn("APPROVE_TRANSFER", {r.action for r in source_rows})
        other_rows = self._rows(vessel_id=self.other_id)
        self.assertEqual({r.action for r in other_rows}, {"ESTABLISH_INITIAL_OPENING_FUEL"})

    def test_date_filter(self):
        old = AuditService.log(
            self.db, user_id=1, action="UPDATE_SITE", entity="sites", entity_id=9,
            old_values={"name": "A"}, new_values={"name": "B"},
        )
        old.created_at = datetime(2025, 1, 5, 23, 30, tzinfo=IST)
        self.db.flush()
        ids = {r.id for r in self._rows(from_date=date(2025, 1, 5), to_date=date(2025, 1, 5))}
        self.assertEqual(ids, {old.id})
        later = {r.id for r in self._rows(from_date=date(2025, 1, 6))}
        self.assertNotIn(old.id, later)
        self.assertTrue(later)

    def test_search_matches_reason_details_and_values(self):
        TransferService.void_transfer(
            self.db, transfer_id=self.transfer.id, voided_by_user_id=1, reason="Duplicate receipt slip"
        )
        self.db.flush()
        self.assertIn("VOID_TRANSFER", self._actions(search="duplicate RECEIPT"))
        self.assertEqual(self._rows(search="zzz-not-there"), [])

    def test_enrichment_names_people_vessels_shifts_and_transfers(self):
        rows = self._rows(action="APPROVE_TRANSFER")
        (entry,) = enrich_audit_rows(self.db, rows)
        self.assertEqual(entry["user_name"], "Ravi Kumar")
        self.assertEqual(entry["category"], "transfers")
        ctx = entry["context"]
        self.assertEqual(ctx["transfer_label"], f"Transfer #{self.transfer.id} · Source Vessel → Dest Vessel")
        self.assertEqual(ctx["from_shift_label"], "Source Vessel · 13 Oct 2026 · Morning")

        initial = self._rows(action="ESTABLISH_INITIAL_OPENING_FUEL", vessel_id=self.dest_id)
        (entry,) = enrich_audit_rows(self.db, initial)
        self.assertEqual(entry["context"]["shift_label"], "Dest Vessel · 13 Oct 2026 · Morning")
        self.assertEqual(entry["context"]["vessel_name"], "Dest Vessel")
        self.assertEqual(entry["refs"][f"vessel:{self.dest_id}"], "Dest Vessel")

    def test_enrichment_survives_missing_references(self):
        entry = AuditService.log(
            self.db, user_id=None, action="DELETE_ENGINE_EVENT", entity="engine_events",
            entity_id=999, old_values={"shift_id": 12345, "equipment_id": 777}, new_values=None,
        )
        self.db.flush()
        (row,) = enrich_audit_rows(self.db, [entry])
        self.assertIsNone(row["user_name"])
        self.assertEqual(row["context"]["shift_label"], "Shift #12345")


if __name__ == "__main__":
    unittest.main()
