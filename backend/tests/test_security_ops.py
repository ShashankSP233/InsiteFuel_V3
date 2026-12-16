"""Phase 6: sign-in throttling and audit, own password change, session
cleanup, upload type checks, security headers and backups."""
import asyncio
import io
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import select

from backend import main
from backend.models.audit_log import AuditLog
from backend.models.session import Session as UserSession
from backend.routes import auth as auth_routes
from backend.routes.auth import LoginRequest, PasswordChangeRequest
from backend.services import attachment_service, backup_service
from backend.services.audit_service import build_audit_query
from backend.services.auth_service import create_session, hash_password, purge_expired_sessions
from backend.services.login_guard import LoginGuard
from backend.tests.support import SqliteTestCase


def request_from(address="10.0.0.5"):
    return SimpleNamespace(client=SimpleNamespace(host=address))


class FakeClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class LoginGuardTest(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()
        self.guard = LoginGuard(max_failures=3, address_factor=2, window_seconds=600, clock=self.clock)

    def test_locks_a_username_after_the_limit_and_frees_it_after_the_window(self):
        for _ in range(2):
            self.guard.record_failure("Alice", "1.1.1.1")
        self.assertEqual(self.guard.retry_after("alice", "1.1.1.1"), 0)
        self.guard.record_failure("alice ", "1.1.1.1")
        self.assertGreater(self.guard.retry_after("ALICE", "2.2.2.2"), 0)
        self.clock.now += 601
        self.assertEqual(self.guard.retry_after("alice", "2.2.2.2"), 0)

    def test_an_address_gets_more_attempts_across_usernames(self):
        for name in ("a", "b", "c", "d", "e"):
            self.guard.record_failure(name, "9.9.9.9")
        self.assertEqual(self.guard.retry_after("f", "9.9.9.9"), 0)
        self.guard.record_failure("f", "9.9.9.9")
        self.assertGreater(self.guard.retry_after("g", "9.9.9.9"), 0)
        self.assertEqual(self.guard.retry_after("g", "8.8.8.8"), 0)

    def test_success_clears_the_username_count(self):
        for _ in range(2):
            self.guard.record_failure("bob", None)
        self.guard.record_success("bob")
        self.guard.record_failure("bob", None)
        self.guard.record_failure("bob", None)
        self.assertEqual(self.guard.retry_after("bob", None), 0)


class LoginRouteTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.make_user("alice", role="OPERATOR")
        self.user.password_hash = hash_password("Right#Pass1")
        self.user.is_active = True
        self.db.flush()
        self.guard = LoginGuard(max_failures=3, address_factor=5, window_seconds=900)
        patcher = patch.object(auth_routes, "login_guard", self.guard)
        patcher.start()
        self.addCleanup(patcher.stop)

    def login(self, password, username="alice"):
        return auth_routes.login(LoginRequest(username=username, password=password), request_from(), self.db)

    def actions(self):
        return [row.action for row in self.db.scalars(select(AuditLog).order_by(AuditLog.id))]

    def test_failures_are_audited_then_locked(self):
        for _ in range(2):
            with self.assertRaises(HTTPException) as caught:
                self.login("wrong")
            self.assertEqual(caught.exception.status_code, 401)
        with self.assertRaises(HTTPException) as caught:
            self.login("wrong")
        self.assertEqual(caught.exception.status_code, 429)
        self.assertIn("Retry-After", caught.exception.headers)
        # Even the right password is refused while locked.
        with self.assertRaises(HTTPException) as caught:
            self.login("Right#Pass1")
        self.assertEqual(caught.exception.status_code, 429)
        self.assertEqual(self.actions(), ["SIGN_IN_FAILED", "SIGN_IN_FAILED", "SIGN_IN_LOCKED"])
        failed = self.db.scalars(select(AuditLog)).first()
        self.assertEqual(failed.entity_id, self.user.id)
        self.assertEqual(failed.new_values, {"username": "alice", "address": "10.0.0.5"})

    def test_unknown_username_fails_the_same_way(self):
        with self.assertRaises(HTTPException) as caught:
            self.login("whatever", username="nobody")
        self.assertEqual(caught.exception.detail, "Invalid username or password.")
        row = self.db.scalars(select(AuditLog)).one()
        self.assertIsNone(row.entity_id)

    def test_inactive_user_cannot_sign_in(self):
        self.user.is_active = False
        with self.assertRaises(HTTPException):
            self.login("Right#Pass1")

    def test_success_is_audited_and_purges_expired_sessions(self):
        expired = UserSession(session_token="old", user_id=self.user.id,
                              expires_at=datetime.now(timezone.utc) - timedelta(hours=1))
        self.db.add(expired)
        self.db.flush()
        response = self.login("Right#Pass1")
        self.assertTrue(response.session_token)
        self.assertEqual(self.actions(), ["SIGN_IN"])
        tokens = list(self.db.scalars(select(UserSession.session_token)))
        self.assertNotIn("old", tokens)
        self.assertEqual(len(tokens), 1)


class OwnPasswordTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.user = self.make_user("bob", role="OPERATOR")
        self.user.password_hash = hash_password("Old#Pass12")
        self.db.flush()
        _, self.current = create_session(self.db, self.user)
        _, self.other = create_session(self.db, self.user)

    def change(self, current, new):
        return auth_routes.change_password(
            PasswordChangeRequest(current_password=current, new_password=new),
            (self.user, self.current), self.db,
        )

    def test_wrong_current_password_is_refused(self):
        with self.assertRaisesRegex(ValueError, "Current password is incorrect"):
            self.change("nope", "New#Pass123")

    def test_same_password_is_refused(self):
        with self.assertRaisesRegex(ValueError, "different"):
            self.change("Old#Pass12", "Old#Pass12")

    def test_change_keeps_this_session_and_signs_out_others(self):
        result = self.change("Old#Pass12", "New#Pass123")
        self.assertIn("1 other session", result["message"])
        remaining = list(self.db.scalars(select(UserSession.id)))
        self.assertEqual(remaining, [self.current.id])
        from backend.services.auth_service import verify_password
        self.assertTrue(verify_password("New#Pass123", self.user.password_hash))
        row = self.db.scalars(select(AuditLog)).one()
        self.assertEqual((row.action, row.user_id), ("CHANGE_OWN_PASSWORD", self.user.id))


class SessionPurgeTest(SqliteTestCase):
    def test_only_expired_sessions_are_removed(self):
        user = self.make_user()
        now = datetime.now(timezone.utc)
        self.db.add_all([
            UserSession(session_token="gone", user_id=user.id, expires_at=now - timedelta(seconds=1)),
            UserSession(session_token="kept", user_id=user.id, expires_at=now + timedelta(hours=1)),
        ])
        self.db.flush()
        self.assertEqual(purge_expired_sessions(self.db), 1)
        self.assertEqual(list(self.db.scalars(select(UserSession.session_token))), ["kept"])


class AuditDefaultViewTest(SqliteTestCase):
    def test_sign_ins_are_left_out_of_all_activity(self):
        from backend.services.audit_service import AuditService
        for action in ("SIGN_IN", "SIGN_IN_FAILED", "CREATE_USER"):
            AuditService.log(self.db, user_id=None, action=action, entity="users")
        self.db.flush()

        def actions(**filters):
            return sorted(r.action for r in self.db.scalars(build_audit_query(**filters)))

        self.assertEqual(actions(), ["CREATE_USER"])
        self.assertEqual(actions(category="access"), ["SIGN_IN", "SIGN_IN_FAILED"])


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 20


def upload(data, filename="photo.png", content_type="image/png"):
    return SimpleNamespace(filename=filename, content_type=content_type, file=io.BytesIO(data))


class UploadTypeTest(SqliteTestCase):
    def setUp(self):
        super().setUp()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patcher = patch.object(attachment_service, "ATTACHMENT_STORAGE_DIR", Path(self.tmp.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = self.make_user()

    def create(self, file):
        return attachment_service.AttachmentService.create_attachment(
            self.db, file=file, uploaded_by_user_id=self.user.id)

    def test_signatures(self):
        detect = attachment_service.detect_content_type
        self.assertEqual(detect(b"\xff\xd8\xff\xe0rest"), "image/jpeg")
        self.assertEqual(detect(PNG), "image/png")
        self.assertEqual(detect(b"RIFF\x00\x00\x00\x00WEBPVP8 "), "image/webp")
        self.assertEqual(detect(b"%PDF-1.7\n"), "application/pdf")
        self.assertIsNone(detect(b"<html><script>alert(1)</script>"))

    def test_disguised_file_is_refused(self):
        with self.assertRaisesRegex(ValueError, "Unsupported file type"):
            self.create(upload(b"<html><script>x</script></html>", "bill.pdf", "application/pdf"))

    def test_type_and_extension_come_from_the_content(self):
        attachment = self.create(upload(PNG, "scan.pdf", "application/octet-stream"))
        self.assertEqual(attachment.content_type, "image/png")
        self.assertTrue(attachment.stored_filename.endswith(".png"))
        self.assertEqual(attachment.original_filename, "scan.pdf")

    def test_oversized_file_is_refused(self):
        with patch.object(attachment_service, "MAX_FILE_SIZE", 10):
            with self.assertRaisesRegex(ValueError, "cannot exceed"):
                self.create(upload(PNG))


class SecurityHeadersTest(unittest.TestCase):
    def test_headers_are_added(self):
        async def call_next(request):
            return SimpleNamespace(headers={})
        response = asyncio.run(main.security_headers(None, call_next))
        self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response.headers["X-Frame-Options"], "DENY")


class BackupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        for name, value in (("BACKUP_DIR", self.dir / "backups"), ("ATTACHMENTS_DIR", self.dir / "att")):
            patcher = patch.object(backup_service, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_prune_keeps_the_newest(self):
        backups = self.dir / "backups"
        backups.mkdir()
        names = [f"insitefuel_backup_2026120{d}_000000.zip" for d in range(1, 6)]
        for name in names:
            (backups / name).write_bytes(b"x")
        (backups / "my_copy.zip").write_bytes(b"x")
        removed = backup_service.BackupService.prune(2)
        self.assertEqual(sorted(removed), names[:3])
        self.assertEqual(sorted(p.name for p in backups.iterdir()), sorted(names[3:] + ["my_copy.zip"]))
        self.assertEqual(backup_service.BackupService.prune(0), [])

    def test_failed_dump_hides_detail_and_leaves_no_file(self):
        error = subprocess.CalledProcessError(1, ["pg_dump"], stderr="FATAL: password for user secret_admin@10.1.1.1")
        with patch.object(backup_service.subprocess, "run", side_effect=error):
            with self.assertLogs(backup_service.logger, "ERROR"):
                with self.assertRaises(backup_service.BackupError) as caught:
                    backup_service.BackupService.create_backup()
        self.assertNotIn("secret_admin", str(caught.exception))
        self.assertEqual(list((self.dir / "backups").iterdir()), [])

    def test_missing_pg_dump_says_how_to_fix_it(self):
        with patch.object(backup_service.subprocess, "run", side_effect=FileNotFoundError()):
            with self.assertRaisesRegex(backup_service.BackupError, "INSITEFUEL_PG_DUMP_PATH"):
                backup_service.BackupService.create_backup()


if __name__ == "__main__":
    unittest.main()
