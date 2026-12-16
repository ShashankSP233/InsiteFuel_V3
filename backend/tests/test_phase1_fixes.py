"""Regression tests for the bugs found in the full-app audit."""
import os
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import select

from backend.config import legacy_setting_names_in_use, load_settings
from backend.models.attachment import Attachment
from backend.models.audit_log import AuditLog
from backend.models.fuel import AdjustmentDirection
from backend.models.shift_attachments import ShiftAttachment
from backend.routes.fuel import open_shift
from backend.schemas.fuel import ShiftOpenRequest
from backend.services.attachment_service import AttachmentService
from backend.services.dashboard_service import DashboardService
from backend.services.fuel_service import FuelService
from backend.services.sounding_service import SoundingService
from backend.tests.support import SqliteTestCase, dec
from backend.utils.time import IST


class SettingsNamesTest(unittest.TestCase):
    def _settings(self, env, env_file_text=None):
        with tempfile.TemporaryDirectory() as folder:
            env_file = None
            if env_file_text is not None:
                env_file = str(Path(folder) / ".env")
                Path(env_file).write_text(env_file_text, encoding="utf-8")
            with patch.dict(os.environ, env, clear=True):
                return load_settings(env_file)

    def test_prefixed_name_is_read(self):
        self.assertEqual(
            self._settings({"INSITEFUEL_DATABASE_URL": "postgresql://p"}).database_url,
            "postgresql://p",
        )

    def test_prefixed_name_in_env_file_is_read(self):
        settings = self._settings({}, "INSITEFUEL_DATABASE_URL=postgresql://from_file\n")
        self.assertEqual(settings.database_url, "postgresql://from_file")

    def test_legacy_name_in_env_file_is_still_read(self):
        settings = self._settings({}, "DATABASE_URL=postgresql://legacy\nDEBUG=true\n")
        self.assertEqual(settings.database_url, "postgresql://legacy")
        self.assertTrue(settings.debug)

    def test_machine_wide_database_url_never_overrides_env_file(self):
        # The production incident: another app's DATABASE_URL in the OS
        # environment, InsiteFuel's own URL in .env.
        settings = self._settings(
            {"DATABASE_URL": "postgres://other_app", "DEBUG": "true", "APP_NAME": "Other"},
            "INSITEFUEL_DATABASE_URL=postgresql://insitefuel\n",
        )
        self.assertEqual(settings.database_url, "postgresql://insitefuel")
        self.assertFalse(settings.debug)
        self.assertEqual(settings.app_name, "InsiteFuel V3")

    def test_machine_wide_legacy_names_are_ignored_entirely(self):
        settings = self._settings({"DATABASE_URL": "postgres://other_app", "DEBUG": "true"})
        self.assertNotIn("other_app", settings.database_url)
        self.assertFalse(settings.debug)

    def test_prefixed_name_wins_over_legacy_name_in_env_file(self):
        settings = self._settings(
            {"INSITEFUEL_DATABASE_URL": "postgresql://p"}, "DATABASE_URL=postgresql://legacy\n",
        )
        self.assertEqual(settings.database_url, "postgresql://p")
        settings = self._settings(
            {}, "DATABASE_URL=postgresql://legacy\nINSITEFUEL_DATABASE_URL=postgresql://p\n",
        )
        self.assertEqual(settings.database_url, "postgresql://p")

    def test_legacy_warning_names_what_is_used(self):
        with tempfile.TemporaryDirectory() as folder:
            env_file = Path(folder) / ".env"
            env_file.write_text("DATABASE_URL=postgresql://legacy\n", encoding="utf-8")
            with patch.dict(os.environ, {"DEBUG": "true"}, clear=True):
                self.assertEqual(legacy_setting_names_in_use(str(env_file)), ["DATABASE_URL"])

    def test_debug_is_off_by_default(self):
        self.assertFalse(self._settings({}).debug)


class SoundingDeadlineTest(unittest.TestCase):
    def test_deadline_uses_configured_ist_time(self):
        with patch("backend.services.sounding_service.settings") as settings:
            settings.sounding_deadline_hour = 9
            settings.sounding_deadline_minute = 30
            deadline = SoundingService.get_deadline(date(2026, 12, 1))
        self.assertEqual(deadline, datetime(2026, 12, 2, 9, 30, tzinfo=IST))


class OpenShiftAuditTest(SqliteTestCase):
    def test_opening_a_shift_records_who_opened_it(self):
        user = self.make_user("operator", role="OPERATOR")
        vessel = self.make_vessel()
        first = FuelService.establish_initial_opening_fuel(self.db, vessel, date(2026, 12, 1), dec(500), 1)
        first.status = "CLOSED"
        first.calculated_closing_fuel = dec(500)
        self.db.commit()

        shift = open_shift(
            ShiftOpenRequest(vessel_id=vessel, shift_date=date(2026, 12, 1), shift_name="EVENING"),
            db=self.db,
            current_user=user,
        )

        entry = self.db.scalar(
            select(AuditLog).where(AuditLog.action == "CREATE_SHIFT", AuditLog.entity_id == shift.id)
        )
        self.assertEqual(entry.user_id, user.id)


class AdjustmentDisplayTotalsTest(SqliteTestCase):
    D1 = date(2026, 12, 1)

    def setUp(self):
        super().setUp()
        self.vessel = self.make_vessel()
        self.shift = FuelService.establish_initial_opening_fuel(self.db, self.vessel, self.D1, dec(1000), 1)
        self.adjustment = FuelService.record_adjustment(
            self.db, self.vessel, self.D1, "MORNING", dec(100), AdjustmentDirection.IN, 1,
        )

    def test_corrected_adjustment_shows_only_its_effective_value(self):
        FuelService.correct_adjustment(self.db, self.adjustment.id, dec(80), AdjustmentDirection.IN, 1, "Typo")
        FuelService.correct_adjustment(self.db, self.adjustment.id, dec(30), AdjustmentDirection.OUT, 1, "Wrong way")

        balance = FuelService.calculate_shift_balance(self.db, self.shift.id)
        self.assertEqual(balance["adjustment_in"], dec(0))
        self.assertEqual(balance["adjustment_out"], dec(30))
        self.assertEqual(balance["closing_fuel"], dec(970))

        dashboard = DashboardService._get_shift_balances(self.db, [self.shift])[self.shift.id]
        self.assertEqual(dashboard["adjustment_in"], dec(0))
        self.assertEqual(dashboard["adjustment_out"], dec(30))
        self.assertEqual(dashboard["closing_fuel"], dec(970))

    def test_uncorrected_adjustments_are_summed(self):
        FuelService.record_adjustment(self.db, self.vessel, self.D1, "MORNING", dec(40), AdjustmentDirection.OUT, 1)
        balance = FuelService.calculate_shift_balance(self.db, self.shift.id)
        self.assertEqual((balance["adjustment_in"], balance["adjustment_out"]), (dec(100), dec(40)))
        self.assertEqual(balance["closing_fuel"], dec(1060))


class AttachmentDeleteTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory()
        self.file = Path(self.tmp.name) / "bill.pdf"
        self.file.write_bytes(b"%PDF-1.4")
        self.attachment = Attachment(
            original_filename="bill.pdf", stored_filename="bill.pdf", storage_path=str(self.file),
            content_type="application/pdf", file_size=8, uploaded_by_user_id=1,
        )
        self.db.add(self.attachment)
        self.db.flush()

    def tearDown(self):
        self.tmp.cleanup()
        super().tearDown()

    def test_linked_attachment_is_refused_and_file_kept(self):
        vessel = self.make_vessel()
        shift = FuelService.establish_initial_opening_fuel(self.db, vessel, date(2026, 12, 1), dec(0), 1)
        self.db.add(ShiftAttachment(
            shift_id=shift.id, attachment_id=self.attachment.id, attachment_type="BILL", created_by_user_id=1,
        ))
        self.db.flush()

        with self.assertRaisesRegex(ValueError, "used by a shift"):
            AttachmentService.delete_attachment(self.db, attachment=self.attachment, deleted_by_user_id=1)
        self.assertTrue(self.file.exists())

    def test_unlinked_attachment_returns_path_without_touching_the_file(self):
        path = AttachmentService.delete_attachment(self.db, attachment=self.attachment, deleted_by_user_id=1)
        self.assertEqual(path, self.file)
        self.assertTrue(self.file.exists(), "the file is removed by the caller after commit")
        self.assertIsNone(self.db.get(Attachment, self.attachment.id))




class BusinessRuleErrorHandlerTest(unittest.TestCase):
    def test_value_error_becomes_a_400_with_its_message(self):
        import asyncio
        import json

        from backend.main import business_rule_error

        response = asyncio.run(business_rule_error(None, ValueError("Shift is closed.")))
        self.assertEqual(response.status_code, 400)
        self.assertEqual(json.loads(response.body), {"detail": "Shift is closed."})

    def test_internal_validation_error_stays_a_500(self):
        import asyncio

        from pydantic import BaseModel, ValidationError

        from backend.main import business_rule_error

        class Model(BaseModel):
            quantity: int

        try:
            Model(quantity="lots")
        except ValidationError as exc:
            response = asyncio.run(business_rule_error(None, exc))
        self.assertEqual(response.status_code, 500)


class AttachmentPathTest(unittest.TestCase):
    def test_stored_relative_path_resolves_inside_the_storage_folder(self):
        from types import SimpleNamespace

        from backend.config import settings
        from backend.services.attachment_service import attachment_file_path

        stored = SimpleNamespace(storage_path="storage\\attachments\\abc.pdf", stored_filename="abc.pdf")
        self.assertEqual(attachment_file_path(stored), settings.storage_dir / "attachments" / "abc.pdf")
        self.assertTrue(attachment_file_path(stored).is_absolute(), "independent of the working directory")


class AuditEntityNameTest(SqliteTestCase):
    def test_new_entries_use_table_names_and_old_names_still_match(self):
        from backend.models.audit_log import AuditLog
        from backend.services.audit_service import AuditService, build_audit_query

        AuditService.log(self.db, user_id=None, action="UPDATE_VESSEL", entity="Vessel", entity_id=7)
        self.db.add(AuditLog(user_id=None, action="UPDATE_VESSEL", entity="Vessel", entity_id=7))  # as stored before
        self.db.flush()

        stored = sorted(row.entity for row in self.db.query(AuditLog).all())
        self.assertEqual(stored, ["Vessel", "vessels"])
        for name in ("vessels", "Vessel"):
            found = self.db.scalars(build_audit_query(entity=name)).all()
            self.assertEqual(len(found), 2, name)


class SiteProjectTest(SqliteTestCase):
    def test_site_with_vessels_cannot_move_to_another_project(self):
        from backend.models.project import Project
        from backend.models.site import Site
        from backend.models.vessel import Vessel
        from backend.services.site_service import update_site

        first, second = Project(name="One", code="P1"), Project(name="Two", code="P2")
        self.db.add_all([first, second])
        self.db.flush()
        site = Site(project_id=first.id, name="Harbour", site_code="H1", is_active=True)
        self.db.add(site)
        self.db.flush()
        vessel = self.db.get(Vessel, self.make_vessel(project_id=first.id))
        vessel.site_id = site.id
        self.db.flush()

        with self.assertRaisesRegex(ValueError, "has 1 vessel"):
            update_site(self.db, site, project_id=second.id)
        self.assertEqual(site.project_id, first.id)

        vessel.site_id = None
        self.db.flush()
        update_site(self.db, site, project_id=second.id)
        self.assertEqual(site.project_id, second.id)


if __name__ == "__main__":
    unittest.main()
