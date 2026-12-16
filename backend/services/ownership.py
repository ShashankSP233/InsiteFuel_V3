"""
Who may correct a shift entry (engine event, receipt, sounding).

Administrators may correct anything, including shifts with later shifts
(with downstream reconciliation). Other users may correct only entries they
made themselves, while the shift is still OPEN and is the vessel's latest
shift, so a correction can never ripple into balances someone else owns.
"""
from sqlalchemy.orm import Session

from backend.models.shift import Shift, ShiftStatus
from backend.models.user import User, UserRole
from backend.services.fuel_service import FuelService


def is_admin(user: User) -> bool:
    return user.role == UserRole.ADMIN.value


def ensure_can_correct(
    db: Session,
    user: User,
    *,
    created_by_user_id: int | None,
    shift: Shift | None,
    what: str,
) -> None:
    if is_admin(user):
        return
    if shift is None:
        raise ValueError("Shift not found.")
    if created_by_user_id != user.id:
        raise ValueError(f"You can only correct {what} you entered yourself. Ask an administrator.")
    if shift.status != ShiftStatus.OPEN:
        raise ValueError(f"This shift is closed. Ask an administrator to correct the {what}.")
    if FuelService.has_later_shift(db, shift):
        raise ValueError(
            f"Later shifts exist for this vessel. Ask an administrator to correct the {what} "
            "from Shift management, which recalculates the later shifts."
        )
