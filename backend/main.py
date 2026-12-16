import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

# ROUTES IMPORTS
from backend.routes.auth import router as auth_router
from backend.routes.users import router as users_router
from backend.routes.projects import router as projects_router
from backend.routes.vessels import router as vessels_router
from backend.routes.vessel_types import router as vessel_types_router
from backend.routes.equipment import router as equipment_router
from backend.routes.fuel import router as fuel_router
from backend.routes import engine
from backend.routes.transfer import router as transfer_router
from backend.routes.issues import router as issues_router
from backend.routes.audit import router as audit_router
from backend.routes.attachments import router as attachments_router
from backend.routes.soundings import router as soundings_router
from backend.routes.production import router as production_router
from backend.routes.dashboard import router as dashboard_router
from backend.routes import export
from backend.routes import reports
from backend.routes.backup import router as backup_router

from backend.database import SessionLocal
from backend.services.auth_service import purge_expired_sessions
from backend.services.bootstrap_service  import BootstrapService
from backend.config import legacy_setting_names_in_use, settings
from backend.routes.shift_attachments import router as shift_attachments_router
from backend.routes.shift_archive import router as shift_archive_router
from backend.routes.site import router as site_router
from backend.routes.iot import router as iot_router
from backend.routes.lubricants import router as lubricants_router
from backend.services.iot_service import IotService

# Show the app's own INFO messages (startup, IoT auto-close) in the server
# log next to uvicorn's; other libraries stay at WARNING.
logging.basicConfig(format="%(levelname)s:     %(name)s: %(message)s")
logging.getLogger("backend").setLevel(logging.INFO)
logger = logging.getLogger(__name__)

# The browser UI is deliberately served from the same origin as the API.  This
# keeps the session token handling simple and avoids a separate CORS setup.
frontend_directory = Path(__file__).resolve().parent.parent / "frontend"


def bootstrap_database():
    legacy = legacy_setting_names_in_use()
    if legacy:
        logger.warning(
            "Unprefixed settings in .env (%s) are deprecated; rename them to "
            "INSITEFUEL_<NAME>, e.g. INSITEFUEL_DATABASE_URL.",
            ", ".join(legacy),
        )

    db = SessionLocal()

    try:
        if BootstrapService.initialize(db):
            logger.info(
                "InsiteFuel V3 initial bootstrap completed. Initial administrator: %s",
                settings.bootstrap_admin_username,
            )
        else:
            logger.info("InsiteFuel V3 database already initialized.")
        removed = purge_expired_sessions(db)
        db.commit()
        if removed:
            logger.info("Removed %s expired session(s).", removed)

    finally:
        db.close()

def _run_iot_auto_close() -> None:
    db = SessionLocal()
    try:
        outcome = IotService.close_due_shifts(db)
        if outcome["closed"]:
            logger.info("IoT auto-close closed shifts: %s", outcome["closed"])
    finally:
        db.close()


async def _iot_auto_close_loop() -> None:
    """Closes IoT shifts 11 hours (configurable) after their data arrived."""
    interval = max(30, settings.iot_auto_close_check_seconds)
    while True:
        try:
            await asyncio.to_thread(_run_iot_auto_close)
        except Exception:  # noqa: BLE001 - the sweeper must keep running
            logger.exception("IoT auto-close sweep failed")
        await asyncio.sleep(interval)


@asynccontextmanager
async def lifespan(app: FastAPI):
    bootstrap_database()
    task = asyncio.create_task(_iot_auto_close_loop())
    try:
        yield
    finally:
        task.cancel()


app = FastAPI(
    title="InsiteFuel V3",
    version="0.1.0",
    description="Fuel management backend rebuilt with Python/FastAPI.",
    lifespan=lifespan,
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    """Headers that stop browsers guessing content types and framing the app.

    nosniff matters most for uploaded files: a file is served with the type
    recorded at upload and is never re-interpreted as a script or page.
    """
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    return response


@app.exception_handler(ValueError)
async def business_rule_error(request: Request, exc: ValueError):
    """Services raise ValueError when a request breaks a business rule.

    The message is written for the user, so it is returned as a 400. The
    request's database session is closed afterwards, which discards any
    uncommitted changes. A pydantic ValidationError is a ValueError too, but
    one raised inside the app is a bug, not bad input, so it stays a 500.
    """
    if isinstance(exc, ValidationError):
        logger.exception("Unexpected validation error", exc_info=exc)
        return JSONResponse(status_code=500, content={"detail": "Internal Server Error"})
    return JSONResponse(status_code=400, content={"detail": str(exc)})


app.include_router(auth_router)

app.include_router(users_router)

app.include_router(projects_router)

app.include_router(site_router)

app.include_router(vessels_router)
app.include_router(vessel_types_router)

app.include_router(equipment_router)

app.include_router(fuel_router)

app.include_router(engine.router)

app.include_router(transfer_router)

app.include_router(issues_router)

app.include_router(audit_router)

app.include_router(attachments_router)

app.include_router(soundings_router)

app.include_router(production_router)

app.include_router(dashboard_router)
app.include_router(export.router)
app.include_router(reports.router)


app.include_router(backup_router)

app.include_router(shift_attachments_router)

app.include_router(shift_archive_router)

app.include_router(iot_router)

app.include_router(lubricants_router)

app.mount("/ui", StaticFiles(directory=frontend_directory, html=True), name="ui")


@app.get("/", include_in_schema=False)
def open_app():
    """The bare address opens the app; existing /ui/ links keep working."""
    return RedirectResponse(url="/ui/", status_code=307)

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "insitefuel-v3"}
