from datetime import datetime
from decimal import Decimal
from enum import Enum

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Numeric, String
from sqlalchemy.orm import Mapped, mapped_column

from backend.database import Base
from backend.utils.time import now_ist


class TransferStatus(str, Enum):
    """
    Transfer workflow: INITIATED -> RECEIVED -> APPROVED or REJECTED.
    An approved transfer can later be VOIDED by an administrator.

    RECEIVED and APPROVED keep the strings an earlier, longer workflow stored,
    so existing rows need no rewrite. LEGACY_MANAGER_REVIEW only exists on
    old rows (received, then submitted for review); it is never written any
    more and is treated exactly like RECEIVED.
    """

    INITIATED = "INITIATED"
    RECEIVED = "RECEIVING_CONFIRMED"
    APPROVED = "BALANCES_UPDATED"
    REJECTED = "REJECTED"
    # Removed by an administrator; any ledger effect has been reversed.
    VOIDED = "VOIDED"
    LEGACY_MANAGER_REVIEW = "MANAGER_REVIEW"

    @classmethod
    def awaiting_approval(cls) -> tuple[str, ...]:
        """Stored values of transfers a manager can approve or reject."""
        return (cls.RECEIVED.value, cls.LEGACY_MANAGER_REVIEW.value)

    @classmethod
    def filter_values(cls, status: str) -> tuple[str, ...]:
        """Stored values that a status filter should match."""
        if status in cls.awaiting_approval():
            return cls.awaiting_approval()
        return (status,)


class FuelTransfer(Base):
    __tablename__ = "transfers"

    __table_args__ = (
        CheckConstraint(
            "from_vessel_id <> to_vessel_id",
            name="ck_transfers_different_vessels",
        ),
        CheckConstraint(
            "initiated_quantity > 0",
            name="ck_transfers_initiated_quantity_positive",
        ),
        CheckConstraint(
            "received_quantity IS NULL OR received_quantity >= 0",
            name="ck_transfers_received_quantity_nonnegative",
        ),
        CheckConstraint(
            "loss_quantity IS NULL OR loss_quantity >= 0",
            name="ck_transfers_loss_quantity_nonnegative",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)

    from_vessel_id: Mapped[int] = mapped_column(
        ForeignKey("vessels.id"),
        nullable=False,
        index=True,
    )

    from_shift_id: Mapped[int] = mapped_column(
        ForeignKey("shifts.id"),
        nullable=False,
        index=True,
    )

    to_vessel_id: Mapped[int] = mapped_column(
        ForeignKey("vessels.id"),
        nullable=False,
        index=True,
    )

    to_shift_id: Mapped[int] = mapped_column(
        ForeignKey("shifts.id"),
        nullable=False,
        index=True,
    )

    initiated_quantity: Mapped[Decimal] = mapped_column(
        Numeric(12, 3),
        nullable=False,
    )

    received_quantity: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 3),
        nullable=True,
    )

    loss_quantity: Mapped[Decimal | None] = mapped_column(
        Numeric(12, 3),
        nullable=True,
    )

    status: Mapped[TransferStatus] = mapped_column(
        String(30),
        nullable=False,
        default=TransferStatus.INITIATED,
        index=True,
    )

    transfer_date: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_ist,
        index=True,
    )

    initiated_by_user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id"),
        nullable=False,
    )

    received_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"),
        nullable=True,
    )

    reviewed_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"),
        nullable=True,
    )

    approved_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"),
        nullable=True,
    )

    initiated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_ist,
    )

    received_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    reviewed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    approved_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    manager_remark: Mapped[str | None] = mapped_column(
        String(1000),
        nullable=True,
    )

    notes: Mapped[str | None] = mapped_column(
        String(1000),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=now_ist,
    )

    # Set when an administrator voids the transfer.
    voided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )

    voided_by_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"),
        nullable=True,
    )

    void_reason: Mapped[str | None] = mapped_column(
        String(1000),
        nullable=True,
    )
