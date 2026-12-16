from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import json
import logging
import os
import subprocess
import tempfile
from urllib.parse import urlparse

from backend.config import settings


BACKUP_DIR = settings.storage_dir / "backups"
ATTACHMENTS_DIR = settings.storage_dir / "attachments"

logger = logging.getLogger(__name__)


class BackupError(Exception):
    """A backup could not be made. The message is safe to show a user;
    the underlying detail goes to the server log."""


class BackupService:

    @staticmethod
    def create_backup() -> Path:
        """Dump the database and copy the attachments into a new zip.

        The zip is written under a temporary name and renamed when complete,
        so a failed backup never leaves a broken file in the list. Older
        backups beyond ``backup_keep`` are then deleted.
        """
        BACKUP_DIR.mkdir(
            parents=True,
            exist_ok=True,
        )

        timestamp = datetime.now(
            timezone.utc
        ).strftime("%Y%m%d_%H%M%S")

        backup_name = (
            f"insitefuel_backup_{timestamp}.zip"
        )

        backup_path = BACKUP_DIR / backup_name
        partial_path = backup_path.with_suffix(".zip.partial")

        try:
            BackupService._write_archive(partial_path)
            partial_path.replace(backup_path)
        except BaseException:
            partial_path.unlink(missing_ok=True)
            raise

        BackupService.prune(settings.backup_keep)
        return backup_path

    @staticmethod
    def _write_archive(backup_path: Path) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_path = Path(temp_dir)

            database_file = (
                temp_path / "database.sql"
            )

            BackupService._dump_database(
                database_file
            )

            metadata = {
                "application": "InsiteFuel V3",
                "created_at": datetime.now(
                    timezone.utc
                ).isoformat(),
                "database_backup": "database.sql",
                "attachments_included": (
                    ATTACHMENTS_DIR.exists()
                ),
            }

            metadata_file = (
                temp_path / "metadata.json"
            )

            metadata_file.write_text(
                json.dumps(
                    metadata,
                    indent=2,
                ),
                encoding="utf-8",
            )

            with ZipFile(
                backup_path,
                "w",
                compression=ZIP_DEFLATED,
            ) as archive:

                archive.write(
                    database_file,
                    arcname="database.sql",
                )

                archive.write(
                    metadata_file,
                    arcname="metadata.json",
                )

                if ATTACHMENTS_DIR.exists():
                    for file_path in ATTACHMENTS_DIR.rglob("*"):
                        if file_path.is_file():
                            archive.write(
                                file_path,
                                arcname=(
                                    Path("attachments")
                                    / file_path.relative_to(
                                        ATTACHMENTS_DIR
                                    )
                                ),
                            )

    @staticmethod
    def _dump_database(
        output_file: Path,
    ) -> None:

        parsed = urlparse(
            settings.database_url
        )

        if not parsed.scheme.startswith("postgresql"):
            raise BackupError(
                "Backup requires a PostgreSQL database."
            )

        host = parsed.hostname or "localhost"
        port = str(parsed.port or 5432)
        username = parsed.username
        database = parsed.path.lstrip("/")

        if not username or not database:
            raise BackupError(
                "The database URL is missing the PostgreSQL "
                "user name or database name."
            )

        command = [
            settings.pg_dump_path,
            "--host",
            host,
            "--port",
            port,
            "--username",
            username,
            "--format",
            "plain",
            "--file",
            str(output_file),
            database,
        ]

        password = parsed.password

        try:
            subprocess.run(
                command,
                check=True,
                capture_output=True,
                text=True,
                env={
                    **os.environ,   
                    **(
                        {"PGPASSWORD": password}
                        if password
                        else {}
                    ),
                },
            )

        except FileNotFoundError as exc:
            raise BackupError(
                "pg_dump was not found. Set INSITEFUEL_PG_DUMP_PATH to its "
                "full path (it is in PostgreSQL's bin folder)."
            ) from exc

        except subprocess.CalledProcessError as exc:
            # pg_dump's own message can name hosts, users and paths: log it,
            # do not send it to the browser.
            logger.error("pg_dump failed (exit %s): %s", exc.returncode, (exc.stderr or "").strip())
            raise BackupError(
                "The database dump failed. The server log has the details."
            ) from exc

    @staticmethod
    def prune(keep: int) -> list[str]:
        """Delete all but the ``keep`` newest backups (0 keeps all)."""
        if keep <= 0 or not BACKUP_DIR.exists():
            return []
        backups = sorted(
            BACKUP_DIR.glob("insitefuel_backup_*.zip"),
            key=lambda item: item.name,
            reverse=True,
        )
        removed = []
        for old in backups[keep:]:
            try:
                old.unlink()
                removed.append(old.name)
            except OSError:
                logger.warning("Could not delete old backup %s", old.name, exc_info=True)
        if removed:
            logger.info("Deleted %s old backup(s): %s", len(removed), ", ".join(removed))
        return removed

    @staticmethod
    def list_backups() -> list[dict]:
        BACKUP_DIR.mkdir(
            parents=True,
            exist_ok=True,
        )

        backups = []

        for path in sorted(
            BACKUP_DIR.glob("*.zip"),
            key=lambda item: item.stat().st_mtime,
            reverse=True,
        ):
            stat = path.stat()

            backups.append(
                {
                    "filename": path.name,
                    "size_bytes": stat.st_size,
                    "created_at": datetime.fromtimestamp(
                        stat.st_mtime,
                        tz=timezone.utc,
                    ),
                }
            )

        return backups

    @staticmethod
    def get_backup(
        filename: str,
    ) -> Path | None:

        path = (
            BACKUP_DIR / filename
        ).resolve()

        backup_root = (
            BACKUP_DIR.resolve()
        )

        if (
            backup_root not in path.parents
            or path.suffix.lower() != ".zip"
        ):
            return None

        if not path.exists() or not path.is_file():
            return None

        return path
