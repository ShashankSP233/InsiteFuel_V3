"""
Display figures derived from fuel ledger rows.

The ledger is append-only for adjustments: correcting one adds a reversal of
the currently effective row plus a new corrected row, both pointing back to
the original. Shift balances are right because those rows cancel, but adding
the IN and OUT rows separately for display overstates adjustments (an IN 100
corrected to IN 80 would show as 180 in / 100 out).

Display totals therefore use the *effective* adjustment of each original:
its latest correction, or the original itself when it was never corrected.
Balances keep using the raw rows.
"""
from collections import defaultdict
from decimal import Decimal

from backend.models.fuel import AdjustmentDirection, FuelTransactionType

ADJUSTMENT_CORRECTION = "ADJUSTMENT_CORRECTION"
ADJUSTMENT_CORRECTION_REVERSAL = "ADJUSTMENT_CORRECTION_REVERSAL"


def _value(item) -> str | None:
    return getattr(item, "value", item)


def effective_adjustments(transactions) -> list:
    """The adjustment rows that are currently in effect, one per original."""
    adjustments = [
        row for row in transactions
        if _value(row.transaction_type) == FuelTransactionType.ADJUSTMENT.value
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
    totals: dict[int, list[Decimal]] = defaultdict(lambda: [Decimal("0"), Decimal("0")])
    for row in effective_adjustments(transactions):
        direction = _value(row.adjustment_direction)
        quantity = Decimal(str(row.quantity))
        if direction == AdjustmentDirection.IN.value:
            totals[row.shift_id][0] += quantity
        elif direction == AdjustmentDirection.OUT.value:
            totals[row.shift_id][1] += quantity
    return {shift_id: (pair[0], pair[1]) for shift_id, pair in totals.items()}
