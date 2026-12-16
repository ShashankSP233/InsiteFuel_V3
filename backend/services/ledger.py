"""
One place that turns fuel ledger rows into shift figures.

Every balance and display total in the app (shift screen, dashboards, reports,
downstream reconciliation) comes from ``summarize`` below, so the rules live
here and nowhere else.

The ledger is append-only. A mistake is fixed by adding rows, never by editing
or deleting one:

- Receipts and engine consumption (since the ledger-links migration): a
  *reversal* row with the same type and quantity as the row it cancels and
  ``reverses_transaction_id`` pointing at it, plus a new corrected row.
- Adjustments: an opposite-direction ADJUSTMENT_CORRECTION_REVERSAL row plus an
  ADJUSTMENT_CORRECTION row, both pointing back through reference_id.
- Transfers: opposite-type TRANSFER_CORRECTION_REVERSAL / TRANSFER_CORRECTION /
  TRANSFER_VOID_REVERSAL rows (see transfer_ledger.py).

Rows written before the migration keep their stored values and their effect:
their ``reverses_transaction_id`` is NULL, which means "not a reversal".

Balances add up every row's effect. Display totals show what is in effect
(a 1000 L receipt corrected to 900 L shows as 900 L received, not 1000 in and
1000 out plus 900 in).
"""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models.fuel import AdjustmentDirection, FuelTransaction, FuelTransactionType

ZERO = Decimal("0")
ADJUSTMENT_CORRECTION = "ADJUSTMENT_CORRECTION"
ADJUSTMENT_CORRECTION_REVERSAL = "ADJUSTMENT_CORRECTION_REVERSAL"

_INCREASES = {FuelTransactionType.RECEIPT.value, FuelTransactionType.TRANSFER_IN.value}
_DECREASES = {
    FuelTransactionType.ENGINE_CONSUMPTION.value,
    FuelTransactionType.TRANSFER_OUT.value,
    FuelTransactionType.ISSUE_OUT.value,
}


def _value(item) -> str | None:
    return getattr(item, "value", item)


def kind(row) -> str:
    return _value(row.transaction_type)


def is_reversal(row) -> bool:
    return getattr(row, "reverses_transaction_id", None) is not None


def signed_quantity(row) -> Decimal:
    """The row's quantity, negative when it is a reversal."""
    quantity = Decimal(str(row.quantity))
    return -quantity if is_reversal(row) else quantity


def balance_effect(row) -> Decimal:
    """How much the row changes its shift's fuel balance."""
    if row.affects_balance is False:
        return ZERO
    row_kind = kind(row)
    if row_kind in _INCREASES:
        sign = 1
    elif row_kind in _DECREASES:
        sign = -1
    elif row_kind == FuelTransactionType.ADJUSTMENT.value:
        direction = _value(row.adjustment_direction)
        if direction == AdjustmentDirection.IN.value:
            sign = 1
        elif direction == AdjustmentDirection.OUT.value:
            sign = -1
        else:
            raise ValueError("ADJUSTMENT transaction has no valid direction.")
    else:
        raise ValueError(f"Unknown fuel transaction type: {row_kind}")
    return sign * signed_quantity(row)


def current_rows(transactions) -> list:
    """Rows still in effect: neither a reversal nor reversed by one."""
    reversed_ids = {
        row.reverses_transaction_id for row in transactions if is_reversal(row)
    }
    return [
        row for row in transactions
        if not is_reversal(row) and row.id not in reversed_ids
    ]


def reversal_of(row, *, created_by_user_id: int, remarks: str) -> FuelTransaction:
    """A new row that cancels ``row``. The caller adds and flushes it."""
    return FuelTransaction(
        shift_id=row.shift_id,
        vessel_id=row.vessel_id,
        transaction_type=kind(row),
        quantity=row.quantity,
        adjustment_direction=_value(row.adjustment_direction),
        affects_balance=row.affects_balance,
        reference_type=row.reference_type,
        reference_id=row.reference_id,
        transfer_id=row.transfer_id,
        source_vessel_id=row.source_vessel_id,
        fuel_source=row.fuel_source,
        reverses_transaction_id=row.id,
        remarks=remarks[:500],
        created_by_user_id=created_by_user_id,
    )


def effective_adjustments(transactions) -> list:
    """The adjustment rows that are currently in effect, one per original."""
    adjustments = [
        row for row in current_rows(transactions)
        if kind(row) == FuelTransactionType.ADJUSTMENT.value
    ]
    latest_correction: dict[int, object] = {}
    for row in adjustments:
        if row.reference_type == ADJUSTMENT_CORRECTION and row.reference_id is not None:
            current = latest_correction.get(row.reference_id)
            if current is None or row.id > current.id:
                latest_correction[row.reference_id] = row

    effective = []
    for row in adjustments:
        if row.reference_type in (ADJUSTMENT_CORRECTION, ADJUSTMENT_CORRECTION_REVERSAL):
            continue
        effective.append(latest_correction.get(row.id, row))

    # A correction whose original is not among these rows (should not happen,
    # corrections stay on the original's shift) is shown as it is.
    originals = {row.id for row in adjustments}
    effective.extend(
        row for original_id, row in latest_correction.items() if original_id not in originals
    )
    return effective


def effective_adjustment_totals(transactions) -> dict[int, tuple[Decimal, Decimal]]:
    """(adjustment_in, adjustment_out) display totals per shift id."""
    totals: dict[int, list[Decimal]] = defaultdict(lambda: [ZERO, ZERO])
    for row in effective_adjustments(transactions):
        direction = _value(row.adjustment_direction)
        quantity = Decimal(str(row.quantity))
        if direction == AdjustmentDirection.IN.value:
            totals[row.shift_id][0] += quantity
        elif direction == AdjustmentDirection.OUT.value:
            totals[row.shift_id][1] += quantity
    return {shift_id: (pair[0], pair[1]) for shift_id, pair in totals.items()}


@dataclass
class ShiftTotals:
    """Display totals and the net balance change for one shift."""

    received_fuel: Decimal = field(default=ZERO)
    transfer_in: Decimal = field(default=ZERO)
    engine_consumption: Decimal = field(default=ZERO)
    transfer_out: Decimal = field(default=ZERO)
    issue_out: Decimal = field(default=ZERO)
    adjustment_in: Decimal = field(default=ZERO)
    adjustment_out: Decimal = field(default=ZERO)
    net_change: Decimal = field(default=ZERO)

    def as_balance(self, opening_fuel) -> dict[str, Decimal]:
        opening = Decimal(str(opening_fuel))
        return {
            "opening_fuel": opening,
            "received_fuel": self.received_fuel,
            "transfer_in": self.transfer_in,
            "engine_consumption": self.engine_consumption,
            "transfer_out": self.transfer_out,
            "issue_out": self.issue_out,
            "adjustment_in": self.adjustment_in,
            "adjustment_out": self.adjustment_out,
            "closing_fuel": opening + self.net_change,
        }


_DISPLAY_FIELD = {
    FuelTransactionType.RECEIPT.value: "received_fuel",
    FuelTransactionType.ENGINE_CONSUMPTION.value: "engine_consumption",
    FuelTransactionType.ISSUE_OUT.value: "issue_out",
}


def summarize(db: Session, transactions) -> dict[int, ShiftTotals]:
    """ShiftTotals per shift id for the given ledger rows.

    Pass every row of each shift you want totals for; a shift with no rows
    is simply absent from the result.
    """
    totals: dict[int, ShiftTotals] = defaultdict(ShiftTotals)
    has_transfers = False
    for row in transactions:
        shift_totals = totals[row.shift_id]
        shift_totals.net_change += balance_effect(row)
        display_field = _DISPLAY_FIELD.get(kind(row))
        if display_field is not None:
            setattr(shift_totals, display_field, getattr(shift_totals, display_field) + signed_quantity(row))
        elif kind(row) in (FuelTransactionType.TRANSFER_IN.value, FuelTransactionType.TRANSFER_OUT.value):
            has_transfers = True

    if has_transfers:
        from backend.services.transfer_ledger import net_transfer_totals

        for shift_id, (transfer_in, transfer_out) in net_transfer_totals(db, transactions).items():
            totals[shift_id].transfer_in = transfer_in
            totals[shift_id].transfer_out = transfer_out

    for shift_id, (adjustment_in, adjustment_out) in effective_adjustment_totals(transactions).items():
        totals[shift_id].adjustment_in = adjustment_in
        totals[shift_id].adjustment_out = adjustment_out
    return dict(totals)


def load_transactions(db: Session, shift_ids) -> list[FuelTransaction]:
    """Every ledger row of the given shifts, in id order."""
    shift_ids = list(shift_ids)
    rows: list[FuelTransaction] = []
    for start in range(0, len(shift_ids), 500):
        rows.extend(db.scalars(
            select(FuelTransaction)
            .where(FuelTransaction.shift_id.in_(shift_ids[start:start + 500]))
            .order_by(FuelTransaction.id)
        ).all())
    return rows


def shift_balances(db: Session, shifts) -> dict[int, dict[str, Decimal]]:
    """Balance dicts (as calculate_shift_balance returns) for many shifts at once."""
    shifts = list(shifts)
    totals = summarize(db, load_transactions(db, [shift.id for shift in shifts]))
    return {
        shift.id: totals.get(shift.id, ShiftTotals()).as_balance(shift.opening_fuel)
        for shift in shifts
    }
