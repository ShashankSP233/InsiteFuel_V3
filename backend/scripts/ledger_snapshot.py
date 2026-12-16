"""
Snapshot every shift's ledger figures, or compare two snapshots.

Run before and after a deploy that touches ledger code or migrations; the two
snapshots must match exactly. Read-only: it never writes to the database.

    python -m backend.scripts.ledger_snapshot save before.json
    python -m backend.scripts.ledger_snapshot save after.json
    python -m backend.scripts.ledger_snapshot compare before.json after.json
"""
import json
import sys

from sqlalchemy import select

from backend.database import SessionLocal
from backend.models.shift import Shift
from backend.services.fuel_service import FuelService

FIELDS = (
    "opening_fuel", "received_fuel", "transfer_in", "engine_consumption",
    "transfer_out", "issue_out", "adjustment_in", "adjustment_out", "closing_fuel",
)


def take_snapshot() -> dict:
    db = SessionLocal()
    try:
        snapshot = {}
        for shift in db.scalars(select(Shift).order_by(Shift.id)):
            balance = FuelService.calculate_shift_balance(db, shift.id, lock=False)
            row = {field: str(balance[field]) for field in FIELDS}
            row["stored_closing_fuel"] = (
                str(shift.calculated_closing_fuel)
                if shift.calculated_closing_fuel is not None else None
            )
            snapshot[str(shift.id)] = row
        return snapshot
    finally:
        db.rollback()
        db.close()


def compare(before: dict, after: dict) -> list[str]:
    problems = []
    for shift_id in sorted(set(before) | set(after), key=int):
        if shift_id not in after:
            problems.append(f"shift {shift_id}: missing after")
            continue
        if shift_id not in before:
            problems.append(f"shift {shift_id}: new shift (not in the first snapshot)")
            continue
        for field, value in before[shift_id].items():
            if after[shift_id].get(field) != value:
                problems.append(
                    f"shift {shift_id} {field}: {value} -> {after[shift_id].get(field)}"
                )
    return problems


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "save":
        snapshot = take_snapshot()
        with open(argv[1], "w", encoding="utf-8") as handle:
            json.dump(snapshot, handle, indent=1, sort_keys=True)
        print(f"Saved {len(snapshot)} shifts to {argv[1]}")
        return 0
    if len(argv) == 3 and argv[0] == "compare":
        with open(argv[1], encoding="utf-8") as first, open(argv[2], encoding="utf-8") as second:
            problems = compare(json.load(first), json.load(second))
        for problem in problems:
            print(problem)
        print("Identical." if not problems else f"{len(problems)} difference(s).")
        return 1 if problems else 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
