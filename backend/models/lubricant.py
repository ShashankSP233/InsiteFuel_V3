"""Lubricants carried by vessels, and their append-only ledger.

Unlike fuel, lubricants are not tracked per shift: an administrator records
a change only when one happens (lubricant used, received, moved to another
vessel), which may be weekly, monthly or less often.
"""
from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from backend.database import Base
from backend.utils.time import now_ist


class LubricantUnit(StrEnum):
    LITRES = "L"
    KILOGRAMS = "kg"


class LubricantTransactionType(StrEnum):
    OPENING = "OPENING"
    RECEIPT = "RECEIPT"
    CONSUMPTION = "CONSUMPTION"
    TRANSFER_OUT = "TRANSFER_OUT"
    TRANSFER_IN = "TRANSFER_IN"
    ADJUSTMENT_IN = "ADJUSTMENT_IN"
    ADJUSTMENT_OUT = "ADJUSTMENT_OUT"


# +1 adds to the vessel's balance, -1 takes from it.
LUBRICANT_DIRECTION: dict[str, int] = {
    LubricantTransactionType.OPENING: 1,
    LubricantTransactionType.RECEIPT: 1,
    LubricantTransactionType.TRANSFER_IN: 1,
    LubricantTransactionType.ADJUSTMENT_IN: 1,
    LubricantTransactionType.CONSUMPTION: -1,
    LubricantTransactionType.TRANSFER_OUT: -1,
    LubricantTransactionType.ADJUSTMENT_OUT: -1,
}


class Lubricant(Base):
    """Company-wide list of lubricant types (e.g. Engine oil 15W40)."""

    __tablename__ = "lubricants"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    unit: Mapped[str] = mapped_column(String(10), nullable=False, default=LubricantUnit.LITRES)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=now_ist)


class VesselLubricant(Base):
    """A lubricant a vessel carries."""

    __tablename__ = "vessel_lubricants"
    __table_args__ = (
        UniqueConstraint("vessel_id", "lubricant_id", name="uq_vessel_lubricants_vessel_lubricant"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    vessel_id: Mapped[int] = mapped_column(ForeignKey("vessels.id"), nullable=False, index=True)
    lubricant_id: Mapped[int] = mapped_column(ForeignKey("lubricants.id"), nullable=False, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=now_ist)


class LubricantTransaction(Base):
    """
    One change to a vessel's stock of one lubricant. Append-only: a mistake
    is cancelled by a reversal row (same type and quantity, with
    ``reverses_transaction_id`` set) that negates its effect.
    """

    __tablename__ = "lubricant_transactions"
    __table_args__ = (
        CheckConstraint("quantity >= 0", name="ck_lubricant_transactions_quantity_not_negative"),
        Index("ix_lubricant_transactions_vessel_lubricant_date", "vessel_id", "lubricant_id", "entry_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    vessel_id: Mapped[int] = mapped_column(ForeignKey("vessels.id"), nullable=False, index=True)
    lubricant_id: Mapped[int] = mapped_column(ForeignKey("lubricants.id"), nullable=False, index=True)
    entry_date: Mapped[date] = mapped_column(Date, nullable=False)
    transaction_type: Mapped[str] = mapped_column(String(20), nullable=False)
    # Zero is allowed only for an OPENING (a lubricant added with no stock).
    quantity: Mapped[Decimal] = mapped_column(Numeric(12, 3), nullable=False)
    # The other vessel of a transfer.
    counterparty_vessel_id: Mapped[int | None] = mapped_column(ForeignKey("vessels.id"), nullable=True)
    # TRANSFER_IN <-> TRANSFER_OUT of the same transfer point at each other.
    paired_transaction_id: Mapped[int | None] = mapped_column(
        ForeignKey("lubricant_transactions.id"), nullable=True
    )
    reverses_transaction_id: Mapped[int | None] = mapped_column(
        ForeignKey("lubricant_transactions.id"), nullable=True, unique=True
    )
    remarks: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_by_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=now_ist)
