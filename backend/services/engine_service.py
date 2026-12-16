from datetime import datetime
from decimal import Decimal

from sqlalchemy.orm import Session
from sqlalchemy import select

from backend.models.engine import EngineEvent
from backend.models.equipment import Equipment
from backend.models.fuel import FuelTransaction, FuelTransactionType
from backend.models.shift import Shift
from backend.services import ledger
from backend.services.fuel_service import FuelService
from backend.services.audit_service import AuditService

class EngineService:

    @staticmethod
    def calculate_hours_run(
        start_time: datetime,
        stop_time: datetime,
    ) -> Decimal:
        try:
            if stop_time <= start_time:
                raise ValueError("stop_time must be after start_time")
            duration = stop_time - start_time
        except TypeError as exc:
            raise ValueError(
                "start_time and stop_time must use compatible time zones"
            ) from exc

        hours = Decimal(str(duration.total_seconds())) / Decimal("3600")

        return hours.quantize(Decimal("0.001"))

    @staticmethod
    def ensure_no_overlap(
        db: Session,
        *,
        equipment_id: int,
        start_time: datetime,
        stop_time: datetime,
        exclude_event_id: int | None = None,
    ) -> None:
        """One engine cannot run twice at the same time: that fuel would be counted twice."""
        query = select(EngineEvent).where(
            EngineEvent.equipment_id == equipment_id,
            EngineEvent.start_time < stop_time,
            EngineEvent.stop_time > start_time,
        )
        if exclude_event_id is not None:
            query = query.where(EngineEvent.id != exclude_event_id)
        clash = db.scalar(query.order_by(EngineEvent.start_time).limit(1))
        if clash is not None:
            raise ValueError(
                f"This engine already has a run from {clash.start_time:%d %b %H:%M} "
                f"to {clash.stop_time:%d %b %H:%M} (event #{clash.id}) that overlaps "
                "these times. Adjust the times or correct the existing run."
            )

    @staticmethod
    def create_engine_event(
        db: Session,
        equipment_id: int,
        shift_id: int,
        start_time: datetime,
        stop_time: datetime,
        lph_rate: Decimal,
        created_by_user_id: int,
        consumption: Decimal | None = None,
        remarks: str | None = None,
        reconcile_downstream: bool = False,
    ) -> EngineEvent:

        if lph_rate < 0:
            raise ValueError("lph_rate cannot be negative")

        # Get equipment
        equipment = db.get(Equipment, equipment_id)

        if not equipment:
            raise ValueError("Equipment not found")

        if not equipment.is_active:
            raise ValueError("Equipment is inactive")

        # Get shift
        shift = db.get(Shift, shift_id)

        if not shift:
            raise ValueError("Shift not found")

        if shift.status != "OPEN":
            raise ValueError("Engine events can only be added to an OPEN shift")

        has_later_shift = FuelService.has_later_shift(db, shift)
        if has_later_shift and not reconcile_downstream:
            raise ValueError(
                FuelService.later_shift_error(db, shift, "Adding this engine event")
            )

        # Engine must belong to the same vessel as the shift
        if equipment.vessel_id != shift.vessel_id:
            raise ValueError(
                "Equipment does not belong to the selected shift's vessel"
            )

        # Calculate runtime
        hours_run = EngineService.calculate_hours_run(
            start_time,
            stop_time,
        )
        EngineService.ensure_no_overlap(
            db, equipment_id=equipment_id, start_time=start_time, stop_time=stop_time,
        )

        if consumption is not None:
            if consumption < 0:
                raise ValueError("consumption cannot be negative")
            consumption = consumption.quantize(Decimal("0.001"))
        else:
            consumption = (
                hours_run * lph_rate
            ).quantize(Decimal("0.001"))
        if consumption <= 0:
            raise ValueError(
                "Engine consumption must be greater than zero. "
                "Enter a consumption or an LPH rate above zero."
            )

        event = EngineEvent(
            shift_id=shift_id,
            equipment_id=equipment_id,
            engine_type=equipment.equipment_type,
            start_time=start_time,
            stop_time=stop_time,
            hours_run=hours_run,
            consumption=consumption,
            lph_rate=lph_rate,
            active=False,
            remarks=remarks,
            created_by_user_id=created_by_user_id,
        )

        db.add(event)
        db.flush()

        # Record engine consumption in the fuel ledger
        FuelService.record_engine_consumption(
            db=db,
            vessel_id=shift.vessel_id,
            shift_date=shift.shift_date,
            shift_name=shift.shift_name,
            quantity=consumption,
            engine_event_id=event.id,
            created_by_user_id=created_by_user_id,
            remarks=f"Engine event #{event.id}",
            allow_downstream_reconciliation=has_later_shift,
        )
        if has_later_shift:
            FuelService.reconcile_downstream_shifts(
                db, shift_id=shift.id, reconciled_by_user_id=created_by_user_id,
                reason=f"Create engine event #{event.id}",
            )

        AuditService.log(
            db=db,
            user_id=created_by_user_id,
            action="CREATE_ENGINE_EVENT",
            entity="engine_events",
            entity_id=event.id,
            old_values=None,
            new_values={
                "shift_id": event.shift_id,
                "equipment_id": event.equipment_id,
                "engine_type": event.engine_type,
                "start_time": event.start_time.isoformat(),
                "stop_time": event.stop_time.isoformat(),
                "hours_run": str(event.hours_run),
                "consumption": str(event.consumption),
                "lph_rate": str(event.lph_rate),
                "active": event.active,
                "remarks": event.remarks,
            },
            details="Engine event created and linked engine consumption recorded.",
        )
        return event

    @staticmethod
    def _require_open_shift(db: Session, shift_id: int) -> Shift:
        shift = db.get(Shift, shift_id)
        if shift is None:
            raise ValueError("Shift not found")
        if shift.status != "OPEN":
            raise ValueError("Engine events can only be changed on an OPEN shift")
        return shift

    @staticmethod
    def _get_linked_fuel_transaction(
        db: Session,
        event: EngineEvent,
    ) -> FuelTransaction:
        """The event's ledger row currently in effect.

        Earlier rows of a corrected event stay in the ledger, each cancelled
        by a reversal row; exactly one row must remain in effect.
        """
        transactions = ledger.current_rows(
            db.scalars(
                select(FuelTransaction).where(
                    FuelTransaction.reference_type == "ENGINE_EVENT",
                    FuelTransaction.reference_id == event.id,
                )
            ).all()
        )
        if len(transactions) != 1:
            raise ValueError(
                "Engine event must have exactly one linked fuel transaction."
            )

        transaction = transactions[0]
        shift = db.get(Shift, event.shift_id)
        if shift is None:
            raise ValueError("Engine event shift was not found.")
        if (
            transaction.shift_id != event.shift_id
            or transaction.vessel_id != shift.vessel_id
            or transaction.transaction_type
            != FuelTransactionType.ENGINE_CONSUMPTION.value
            or Decimal(str(transaction.quantity))
            != Decimal(str(event.consumption))
        ):
            raise ValueError(
                "Linked fuel transaction does not match the engine event's shift, vessel, type, or quantity."
            )
        return transaction

    @staticmethod
    def _event_values(event: EngineEvent) -> dict:
        return {
            "shift_id": event.shift_id,
            "equipment_id": event.equipment_id,
            "engine_type": event.engine_type,
            "start_time": event.start_time.isoformat(),
            "stop_time": event.stop_time.isoformat(),
            "hours_run": str(event.hours_run),
            "consumption": str(event.consumption),
            "lph_rate": str(event.lph_rate),
            "active": event.active,
            "remarks": event.remarks,
        }

    @staticmethod
    def update_engine_event(
        db: Session,
        *,
        event_id: int,
        shift_id: int,
        equipment_id: int,
        start_time: datetime,
        stop_time: datetime,
        lph_rate: Decimal,
        corrected_by_user_id: int,
        reason: str,
        consumption: Decimal | None = None,
        remarks: str | None = None,
        reconcile_downstream: bool = False,
    ) -> EngineEvent:
        event = db.get(EngineEvent, event_id)
        if event is None:
            raise ValueError("Engine event not found")
        if event.shift_id != shift_id:
            raise ValueError("Engine event does not belong to the selected shift")

        shift = EngineService._require_open_shift(db, shift_id)
        reason = reason.strip() if reason else ""
        if not reason:
            raise ValueError("Correction reason is required")
        if lph_rate < 0:
            raise ValueError("lph_rate cannot be negative")

        equipment = db.get(Equipment, equipment_id)
        if equipment is None:
            raise ValueError("Equipment not found")
        if not equipment.is_active:
            raise ValueError("Equipment is inactive")
        if equipment.vessel_id != shift.vessel_id:
            raise ValueError(
                "Equipment does not belong to the selected shift's vessel"
            )

        hours_run = EngineService.calculate_hours_run(start_time, stop_time)
        EngineService.ensure_no_overlap(
            db, equipment_id=equipment.id, start_time=start_time, stop_time=stop_time,
            exclude_event_id=event.id,
        )
        if consumption is None:
            consumption = (hours_run * lph_rate).quantize(Decimal("0.001"))
        else:
            consumption = consumption.quantize(Decimal("0.001"))
        if consumption <= 0:
            raise ValueError("Engine consumption must be greater than zero")

        transaction = EngineService._get_linked_fuel_transaction(db, event)
        changed_fuel = Decimal(str(transaction.quantity)) != consumption
        has_later_shift = FuelService.has_later_shift(db, shift)
        if changed_fuel and has_later_shift and not reconcile_downstream:
            raise ValueError(
                FuelService.later_shift_error(db, shift, "This engine event correction")
            )
        old_values = EngineService._event_values(event)
        old_values["fuel_transaction"] = {
            "id": transaction.id,
            "quantity": str(transaction.quantity),
        }

        event.equipment_id = equipment.id
        event.engine_type = equipment.equipment_type
        event.start_time = start_time
        event.stop_time = stop_time
        event.hours_run = hours_run
        event.consumption = consumption
        event.lph_rate = lph_rate
        event.remarks = remarks
        # Append-only ledger: a new consumption cancels the current row with a
        # reversal and records the corrected consumption.
        if changed_fuel:
            db.add(ledger.reversal_of(
                transaction,
                created_by_user_id=corrected_by_user_id,
                remarks=f"Reversal of engine event #{event.id} consumption: {reason}",
            ))
            transaction = FuelTransaction(
                shift_id=transaction.shift_id,
                vessel_id=transaction.vessel_id,
                transaction_type=FuelTransactionType.ENGINE_CONSUMPTION.value,
                quantity=consumption,
                reference_type="ENGINE_EVENT",
                reference_id=event.id,
                remarks=f"Engine event #{event.id} (corrected)",
                created_by_user_id=corrected_by_user_id,
            )
            db.add(transaction)

        db.flush()
        FuelService.recalculate_shift(db, shift_id)
        if changed_fuel and has_later_shift:
            FuelService.reconcile_downstream_shifts(
                db, shift_id=shift_id, reconciled_by_user_id=corrected_by_user_id,
                reason=reason,
            )
        AuditService.log(
            db=db,
            user_id=corrected_by_user_id,
            action="UPDATE_ENGINE_EVENT",
            entity="engine_events",
            entity_id=event.id,
            old_values=old_values,
            new_values={
                **EngineService._event_values(event),
                "fuel_transaction": {
                    "id": transaction.id,
                    "quantity": str(transaction.quantity),
                },
            },
            reason=reason,
            details=(
                "Engine event corrected; its fuel entry was reversed and re-recorded."
                if changed_fuel
                else "Engine event corrected; fuel consumption unchanged."
            ),
        )
        return event

    @staticmethod
    def delete_engine_event(
        db: Session,
        *,
        event_id: int,
        shift_id: int,
        deleted_by_user_id: int,
        reason: str,
        reconcile_downstream: bool = False,
    ) -> None:
        event = db.get(EngineEvent, event_id)
        if event is None:
            raise ValueError("Engine event not found")
        if event.shift_id != shift_id:
            raise ValueError("Engine event does not belong to the selected shift")

        shift = EngineService._require_open_shift(db, shift_id)
        reason = reason.strip() if reason else ""
        if not reason:
            raise ValueError("Correction reason is required")

        transaction = EngineService._get_linked_fuel_transaction(db, event)
        has_later_shift = FuelService.has_later_shift(db, shift)
        if has_later_shift and not reconcile_downstream:
            raise ValueError(
                FuelService.later_shift_error(db, shift, "Deleting this engine event")
            )
        old_values = EngineService._event_values(event)
        old_values["fuel_transaction"] = {
            "id": transaction.id,
            "quantity": str(transaction.quantity),
            "transaction_type": transaction.transaction_type,
        }
        event_id = event.id

        # The fuel entry stays in the ledger, cancelled by a reversal row.
        reversal = ledger.reversal_of(
            transaction,
            created_by_user_id=deleted_by_user_id,
            remarks=f"Reversal of deleted engine event #{event_id}: {reason}",
        )
        db.add(reversal)
        db.delete(event)
        db.flush()
        old_values["fuel_transaction"]["reversal_transaction_id"] = reversal.id
        FuelService.recalculate_shift(db, shift_id)
        if has_later_shift:
            FuelService.reconcile_downstream_shifts(
                db, shift_id=shift_id, reconciled_by_user_id=deleted_by_user_id,
                reason=reason,
            )
        AuditService.log(
            db=db,
            user_id=deleted_by_user_id,
            action="DELETE_ENGINE_EVENT",
            entity="engine_events",
            entity_id=event_id,
            old_values=old_values,
            new_values=None,
            reason=reason,
            details="Engine event deleted; its fuel entry was reversed.",
        )
    
    @staticmethod
    def get_engine_event(
        db: Session,
        event_id: int,
    ) -> EngineEvent:
        event = db.get(EngineEvent, event_id)

        if not event:
            raise ValueError("Engine event not found")

        return event

    @staticmethod
    def get_engine_events(
        db: Session,
        shift_id: int | None = None,
        equipment_id: int | None = None,
    ) -> list[EngineEvent]:

        query = select(EngineEvent).order_by(
            EngineEvent.start_time.desc(),
            EngineEvent.id.desc(),
        )

        if shift_id is not None:
            query = query.where(
                EngineEvent.shift_id == shift_id
            )

        if equipment_id is not None:
            query = query.where(
                EngineEvent.equipment_id == equipment_id
            )

        return list(db.scalars(query).all())
