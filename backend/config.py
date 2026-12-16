import logging
from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parent.parent

# Settings are read from INSITEFUEL_-prefixed environment variables or .env
# keys. A few early .env files used unprefixed names; those are still
# accepted for these keys, with a warning, so an existing server keeps working.
_LEGACY_KEYS = {
    "app_name": "APP_NAME",
    "debug": "DEBUG",
    "database_url": "DATABASE_URL",
}


def _prefixed_or_legacy(field: str) -> AliasChoices:
    return AliasChoices(f"INSITEFUEL_{field.upper()}", _LEGACY_KEYS[field])


class Settings(BaseSettings):
    app_name: str = Field("InsiteFuel V3", validation_alias=_prefixed_or_legacy("app_name"))
    debug: bool = Field(False, validation_alias=_prefixed_or_legacy("debug"))

    database_url: str = Field(
        "postgresql+psycopg://postgres:root@localhost:5432/insitefuel_v3",
        validation_alias=_prefixed_or_legacy("database_url"),
    )

    # --- IoT shift-data ingestion -------------------------------------
    # Shared secret the vendor sends in the X-API-Key header.  When empty,
    # the ingestion endpoint is disabled (503).
    iot_api_key: str = ""
    # Username of the system account that owns IoT-created records.
    iot_service_username: str = "iot-integration"
    # IoT shifts are closed automatically this long after their data arrived.
    iot_shift_auto_close_hours: int = 11
    # Post the vendor's per-engine "refill" / "drain" into the fuel ledger.
    iot_post_refills_to_ledger: bool = True
    # How often the background sweeper looks for IoT shifts due to close.
    iot_auto_close_check_seconds: int = 300

    # Soundings for a shift date are due at this IST time on the next day.
    sounding_deadline_hour: int = Field(6, ge=0, le=23)
    sounding_deadline_minute: int = Field(0, ge=0, le=59)

    # Uploaded attachments live in <storage_dir>/attachments and backups in
    # <storage_dir>/backups. Defaults to the project's storage folder, where
    # they have always been, wherever the server is started from.
    storage_dir: Path = PROJECT_ROOT / "storage"

    # The pg_dump program used for backups: a full path if it is not on PATH,
    # e.g. C:/Program Files/PostgreSQL/18/bin/pg_dump.exe
    pg_dump_path: str = "pg_dump"
    # Keep this many of the newest backups; older ones are deleted after each
    # new backup. 0 keeps every backup.
    backup_keep: int = Field(30, ge=0)

    # Sign-in throttling. After this many failed sign-ins for one username
    # within the window, that username is refused until the window passes.
    # One client address may fail this many times over (several users often
    # share a site's address). Counted in memory: a restart clears it, and
    # it assumes one server process, which is how the app is run.
    login_max_failures: int = Field(5, ge=1)
    login_address_failure_factor: int = Field(5, ge=1)
    login_window_minutes: int = Field(15, ge=1)

    bootstrap_admin_username: str = "admin"
    bootstrap_admin_password: str = "ChangeMe@2026!"
    bootstrap_admin_name: str = "System Administrator"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        env_prefix="INSITEFUEL_",
        populate_by_name=True,
    )


def legacy_setting_names_in_use(env_file: str = ".env") -> list[str]:
    """Unprefixed setting names found in the OS environment or .env."""
    import os

    from dotenv import dotenv_values

    file_values = dotenv_values(env_file) if os.path.exists(env_file) else {}
    in_use = []
    for field, legacy in _LEGACY_KEYS.items():
        prefixed = f"INSITEFUEL_{field.upper()}"
        if prefixed in os.environ or prefixed in file_values:
            continue
        if legacy in file_values:
            in_use.append(legacy)
    return in_use


settings = Settings()
