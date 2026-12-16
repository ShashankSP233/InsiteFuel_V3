"""
Lubricant stock per vessel.

Only administrators record lubricant changes, and they take effect at once
(the administrator is the approver). Changes are sporadic, not per shift:
each is dated, and may be back-dated.

The ledger is append-only, like the fuel ledger: a mistake is voided by a
reversal row (same type and quantity, ``reverses_transaction_id`` set, dated
like the original) that cancels it. A transfer is a TRANSFER_OUT on the
sending vessel paired with a TRANSFER_IN on the receiving one.

No change may leave a vessel with a negative stock at the end of any day.
"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models.lubricant import (
    LUBRICANT_DIRECTION,
    Lubricant,
    LubricantTransaction,
    LubricantTransactionType as T,
    LubricantUnit,
    VesselLubricant,
)
from backend.models.user import User
from backend.models.vessel import Vessel
from backend.services.audit_service import AuditService
from backend.services.fuel_service import FuelService
from backend.utils.time import now_ist

ZERO = Decimal("0")

# What an administrator can record; transfers are recorded separately.
ENTRY_KINDS = {
    T.RECEIPT: "received",
    T.CONSUMPTION: "consumed",
    T.ADJUSTMENT_IN: "adjusted up",
    T.ADJUSTMENT_OUT: "adjusted down",
}


def effect(row: LubricantTransaction) -> Decimal:
    """Signed effect of a row on its vessel's stock."""
    sign = LUBRICANT_DIRECTION[row.transaction_type]
    if row.reverses_transaction_id is not None:
        sign = -sign
    return sign * Decimal(str(row.quantity))


def _fmt(value: Decimal) -> str:
    return format(Decimal(value).normalize(), "f") if value else "0"


class LubricantService:

    # ------------------------------------------------------------ master list

    @staticmethod
    def list_lubricants(db: Session) -> list[Lubricant]:
        return list(db.scalars(select(Lubricant).order_by(Lubricant.name)))

    @staticmethod
    def _clean_name(name: str) -> str:
        name = " ".join((name or "").split())
        if not name:
            raise ValueError("Lubricant name cannot be empty.")
        if len(name) > 100:
            raise ValueError("Lubricant name is too long (100 characters at most).")
        return name

    @staticmethod
    def _check_unit(unit: str) -> str:
        if unit not in {u.value for u in LubricantUnit}:
            raise ValueError("Unit must be L (litres) or kg.")
        return unit

    @staticmethod
    def _name_taken(db: Session, name: str, except_id: int | None = None) -> bool:
        existing = db.scalar(select(Lubricant).where(Lubricant.name.ilike(name)))
        return existing is not None and existing.id != except_id

    @staticmethod
    def create_lubricant(db: Session, *, name: str, unit: str, user_id: int | None) -> Lubricant:
        name = LubricantService._clean_name(name)
        unit = LubricantService._check_unit(unit)
        if LubricantService._name_taken(db, name):
            raise ValueError(f"Lubricant '{name}' already exists.")
        row = Lubricant(name=name, unit=unit, is_active=True)
        db.add(row)
        db.flush()
        AuditService.log(
            db=db, user_id=user_id, action="CREATE_LUBRICANT", entity="lubricants", entity_id=row.id,
            new_values={"name": row.name, "unit": row.unit, "is_active": True},
        )
        return row

    @staticmethod
    def update_lubricant(
        db: Session,
        lubricant_id: int,
        *,
        name: str | None = None,
        unit: str | None = None,
        is_active: bool | None = None,
        user_id: int | None,
    ) -> Lubricant:
        row = db.get(Lubricant, lubricant_id)
        if row is None:
            raise ValueError("Lubricant not found.")
        old = {"name": row.name, "unit": row.unit, "is_active": row.is_active}
        if name is not None:
            name = LubricantService._clean_name(name)
            if LubricantService._name_taken(db, name, except_id=row.id):
                raise ValueError(f"Lubricant '{name}' already exists.")
            row.name = name
        if unit is not None and unit != row.unit:
            unit = LubricantService._check_unit(unit)
            used = db.scalar(select(LubricantTransaction.id).where(
                LubricantTransaction.lubricant_id == row.id).limit(1))
            if used is not None:
                raise ValueError(
                    "The unit cannot change once quantities have been recorded in it."
                )
            row.unit = unit
        if is_active is not None:
            row.is_active = is_active
        new = {"name": row.name, "unit": row.unit, "is_active": row.is_active}
        if new == old:
            return row
        db.flush()
        AuditService.log(
            db=db, user_id=user_id, action="UPDATE_LUBRICANT", entity="lubricants", entity_id=row.id,
            old_values=old, new_values=new,
        )
        return row

    # ----------------------------------------------------------- per vessel

    @staticmethod
    def _rows(db: Session, vessel_id: int, lubricant_id: int | None = None) -> list[LubricantTransaction]:
        query = select(LubricantTransaction).where(LubricantTransaction.vessel_id == vessel_id)
        if lubricant_id is not None:
            query = query.where(LubricantTransaction.lubricant_id == lubricant_id)
        return list(db.scalars(query.order_by(LubricantTransaction.entry_date, LubricantTransaction.id)))

    @staticmethod
    def _vessel(db: Session, vessel_id: int) -> Vessel:
        vessel = db.get(Vessel, vessel_id)
        if vessel is None:
            raise ValueError("Vessel not found.")
        return vessel

    @staticmethod
    def _carried(db: Session, vessel_id: int, lubricant_id: int) -> VesselLubricant | None:
        return db.scalar(select(VesselLubricant).where(
            VesselLubricant.vessel_id == vessel_id,
            VesselLubricant.lubricant_id == lubricant_id,
        ))

    @staticmethod
    def vessel_summary(db: Session, vessel_id: int) -> list[dict]:
        """Lubricants the vessel carries, with stock and last change date."""
        LubricantService._vessel(db, vessel_id)
        carried = db.execute(
            select(VesselLubricant, Lubricant)
            .join(Lubricant, Lubricant.id == VesselLubricant.lubricant_id)
            .where(VesselLubricant.vessel_id == vessel_id)
            .order_by(Lubricant.name)
        ).all()
        rows = LubricantService._rows(db, vessel_id)
        balance: dict[int, Decimal] = defaultdict(lambda: ZERO)
        last: dict[int, date] = {}
        opening_date: dict[int, date] = {}
        for row in rows:
            balance[row.lubricant_id] += effect(row)
            if row.transaction_type == T.OPENING and row.reverses_transaction_id is None:
                opening_date.setdefault(row.lubricant_id, row.entry_date)
            elif row.reverses_transaction_id is None:
                last[row.lubricant_id] = max(last.get(row.lubricant_id, row.entry_date), row.entry_date)
        return [
            {
                "lubricant_id": lub.id,
                "name": lub.name,
                "unit": lub.unit,
                "lubricant_active": lub.is_active,
                "is_active": link.is_active,
                "balance": balance[lub.id],
                "opening_date": opening_date.get(lub.id),
                "last_change_date": last.get(lub.id),
            }
            for link, lub in carried
        ]

    @staticmethod
    def _check_no_negative(db: Session, pairs: set[tuple[int, int]]) -> None:
        """Refuse if any vessel's stock of a lubricant ends a day below zero."""
        for vessel_id, lubricant_id in sorted(pairs):
            by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
            for row in LubricantService._rows(db, vessel_id, lubricant_id):
                by_day[row.entry_date] += effect(row)
            running = ZERO
            for day in sorted(by_day):
                running += by_day[day]
                if running < 0:
                    vessel = db.get(Vessel, vessel_id)
                    lubricant = db.get(Lubricant, lubricant_id)
                    raise ValueError(
                        f"{vessel.name if vessel else 'The vessel'} would have "
                        f"{_fmt(running)} {lubricant.unit if lubricant else ''} of "
                        f"{lubricant.name if lubricant else 'this lubricant'} at the end of "
                        f"{day.strftime('%d/%m/%Y')}. Stock cannot go below zero; check the "
                        "quantities and dates."
                    )

    @staticmethod
    def _check_date(entry_date: date) -> None:
        if entry_date > now_ist().date():
            raise ValueError("The date cannot be in the future.")

    @staticmethod
    def _opening_row(db: Session, vessel_id: int, lubricant_id: int) -> LubricantTransaction | None:
        return db.scalar(select(LubricantTransaction).where(
            LubricantTransaction.vessel_id == vessel_id,
            LubricantTransaction.lubricant_id == lubricant_id,
            LubricantTransaction.transaction_type == T.OPENING,
            LubricantTransaction.reverses_transaction_id.is_(None),
        ))

    @staticmethod
    def _add_carried(
        db: Session,
        vessel: Vessel,
        lubricant: Lubricant,
        opening_quantity: Decimal,
        opening_date: date,
        user_id: int | None,
        remarks: str | None,
        details: str,
    ) -> VesselLubricant:
        link = VesselLubricant(vessel_id=vessel.id, lubricant_id=lubricant.id, is_active=True)
        db.add(link)
        db.flush()
        db.add(LubricantTransaction(
            vessel_id=vessel.id, lubricant_id=lubricant.id, entry_date=opening_date,
            transaction_type=T.OPENING, quantity=opening_quantity,
            remarks=(remarks or "").strip() or None, created_by_user_id=user_id,
        ))
        db.flush()
        AuditService.log(
            db=db, user_id=user_id, action="ADD_VESSEL_LUBRICANT", entity="vessel_lubricants",
            entity_id=link.id,
            new_values={
                "vessel_id": vessel.id, "lubricant_id": lubricant.id, "lubricant": lubricant.name,
                "opening_quantity": str(opening_quantity), "unit": lubricant.unit,
                "opening_date": opening_date.isoformat(),
            },
            details=details,
        )
        return link

    @staticmethod
    def add_to_vessel(
        db: Session,
        *,
        vessel_id: int,
        lubricant_id: int,
        opening_quantity: Decimal,
        opening_date: date,
        user_id: int | None,
        remarks: str | None = None,
    ) -> VesselLubricant:
        """Start tracking a lubricant on a vessel, with its stock on a date."""
        FuelService.lock_vessels(db, [vessel_id])
        vessel = LubricantService._vessel(db, vessel_id)
        lubricant = db.get(Lubricant, lubricant_id)
        if lubricant is None or not lubricant.is_active:
            raise ValueError("Lubricant not found or inactive.")
        if opening_quantity < 0:
            raise ValueError("Opening stock cannot be negative.")
        LubricantService._check_date(opening_date)
        existing = LubricantService._carried(db, vessel_id, lubricant_id)
        if existing is not None:
            if existing.is_active:
                raise ValueError(f"{vessel.name} already carries {lubricant.name}.")
            existing.is_active = True
            db.flush()
            AuditService.log(
                db=db, user_id=user_id, action="UPDATE_VESSEL_LUBRICANT", entity="vessel_lubricants",
                entity_id=existing.id,
                old_values={"vessel_id": vessel.id, "lubricant": lubricant.name, "is_active": False},
                new_values={"vessel_id": vessel.id, "lubricant": lubricant.name, "is_active": True},
                details=f"{lubricant.name} tracked again on {vessel.name}; its earlier history is kept.",
            )
            return existing
        return LubricantService._add_carried(
            db, vessel, lubricant, opening_quantity, opening_date, user_id, remarks,
            details=f"{vessel.name} now tracks {lubricant.name}.",
        )

    @staticmethod
    def set_vessel_lubricant_active(
        db: Session, *, vessel_id: int, lubricant_id: int, is_active: bool, user_id: int | None,
    ) -> VesselLubricant:
        """Stop (or resume) tracking; history is kept. Stock must be zero to stop."""
        FuelService.lock_vessels(db, [vessel_id])
        link = LubricantService._carried(db, vessel_id, lubricant_id)
        if link is None:
            raise ValueError("The vessel does not carry that lubricant.")
        if link.is_active == is_active:
            return link
        if not is_active:
            stock = sum((effect(r) for r in LubricantService._rows(db, vessel_id, lubricant_id)), ZERO)
            if stock != 0:
                raise ValueError(
                    f"The vessel still has {_fmt(stock)} of it. Record its use, transfer or an "
                    "adjustment to zero first."
                )
        link.is_active = is_active
        db.flush()
        lubricant = db.get(Lubricant, lubricant_id)
        name = lubricant.name if lubricant else None
        AuditService.log(
            db=db, user_id=user_id, action="UPDATE_VESSEL_LUBRICANT", entity="vessel_lubricants",
            entity_id=link.id,
            old_values={"vessel_id": vessel_id, "lubricant": name, "is_active": not is_active},
            new_values={"vessel_id": vessel_id, "lubricant": name, "is_active": is_active},
        )
        return link

    # -------------------------------------------------------------- changes

    @staticmethod
    def _require_carried(db: Session, vessel: Vessel, lubricant: Lubricant, entry_date: date) -> None:
        link = LubricantService._carried(db, vessel.id, lubricant.id)
        if link is None or not link.is_active:
            raise ValueError(f"{vessel.name} does not carry {lubricant.name}. Add it to the vessel first.")
        opening = LubricantService._opening_row(db, vessel.id, lubricant.id)
        if opening is not None and entry_date < opening.entry_date:
            raise ValueError(
                f"{lubricant.name} on {vessel.name} is tracked from "
                f"{opening.entry_date.strftime('%d/%m/%Y')}; the date cannot be earlier."
            )

    @staticmethod
    def record_entry(
        db: Session,
        *,
        vessel_id: int,
        lubricant_id: int,
        entry_date: date,
        transaction_type: str,
        quantity: Decimal,
        remarks: str | None,
        user_id: int | None,
    ) -> LubricantTransaction:
        """Received, consumed, or an adjustment up or down."""
        if transaction_type not in ENTRY_KINDS:
            raise ValueError("Unknown kind of change.")
        if quantity is None or quantity <= 0:
            raise ValueError("Quantity must be greater than zero.")
        LubricantService._check_date(entry_date)
        FuelService.lock_vessels(db, [vessel_id])
        vessel = LubricantService._vessel(db, vessel_id)
        lubricant = db.get(Lubricant, lubricant_id)
        if lubricant is None:
            raise ValueError("Lubricant not found.")
        LubricantService._require_carried(db, vessel, lubricant, entry_date)

        row = LubricantTransaction(
            vessel_id=vessel.id, lubricant_id=lubricant.id, entry_date=entry_date,
            transaction_type=transaction_type, quantity=quantity,
            remarks=(remarks or "").strip() or None, created_by_user_id=user_id,
        )
        db.add(row)
        db.flush()
        LubricantService._check_no_negative(db, {(vessel.id, lubricant.id)})
        AuditService.log(
            db=db, user_id=user_id, action="RECORD_LUBRICANT_CHANGE", entity="lubricant_transactions",
            entity_id=row.id,
            new_values={
                "vessel_id": vessel.id, "lubricant": lubricant.name, "transaction_type": transaction_type,
                "quantity": str(quantity), "unit": lubricant.unit, "entry_date": entry_date.isoformat(),
                "remarks": row.remarks,
            },
        )
        return row

    @staticmethod
    def record_transfer(
        db: Session,
        *,
        from_vessel_id: int,
        to_vessel_id: int,
        lubricant_id: int,
        entry_date: date,
        quantity: Decimal,
        remarks: str | None,
        user_id: int | None,
    ) -> tuple[LubricantTransaction, LubricantTransaction]:
        """Move lubricant between two vessels; both sides change at once."""
        if from_vessel_id == to_vessel_id:
            raise ValueError("Choose a different vessel to transfer to.")
        if quantity is None or quantity <= 0:
            raise ValueError("Quantity must be greater than zero.")
        LubricantService._check_date(entry_date)
        FuelService.lock_vessels(db, [from_vessel_id, to_vessel_id])
        sender = LubricantService._vessel(db, from_vessel_id)
        receiver = LubricantService._vessel(db, to_vessel_id)
        lubricant = db.get(Lubricant, lubricant_id)
        if lubricant is None:
            raise ValueError("Lubricant not found.")
        LubricantService._require_carried(db, sender, lubricant, entry_date)

        link = LubricantService._carried(db, receiver.id, lubricant.id)
        if link is None:
            # The receiver starts carrying it from the transfer date.
            LubricantService._add_carried(
                db, receiver, lubricant, ZERO, entry_date, user_id, None,
                details=(
                    f"{receiver.name} now tracks {lubricant.name}, starting from a transfer "
                    f"from {sender.name}."
                ),
            )
        elif not link.is_active:
            raise ValueError(
                f"{receiver.name} no longer tracks {lubricant.name}. Add it to that vessel again first."
            )
        else:
            LubricantService._require_carried(db, receiver, lubricant, entry_date)

        clean = (remarks or "").strip() or None
        out_row = LubricantTransaction(
            vessel_id=sender.id, lubricant_id=lubricant.id, entry_date=entry_date,
            transaction_type=T.TRANSFER_OUT, quantity=quantity, counterparty_vessel_id=receiver.id,
            remarks=clean, created_by_user_id=user_id,
        )
        db.add(out_row)
        db.flush()
        in_row = LubricantTransaction(
            vessel_id=receiver.id, lubricant_id=lubricant.id, entry_date=entry_date,
            transaction_type=T.TRANSFER_IN, quantity=quantity, counterparty_vessel_id=sender.id,
            paired_transaction_id=out_row.id, remarks=clean, created_by_user_id=user_id,
        )
        db.add(in_row)
        db.flush()
        out_row.paired_transaction_id = in_row.id
        db.flush()
        LubricantService._check_no_negative(db, {(sender.id, lubricant.id), (receiver.id, lubricant.id)})
        AuditService.log(
            db=db, user_id=user_id, action="TRANSFER_LUBRICANT", entity="lubricant_transactions",
            entity_id=out_row.id,
            new_values={
                "from_vessel_id": sender.id, "to_vessel_id": receiver.id, "lubricant": lubricant.name,
                "quantity": str(quantity), "unit": lubricant.unit, "entry_date": entry_date.isoformat(),
                "remarks": clean,
            },
        )
        return out_row, in_row

    @staticmethod
    def void_entry(db: Session, *, transaction_id: int, reason: str, user_id: int | None) -> list[LubricantTransaction]:
        """Cancel a change with reversal rows; both sides for a transfer."""
        if not reason or not reason.strip():
            raise ValueError("A reason is required.")
        target = db.get(LubricantTransaction, transaction_id)
        if target is None:
            raise ValueError("Entry not found.")
        if target.reverses_transaction_id is not None:
            raise ValueError("This entry is itself a reversal and cannot be voided.")
        if target.transaction_type == T.OPENING:
            raise ValueError("The opening stock cannot be voided; record an adjustment to correct it.")
        targets = [target]
        if target.paired_transaction_id is not None:
            pair = db.get(LubricantTransaction, target.paired_transaction_id)
            if pair is not None:
                targets.append(pair)
        FuelService.lock_vessels(db, [row.vessel_id for row in targets])
        for row in targets:
            already = db.scalar(select(LubricantTransaction.id).where(
                LubricantTransaction.reverses_transaction_id == row.id))
            if already is not None:
                raise ValueError("This entry has already been voided.")

        reversals = []
        for row in targets:
            reversal = LubricantTransaction(
                vessel_id=row.vessel_id, lubricant_id=row.lubricant_id, entry_date=row.entry_date,
                transaction_type=row.transaction_type, quantity=row.quantity,
                counterparty_vessel_id=row.counterparty_vessel_id,
                reverses_transaction_id=row.id, remarks=f"Voided: {reason.strip()}"[:500],
                created_by_user_id=user_id,
            )
            db.add(reversal)
            reversals.append(reversal)
        db.flush()
        LubricantService._check_no_negative(db, {(row.vessel_id, row.lubricant_id) for row in targets})
        lubricant = db.get(Lubricant, target.lubricant_id)
        AuditService.log(
            db=db, user_id=user_id, action="VOID_LUBRICANT_CHANGE", entity="lubricant_transactions",
            entity_id=target.id,
            old_values={
                "vessel_id": target.vessel_id, "lubricant": lubricant.name if lubricant else None,
                "transaction_type": target.transaction_type, "quantity": str(target.quantity),
                "unit": lubricant.unit if lubricant else None,
                "entry_date": target.entry_date.isoformat(),
                **({"to_vessel_id" if target.transaction_type == T.TRANSFER_OUT else "from_vessel_id": target.counterparty_vessel_id}
                   if target.counterparty_vessel_id else {}),
            },
            new_values={"reversal_transaction_ids": [r.id for r in reversals]},
            reason=reason.strip(),
        )
        return reversals

    # ------------------------------------------------------------- register

    @staticmethod
    def register(db: Session, *, vessel_id: int, from_date: date | None, to_date: date | None) -> dict:
        """
        The vessel's lubricant register, laid out like the spreadsheet it
        replaces: one row per date with changes and, per lubricant, the
        stock at the start of the day, received (including transfers in),
        consumption, transferred out, stock at the end, and remarks.
        Adjustments and voids appear in the remarks and the balance.
        Also returns the individual entries, for voiding.
        """
        vessel = LubricantService._vessel(db, vessel_id)
        lubricants = db.execute(
            select(Lubricant, VesselLubricant.is_active)
            .join(VesselLubricant, VesselLubricant.lubricant_id == Lubricant.id)
            .where(VesselLubricant.vessel_id == vessel_id)
            .order_by(Lubricant.name)
        ).all()
        rows = LubricantService._rows(db, vessel_id)
        reversed_ids = {r.reverses_transaction_id for r in rows if r.reverses_transaction_id}
        names = {
            v.id: v.name
            for v in db.scalars(select(Vessel).where(
                Vessel.id.in_({r.counterparty_vessel_id for r in rows if r.counterparty_vessel_id} or {0})))
        }
        users = {
            u.id: (u.full_name or u.username)
            for u in db.scalars(select(User).where(
                User.id.in_({r.created_by_user_id for r in rows if r.created_by_user_id} or {0})))
        }

        balance: dict[int, Decimal] = defaultdict(lambda: ZERO)
        days: dict[date, dict[int, dict]] = defaultdict(dict)
        for row in rows:
            before = balance[row.lubricant_id]
            balance[row.lubricant_id] = before + effect(row)
            if from_date and row.entry_date < from_date:
                continue
            if to_date and row.entry_date > to_date:
                continue
            cell = days[row.entry_date].setdefault(row.lubricant_id, {
                "opening": before, "received": ZERO, "consumption": ZERO,
                "transferred": ZERO, "balance": before, "remarks": [],
            })
            value = effect(row)
            kind = row.transaction_type
            other = names.get(row.counterparty_vessel_id, "another vessel")
            if kind == T.OPENING:
                cell["opening"] += value
            elif kind in (T.RECEIPT, T.TRANSFER_IN):
                cell["received"] += value
            elif kind == T.CONSUMPTION:
                cell["consumption"] -= value
            elif kind == T.TRANSFER_OUT:
                cell["transferred"] -= value
            cell["balance"] = balance[row.lubricant_id]
            note = None
            if row.reverses_transaction_id is not None:
                note = row.remarks or "Voided"
            elif kind == T.TRANSFER_IN:
                note = f"From {other}"
            elif kind == T.TRANSFER_OUT:
                note = f"To {other}"
            elif kind == T.ADJUSTMENT_IN:
                note = f"Adjustment +{_fmt(row.quantity)}"
            elif kind == T.ADJUSTMENT_OUT:
                note = f"Adjustment -{_fmt(row.quantity)}"
            if row.reverses_transaction_id is None and row.remarks and kind != T.OPENING:
                note = f"{note}: {row.remarks}" if note else row.remarks
            elif kind == T.OPENING and row.reverses_transaction_id is None:
                note = "Opening stock" + (f": {row.remarks}" if row.remarks else "")
            if note:
                cell["remarks"].append(note)

        register_rows = [
            {
                "date": day,
                "cells": {
                    str(lub_id): {**cell, "remarks": "; ".join(cell["remarks"])}
                    for lub_id, cell in days[day].items()
                },
            }
            for day in sorted(days)
        ]
        entries = [
            {
                "id": r.id,
                "entry_date": r.entry_date,
                "lubricant_id": r.lubricant_id,
                "transaction_type": r.transaction_type,
                "quantity": r.quantity,
                "counterparty_vessel_name": names.get(r.counterparty_vessel_id),
                "remarks": r.remarks,
                "is_reversal": r.reverses_transaction_id is not None,
                "is_voided": r.id in reversed_ids,
                "created_by": users.get(r.created_by_user_id),
                "created_at": r.created_at,
            }
            for r in rows
            if (not from_date or r.entry_date >= from_date) and (not to_date or r.entry_date <= to_date)
        ]
        return {
            "vessel_id": vessel.id,
            "vessel_name": vessel.name,
            "lubricants": [
                {"id": lub.id, "name": lub.name, "unit": lub.unit, "is_active": bool(active)}
                for lub, active in lubricants
            ],
            "rows": register_rows,
            "entries": entries,
            # Stock before the range starts, to carry forward on days without changes.
            "start": {
                str(lub.id): sum(
                    (effect(r) for r in rows
                     if r.lubricant_id == lub.id and from_date and r.entry_date < from_date),
                    ZERO,
                )
                for lub, _ in lubricants
            },
            # Stock at the end of the range (today's stock without a "to" date).
            "closing": {
                str(lub.id): sum(
                    (effect(r) for r in rows
                     if r.lubricant_id == lub.id and (not to_date or r.entry_date <= to_date)),
                    ZERO,
                )
                for lub, _ in lubricants
            },
        }


# Column-group colours for the Excel register, in the spirit of the sheet it
# replaces (one tint per lubricant, repeating).
_GROUP_FILLS = ("BDD7EE", "F8CBAD", "B4C6E7", "FFE699", "C6E0B4", "D9D2E9", "F4B183")
SUB_COLUMNS = ("Opening Balance", "Received", "Consumption", "Transferred", "Balance", "Remarks")


def register_workbook(register: dict) -> bytes:
    """The register as an .xlsx: DATE, then six columns per lubricant."""
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = "Lubricants"
    _write_register_sheet(ws, register)
    return _workbook_bytes(wb)


_SHEET_NAME_BAD = set('[]:*?/\\')


def _sheet_title(name: str, used: set[str]) -> str:
    """An Excel tab name: at most 31 characters, no []:*?/\\, unique in the file."""
    base = "".join("_" if ch in _SHEET_NAME_BAD else ch for ch in name).strip().strip("'") or "Vessel"
    base = base[:31]
    title, number = base, 2
    while title.lower() in used:
        suffix = f" ({number})"
        title = base[: 31 - len(suffix)] + suffix
        number += 1
    used.add(title.lower())
    return title


def registers_workbook(registers: list[dict]) -> bytes:
    """Several vessels' registers in one .xlsx, one tab per vessel."""
    from openpyxl import Workbook
    from openpyxl.styles import Font

    wb = Workbook()
    wb.remove(wb.active)
    used: set[str] = set()
    for register in registers:
        ws = wb.create_sheet(_sheet_title(register["vessel_name"], used))
        if register["lubricants"]:
            _write_register_sheet(ws, register)
        else:
            ws.cell(row=1, column=1, value=register["vessel_name"]).font = Font(bold=True)
            ws.cell(row=2, column=1, value="No lubricants are tracked on this vessel.")
            ws.column_dimensions["A"].width = 45
    return _workbook_bytes(wb)


def _workbook_bytes(wb) -> bytes:
    from io import BytesIO

    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def _write_register_sheet(ws, register: dict) -> None:
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    thin = Side(style="thin", color="999999")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    bold = Font(bold=True)
    center = Alignment(horizontal="center", vertical="center", wrap_text=True)

    ws.cell(row=1, column=1, value="DATE").font = bold
    ws.merge_cells(start_row=1, start_column=1, end_row=2, end_column=1)
    ws.cell(row=1, column=1).alignment = center
    ws.column_dimensions["A"].width = 12

    lubricants = register["lubricants"]
    for index, lub in enumerate(lubricants):
        first = 2 + index * len(SUB_COLUMNS)
        fill = PatternFill("solid", fgColor=_GROUP_FILLS[index % len(_GROUP_FILLS)])
        head = ws.cell(row=1, column=first, value=f"{lub['name']} ({lub['unit']})")
        ws.merge_cells(start_row=1, start_column=first, end_row=1, end_column=first + len(SUB_COLUMNS) - 1)
        head.font = bold
        head.alignment = center
        for offset, label in enumerate(SUB_COLUMNS):
            column = first + offset
            cell = ws.cell(row=2, column=column, value=label)
            cell.font = bold
            cell.alignment = center
            for row in (1, 2):
                ws.cell(row=row, column=column).fill = fill
                ws.cell(row=row, column=column).border = border
            ws.column_dimensions[get_column_letter(column)].width = 24 if label == "Remarks" else 11
    ws.cell(row=1, column=1).border = border
    ws.cell(row=2, column=1).border = border
    ws.freeze_panes = "B3"

    carried = {key: Decimal(str(value)) for key, value in register["start"].items()}
    for row_index, row in enumerate(register["rows"], start=3):
        date_cell = ws.cell(row=row_index, column=1, value=row["date"])
        date_cell.number_format = "DD-MM-YYYY"
        date_cell.border = border
        for index, lub in enumerate(lubricants):
            key = str(lub["id"])
            first = 2 + index * len(SUB_COLUMNS)
            cell = row["cells"].get(key)
            if cell is None:
                values = (carried.get(key, ZERO), None, None, None, carried.get(key, ZERO), None)
            else:
                values = (
                    cell["opening"],
                    cell["received"] or None,
                    cell["consumption"] or None,
                    cell["transferred"] or None,
                    cell["balance"],
                    cell["remarks"] or None,
                )
                carried[key] = Decimal(str(cell["balance"]))
            for offset, value in enumerate(values):
                target = ws.cell(
                    row=row_index, column=first + offset,
                    value=float(value) if isinstance(value, Decimal) else value,
                )
                target.border = border
                if offset < 5:
                    target.number_format = "#,##0.###"
