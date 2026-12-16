"""Impact preview ("dry run") for corrections that change shift balances.

A correction on a shift that already has later shifts recalculates every
later shift of the vessel. Before an administrator confirms such a change,
the UI asks for a preview: the correction is executed inside the request's
transaction, every shift whose opening or closing fuel changed is collected,
and the transaction is rolled back. Nothing is ever committed here.
"""

from collections.abc import Callable
from decimal import Decimal

from sqlalchemy import event, inspect, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from backend.models.shift import Shift
from backend.services.fuel_service import FuelService


def _as_decimal(value) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def preview_impact(db: Session, action: Callable[[], object]) -> dict:
    """Run ``action`` without committing and report the shift balances it changes.

    Returns ``{"blocked": bool, "error": str | None, "affected_shifts": [...]}``.
    ``blocked`` is true when the action raised a validation error or would
    leave any shift with a negative closing balance.
    """
    originals: dict[int, tuple[Decimal | None, Decimal | None]] = {}

    def remember(shift: Shift) -> None:
        if shift.id is None or shift.id in originals:
            return
        state = inspect(shift)

        def committed(attr: str):
            history = state.attrs[attr].history
            if history.deleted:
                return history.deleted[0]
            return getattr(shift, attr)

        originals[shift.id] = (
            _as_decimal(committed("opening_fuel")),
            _as_decimal(committed("calculated_closing_fuel")),
        )

    def before_flush(session, _flush_context, _instances):
        for obj in list(session.dirty):
            if isinstance(obj, Shift):
                remember(obj)

    error: str | None = None
    affected: list[dict] = []
    db.info["dry_run"] = True
    event.listen(db, "before_flush", before_flush)
    try:
        try:
            action()
            db.flush()
        except ValueError as exc:
            error = str(exc)
        except SQLAlchemyError:
            error = "The change could not be previewed because the database rejected it."
            db.rollback()
            originals.clear()

        # Catch shifts modified after the last flush.
        for obj in list(db.dirty):
            if isinstance(obj, Shift):
                remember(obj)

        if originals:
            shifts = db.scalars(select(Shift).where(Shift.id.in_(list(originals)))).all()
            for shift in sorted(shifts, key=lambda s: (s.vessel_id, *FuelService.shift_order_key(s))):
                old_opening, old_closing = originals[shift.id]
                new_opening = _as_decimal(shift.opening_fuel)
                new_closing = _as_decimal(shift.calculated_closing_fuel)
                if old_opening == new_opening and old_closing == new_closing:
                    continue
                affected.append({
                    "shift_id": shift.id,
                    "vessel_id": shift.vessel_id,
                    "label": FuelService.shift_label(db, shift),
                    "status": shift.status,
                    "old_opening": old_opening,
                    "new_opening": new_opening,
                    "old_closing": old_closing,
                    "new_closing": new_closing,
                    "negative": new_closing is not None and new_closing < 0,
                })
    finally:
        event.remove(db, "before_flush", before_flush)
        db.info.pop("dry_run", None)
        db.rollback()

    return {
        "blocked": bool(error) or any(row["negative"] for row in affected),
        "error": error,
        "affected_shifts": affected,
    }


def preview_response(db: Session, action: Callable[[], object]):
    """``preview_impact`` wrapped as a JSON response (bypasses response_model)."""
    from fastapi.encoders import jsonable_encoder
    from fastapi.responses import JSONResponse

    return JSONResponse(content=jsonable_encoder(preview_impact(db, action)))
