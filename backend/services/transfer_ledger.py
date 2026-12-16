"""
Net transfer movements for reporting.

The fuel ledger is append-only, so a corrected or voided transfer leaves
several TRANSFER_IN / TRANSFER_OUT rows on a shift: the original entry, a
reversal and (for corrections) the corrected entry. Shift balances are right
because those rows cancel, but adding the IN and OUT rows separately for a
report overstates transfers: a voided 200 L transfer would show as 200 L out
*and* 200 L in.

This module traces every transfer ledger row back to its transfer and nets
the rows per (shift, transfer). Display figures should use these net lines;
balance calculations keep using the raw rows.

Ledger conventions (see TransferService):
- Rows written since the ledger-links migration carry ``transfer_id``
  directly; that is used first. Older rows have NULL there and are traced
  through the conventions below, which new rows still follow too.
- TRANSFER, BALANCE_NEUTRAL_TRANSFER, TRANSFER_VOID_REVERSAL:
  reference_id is the transfer id.
- TRANSFER_CORRECTION: remarks start with "Corrected transfer #<id>:";
  reference_id is the ledger row it replaces (or the transfer id when there
  was no previous destination row).
- TRANSFER_CORRECTION_REVERSAL: reference_id is the ledger row it reverses.
"""
import re
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models.fuel import FuelTransaction, FuelTransactionType
from backend.services.ledger import signed_quantity

TRANSFER_TYPES = {FuelTransactionType.TRANSFER_IN.value, FuelTransactionType.TRANSFER_OUT.value}
DIRECT_REFERENCE_TYPES = {"TRANSFER", "BALANCE_NEUTRAL_TRANSFER", "TRANSFER_VOID_REVERSAL"}
CHAINED_REFERENCE_TYPES = {"TRANSFER_CORRECTION", "TRANSFER_CORRECTION_REVERSAL"}
_CORRECTED_REMARK = re.compile(r"^Corrected transfer #(\d+):")
_MAX_CHAIN = 50


@dataclass
class TransferLine:
    shift_id: int
    transfer_id: int | None
    direction: str  # "IN" or "OUT"
    quantity: Decimal  # always positive
    affects_balance: bool
    source_vessel_id: int | None = None


def _kind(transaction) -> str:
    value = transaction.transaction_type
    return getattr(value, "value", value)


def _own_transfer_id(row) -> int | None:
    """Transfer id readable from the row itself, without following links."""
    if getattr(row, "transfer_id", None) is not None:
        return row.transfer_id
    if row.reference_type in DIRECT_REFERENCE_TYPES:
        return row.reference_id
    if row.reference_type == "TRANSFER_CORRECTION" and row.remarks:
        match = _CORRECTED_REMARK.match(row.remarks)
        if match:
            return int(match.group(1))
    return None


def resolve_transfer_ids(db: Session, transactions) -> dict[int, int | None]:
    """Map each transfer ledger row id to its transfer id (None if unknown)."""
    cache = {row.id: row for row in transactions}
    result: dict[int, int | None] = {}
    pending: dict[int, int] = {}

    for row in transactions:
        if _kind(row) not in TRANSFER_TYPES:
            continue
        transfer_id = _own_transfer_id(row)
        if transfer_id is not None:
            result[row.id] = transfer_id
        elif row.reference_type in CHAINED_REFERENCE_TYPES and row.reference_id is not None:
            pending[row.id] = row.reference_id
        else:
            result[row.id] = None

    for _ in range(_MAX_CHAIN):
        if not pending:
            break
        missing = {ref for ref in pending.values() if ref not in cache}
        if missing:
            cache.update(
                {row.id: row for row in db.scalars(
                    select(FuelTransaction).where(FuelTransaction.id.in_(missing))
                )}
            )
        next_pending: dict[int, int] = {}
        for row_id, ref in pending.items():
            target = cache.get(ref)
            transfer_id = _own_transfer_id(target) if target is not None else None
            if transfer_id is not None:
                result[row_id] = transfer_id
            elif (
                target is not None
                and target.reference_type in CHAINED_REFERENCE_TYPES
                and target.reference_id is not None
            ):
                next_pending[row_id] = target.reference_id
            else:
                result[row_id] = None
        pending = next_pending

    for row_id in pending:
        result[row_id] = None
    return result


def net_transfer_lines(db: Session, transactions) -> dict[int, list[TransferLine]]:
    """Net transfer movements per shift, one line per transfer.

    Transfers whose rows cancel out (voided) produce no line. Rows that can't
    be traced to a transfer are kept as they are.
    """
    rows = [row for row in transactions if _kind(row) in TRANSFER_TYPES]
    if not rows:
        return {}
    transfer_ids = resolve_transfer_ids(db, rows)

    totals: dict[tuple, Decimal] = defaultdict(lambda: Decimal("0"))
    order: list[tuple] = []
    lines: dict[int, list[TransferLine]] = defaultdict(list)

    for row in sorted(rows, key=lambda r: r.id):
        quantity = signed_quantity(row)
        affects = row.affects_balance is not False
        transfer_id = transfer_ids.get(row.id)
        if transfer_id is None:
            incoming = _kind(row) == FuelTransactionType.TRANSFER_IN.value
            if quantity < 0:  # a reversal moves fuel the other way
                incoming, quantity = not incoming, -quantity
            lines[row.shift_id].append(TransferLine(
                shift_id=row.shift_id,
                transfer_id=None,
                direction="IN" if incoming else "OUT",
                quantity=quantity,
                affects_balance=affects,
                source_vessel_id=row.source_vessel_id,
            ))
            continue
        key = (row.shift_id, transfer_id, affects)
        if key not in totals:
            order.append(key)
        sign = 1 if _kind(row) == FuelTransactionType.TRANSFER_IN.value else -1
        totals[key] += sign * quantity

    for key in order:
        shift_id, transfer_id, affects = key
        net = totals[key]
        if net == 0:
            continue
        lines[shift_id].append(TransferLine(
            shift_id=shift_id,
            transfer_id=transfer_id,
            direction="IN" if net > 0 else "OUT",
            quantity=abs(net),
            affects_balance=affects,
        ))
    return dict(lines)


def net_transfer_totals(db: Session, transactions) -> dict[int, tuple[Decimal, Decimal]]:
    """(transfer_in, transfer_out) net display totals per shift id."""
    totals: dict[int, tuple[Decimal, Decimal]] = {}
    for shift_id, shift_lines in net_transfer_lines(db, transactions).items():
        transfer_in = sum((line.quantity for line in shift_lines if line.direction == "IN"), Decimal("0"))
        transfer_out = sum((line.quantity for line in shift_lines if line.direction == "OUT"), Decimal("0"))
        totals[shift_id] = (transfer_in, transfer_out)
    return totals
