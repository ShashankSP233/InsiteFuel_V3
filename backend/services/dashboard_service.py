from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.engine import EngineEvent
from backend.models.equipment import Equipment
from backend.models.shift import Shift, ShiftName
from backend.models.vessel import Vessel
from backend.services import ledger
from backend.models.production import ProductionRecord
from backend.utils.time import now_ist


ZERO = Decimal("0")


class DashboardService:

    @staticmethod
    def _get_shift_balances(db: Session, shifts: list[Shift]) -> dict[int, dict[str, Decimal]]:
        """Ledger balances for many shifts with one transaction query."""
        return ledger.shift_balances(db, shifts)

    @staticmethod
    def _get_engine_data_by_shift(db: Session, shift_ids: list[int]) -> dict[int, dict[str, Decimal]]:
        keys = {"ME": ("me_consumption", "me_hours"), "AUX": ("aux_consumption", "aux_hours"), "DG": ("dg_consumption", "dg_hours")}
        results = {shift_id: {key: ZERO for pair in keys.values() for key in pair} for shift_id in shift_ids}
        if not shift_ids:
            return results
        for start in range(0, len(shift_ids), 500):
            rows = db.execute(
                select(EngineEvent, Equipment.equipment_type)
                .join(Equipment, Equipment.id == EngineEvent.equipment_id)
                .where(EngineEvent.shift_id.in_(shift_ids[start : start + 500]))
            ).all()
            for event, equipment_type in rows:
                fields = keys.get(str(equipment_type or "").upper())
                if fields is None:
                    continue
                results[event.shift_id][fields[0]] += Decimal(str(event.consumption or 0))
                results[event.shift_id][fields[1]] += Decimal(str(event.hours_run or 0))
        return results

    @staticmethod
    def get_fuel_dashboard(
        db: Session,
        from_date: date,
        to_date: date,
        project_id: int | None = None,
        vessel_id: int | None = None,
        shift_name: str | None = None,
    ) -> list[dict]:
        """
        Return one dashboard row per vessel shift.

        Fuel ledger and engine event rows are fetched in batches to avoid
        per-shift database lookups on large projects.
        """

        if from_date > to_date:
            raise ValueError(
                "from_date cannot be later than to_date."
            )

        query = (
            select(Shift)
            .join(Vessel, Vessel.id == Shift.vessel_id)
            .where(
                Shift.shift_date >= from_date,
                Shift.shift_date <= to_date,
                Vessel.is_active.is_(True),
            )
            .order_by(
                Shift.shift_date.desc(),
                Vessel.name.asc(),
                Shift.id.desc(),
            )
        )

        if vessel_id is not None:
            query = query.where(
                Shift.vessel_id == vessel_id
            )

        if project_id is not None:
            query = query.where(Vessel.project_id == project_id)

        if shift_name is not None:
            normalized_shift = shift_name.strip().upper()

            if normalized_shift not in {
                ShiftName.MORNING,
                ShiftName.EVENING,
            }:
                raise ValueError(
                    "shift_name must be MORNING or EVENING."
                )

            query = query.where(
                Shift.shift_name == normalized_shift
            )

        shifts = db.scalars(query).all()
        shift_ids = [shift.id for shift in shifts]
        balances = DashboardService._get_shift_balances(db, shifts)
        engine_by_shift = DashboardService._get_engine_data_by_shift(db, shift_ids)
        vessels_by_id = {
            vessel.id: vessel
            for vessel in db.scalars(
                select(Vessel).where(Vessel.id.in_({shift.vessel_id for shift in shifts}))
            ).all()
        } if shifts else {}

        average_daily_by_vessel = (
            DashboardService._get_average_daily_consumption_by_vessel(
                db=db,
                vessel_ids=list({shift.vessel_id for shift in shifts}),
                to_date=to_date,
            )
        )

        results: list[dict] = []

        for shift in shifts:
            vessel = vessels_by_id.get(shift.vessel_id)

            if vessel is None:
                continue

            balance = balances[shift.id]
            engine_data = engine_by_shift[shift.id]

            closing_fuel = Decimal(
                str(balance["closing_fuel"])
            )

            manual_threshold = Decimal(
                str(
                    vessel.fuel_threshold_litres
                    or 0
                )
            )
            threshold = DashboardService._get_effective_threshold(
                manual_threshold,
                average_daily_by_vessel.get(vessel.id, ZERO),
            )

            flags = (
                DashboardService._get_flags(
                    closing_fuel=closing_fuel,
                    threshold=threshold,
                )
            )

            results.append(
                {
                    "shift_id": shift.id,
                    "vessel_id": vessel.id,
                    "vessel_name": vessel.name,
                    "project_id": vessel.project_id,

                    "shift_date": shift.shift_date,
                    "shift_name": shift.shift_name,
                    "status": shift.status,

                    "opening_fuel": Decimal(
                        str(balance["opening_fuel"])
                    ),
                    "received_fuel": Decimal(
                        str(balance["received_fuel"])
                    ),
                    "transfer_in": Decimal(
                        str(balance["transfer_in"])
                    ),

                    "me_consumption": engine_data[
                        "me_consumption"
                    ],
                    "me_hours": engine_data[
                        "me_hours"
                    ],

                    "aux_consumption": engine_data[
                        "aux_consumption"
                    ],
                    "aux_hours": engine_data[
                        "aux_hours"
                    ],

                    "dg_consumption": engine_data[
                        "dg_consumption"
                    ],
                    "dg_hours": engine_data[
                        "dg_hours"
                    ],

                    "total_engine_consumption": Decimal(
                        str(balance["engine_consumption"])
                    ),

                    "transfer_out": Decimal(
                        str(balance["transfer_out"])
                    ),
                    "issue_out": Decimal(str(balance["issue_out"])),

                    "adjustment_in": Decimal(
                        str(balance["adjustment_in"])
                    ),
                    "adjustment_out": Decimal(
                        str(balance["adjustment_out"])
                    ),

                    "closing_fuel": closing_fuel,
                    "advancement_m": (
                        Decimal(str(shift.advancement_m))
                        if shift.advancement_m is not None
                        else None
                    ),
                    "dredging_hours": (
                        Decimal(str(shift.dredging_hours))
                        if shift.dredging_hours is not None
                        else None
                    ),

                    "fuel_threshold_litres": threshold,

                    "flags": flags,
                }
            )

        return results

    @staticmethod
    def _get_flags(
        closing_fuel: Decimal,
        threshold: Decimal,
    ) -> list[str]:
        """
        Calculate dashboard warning flags.

        NEGATIVE_BALANCE:
            Closing fuel is below zero.

        LOW_FUEL:
            Threshold is enabled and closing fuel is at or
            below the configured vessel threshold.
        """

        flags: list[str] = []

        if closing_fuel < ZERO:
            flags.append("NEGATIVE_BALANCE")

        if (
            threshold > ZERO
            and closing_fuel <= threshold
        ):
            flags.append("LOW_FUEL")

        return flags

    @staticmethod
    def _get_effective_threshold(
        manual_threshold: Decimal,
        average_daily_consumption: Decimal,
    ) -> Decimal:
        calculated_threshold = average_daily_consumption * Decimal("6")
        return max(manual_threshold, calculated_threshold)

    @staticmethod
    def _get_average_daily_consumption_by_vessel(
        db: Session,
        vessel_ids: list[int],
        to_date: date | None = None,
    ) -> dict[int, Decimal]:
        if not vessel_ids:
            return {}

        to_date = to_date or now_ist().date()
        from_date = to_date - timedelta(days=9)
        shifts: list[Shift] = []
        for start in range(0, len(vessel_ids), 500):
            shifts.extend(db.scalars(
                select(Shift).where(
                    Shift.vessel_id.in_(vessel_ids[start : start + 500]),
                    Shift.shift_date >= from_date,
                    Shift.shift_date <= to_date,
                )
            ).all())

        consumption_by_day: dict[tuple[int, date], Decimal] = {}
        balances = DashboardService._get_shift_balances(db, shifts)
        for shift in shifts:
            balance = balances[shift.id]
            day_key = (shift.vessel_id, shift.shift_date)
            consumption_by_day[day_key] = (
                consumption_by_day.get(day_key, ZERO)
                + Decimal(str(balance["engine_consumption"] or 0))
            )

        positive_days_by_vessel: dict[int, list[Decimal]] = {}
        for (current_vessel_id, _), consumption in consumption_by_day.items():
            if consumption > ZERO:
                positive_days_by_vessel.setdefault(
                    current_vessel_id,
                    [],
                ).append(consumption)

        return {
            current_vessel_id: sum(daily_consumption, ZERO)
            / Decimal(len(daily_consumption))
            for current_vessel_id, daily_consumption
            in positive_days_by_vessel.items()
        }

    @staticmethod
    def get_latest_closing_by_vessel(
        db: Session,
        vessel_ids: list[int] | None = None,
        to_date: date | None = None,
    ) -> dict[int, Decimal]:
        """
        Return the latest available closing fuel for each
        active vessel.

        This is used for dashboard-level current fuel totals.

        It deliberately does NOT sum every historical shift
        closing balance.
        """

        ranked = (
            select(
                Shift.vessel_id.label("vessel_id"),
                Shift.calculated_closing_fuel.label("closing_fuel"),
                func.row_number().over(
                    partition_by=Shift.vessel_id,
                    order_by=(Shift.shift_date.desc(), Shift.id.desc()),
                ).label("row_num"),
            )
            .join(Vessel, Vessel.id == Shift.vessel_id)
            .where(
                Vessel.is_active.is_(True),
                Shift.calculated_closing_fuel.is_not(None),
            )
        )
        if to_date is not None:
            ranked = ranked.where(Shift.shift_date <= to_date)
        if vessel_ids is None:
            vessel_id_batches = [None]
        else:
            if not vessel_ids:
                return {}
            vessel_id_batches = [vessel_ids[start : start + 500] for start in range(0, len(vessel_ids), 500)]

        latest: dict[int, Decimal] = {}
        for vessel_batch in vessel_id_batches:
            batch_query = ranked
            if vessel_batch is not None:
                batch_query = batch_query.where(Shift.vessel_id.in_(vessel_batch))
            ranked_shifts = batch_query.subquery()
            latest_rows = db.execute(
                select(ranked_shifts.c.vessel_id, ranked_shifts.c.closing_fuel)
                .where(ranked_shifts.c.row_num == 1)
            ).all()
            latest.update({vessel_id: Decimal(str(closing)) for vessel_id, closing in latest_rows})
        return latest

    @staticmethod
    def get_vessel_balances(
        db: Session,
        from_date: date,
        to_date: date,
        project_id: int | None = None,
        vessel_id: int | None = None,
    ) -> list[dict]:
        if from_date > to_date:
            raise ValueError("from_date cannot be later than to_date.")

        query = (
            select(Vessel)
            .where(Vessel.is_active.is_(True))
            .order_by(Vessel.name.asc())
        )

        if vessel_id is not None:
            query = query.where(Vessel.id == vessel_id)

        if project_id is not None:
            query = query.where(Vessel.project_id == project_id)

        vessels = db.scalars(query).all()

        vessel_ids = [vessel.id for vessel in vessels]
        if not vessel_ids:
            return []

        threshold_average_by_vessel = (
            DashboardService._get_average_daily_consumption_by_vessel(
                db=db,
                vessel_ids=vessel_ids,
                to_date=to_date,
            )
        )

        latest_closing = DashboardService.get_latest_closing_by_vessel(
            db=db,
            vessel_ids=vessel_ids,
            to_date=to_date,
        )

        latest_opening: dict[int, Decimal] = {}
        latest_shifts: list[Shift] = []
        for start in range(0, len(vessel_ids), 500):
            latest_ranked = select(
                Shift.id.label("shift_id"),
                func.row_number().over(
                    partition_by=Shift.vessel_id,
                    order_by=(Shift.shift_date.desc(), Shift.id.desc()),
                ).label("row_num"),
            ).where(
                Shift.vessel_id.in_(vessel_ids[start : start + 500]),
                Shift.shift_date <= to_date,
                Shift.calculated_closing_fuel.is_not(None),
            ).subquery()
            latest_shifts.extend(db.scalars(
                select(Shift).join(latest_ranked, latest_ranked.c.shift_id == Shift.id)
                .where(latest_ranked.c.row_num == 1)
            ).all())

        latest_balances = DashboardService._get_shift_balances(db, latest_shifts)
        for shift in latest_shifts:
            if shift.vessel_id in latest_opening:
                continue
            latest_opening[shift.vessel_id] = latest_balances[shift.id]["opening_fuel"]

        shifts_query = (
            select(Shift)
            .where(
                Shift.shift_date >= from_date,
                Shift.shift_date <= to_date,
            )
        )

        if vessel_id is not None:
            shifts_query = shifts_query.where(
                Shift.vessel_id == vessel_id
            )
        else:
            shifts_query = shifts_query.where(
                Shift.vessel_id.in_(vessel_ids)
            )

        shifts = db.scalars(shifts_query).all()
        shift_balances = DashboardService._get_shift_balances(db, shifts)

        consumption_by_vessel: dict[int, Decimal] = {}

        for shift in shifts:
            balance = shift_balances[shift.id]

            consumption = Decimal(
                str(balance["engine_consumption"] or 0)
            )

            consumption_by_vessel[shift.vessel_id] = (
                consumption_by_vessel.get(
                    shift.vessel_id,
                    ZERO,
                )
                + consumption
            )

        number_of_days = (to_date - from_date).days + 1

        results = []

        for vessel in vessels:
            current_fuel = latest_closing.get(
                vessel.id,
                ZERO,
            )

            recent_consumption = consumption_by_vessel.get(
                vessel.id,
                ZERO,
            )

            average_daily_consumption = (
                recent_consumption / Decimal(number_of_days)
                if number_of_days > 0
                else ZERO
            )

            if average_daily_consumption > ZERO:
                estimated_days_remaining = (
                    current_fuel / average_daily_consumption
                )
            else:
                estimated_days_remaining = None

            manual_threshold = Decimal(
                str(vessel.fuel_threshold_litres or 0)
            )
            threshold = DashboardService._get_effective_threshold(
                manual_threshold,
                threshold_average_by_vessel.get(vessel.id, ZERO),
            )

            flags = DashboardService._get_flags(
                closing_fuel=current_fuel,
                threshold=threshold,
            )

            results.append(
                {
                    "vessel_id": vessel.id,
                    "vessel_name": vessel.name,
                    "project_id": vessel.project_id,
                    "current_fuel": current_fuel,
                    "latest_opening_fuel": latest_opening.get(
                        vessel.id,
                        ZERO,
                    ),
                    "fuel_threshold_litres": threshold,
                    "recent_consumption": recent_consumption,
                    "average_daily_consumption": average_daily_consumption,
                    "estimated_days_remaining": estimated_days_remaining,
                    "flags": flags,
                }
            )

        return results

    @staticmethod
    def get_fuel_efficiency(
        db: Session,
        from_date: date,
        to_date: date,
        project_id: int | None = None,
        vessel_id: int | None = None,
        shift_name: str | None = None,
    ) -> dict:
        if from_date > to_date:
            raise ValueError("from_date cannot be later than to_date.")

        shift_query = select(Shift).where(
            Shift.shift_date >= from_date,
            Shift.shift_date <= to_date,
        )

        if project_id is not None:
            shift_query = shift_query.join(Vessel, Vessel.id == Shift.vessel_id).where(
                Vessel.project_id == project_id
            )

        if vessel_id is not None:
            shift_query = shift_query.where(
                Shift.vessel_id == vessel_id
            )

        if shift_name is not None:
            normalized_shift = shift_name.strip().upper()
            if normalized_shift not in {ShiftName.MORNING, ShiftName.EVENING}:
                raise ValueError("shift_name must be MORNING or EVENING.")
            shift_query = shift_query.where(Shift.shift_name == normalized_shift)

        shifts = db.scalars(shift_query).all()
        shift_ids = [shift.id for shift in shifts]
        shift_balances = DashboardService._get_shift_balances(db, shifts)
        total_consumption = sum(
            (balance["engine_consumption"] for balance in shift_balances.values()),
            ZERO,
        )

        production_query = select(ProductionRecord).where(
            ProductionRecord.production_date >= from_date,
            ProductionRecord.production_date <= to_date,
        )

        if vessel_id is not None:
            production_query = production_query.where(
                ProductionRecord.vessel_id == vessel_id
            )
        production_query = production_query.where(
            ProductionRecord.shift_id.in_(shift_ids)
        )

        production_records = db.scalars(
            production_query
        ).all()

        total_production = sum(
            (
                Decimal(str(record.true_qty or 0))
                for record in production_records
            ),
            ZERO,
        )

        consumption_per_unit = None

        if total_production > ZERO:
            consumption_per_unit = (
                total_consumption / total_production
            )

        engine_usage = {
            "ME": {"running_hours": ZERO, "consumption": ZERO},
            "AUX": {"running_hours": ZERO, "consumption": ZERO},
            "DG": {"running_hours": ZERO, "consumption": ZERO},
        }
        if shift_ids:
            engine_rows = db.execute(
                select(EngineEvent, Equipment.equipment_type)
                .join(Equipment, Equipment.id == EngineEvent.equipment_id)
                .where(EngineEvent.shift_id.in_(shift_ids))
            ).all()
            for event, equipment_type in engine_rows:
                engine_type = str(equipment_type or event.engine_type or "").upper()
                if engine_type not in engine_usage:
                    continue

                running_hours = event.hours_run
                if running_hours is None and event.stop_time is not None:
                    try:
                        running_hours = Decimal(
                            str((event.stop_time - event.start_time).total_seconds())
                        ) / Decimal("3600")
                    except TypeError:
                        running_hours = ZERO

                engine_usage[engine_type]["running_hours"] += Decimal(
                    str(running_hours or 0)
                )
                engine_usage[engine_type]["consumption"] += Decimal(
                    str(event.consumption or 0)
                )

        total_engine_running_hours = sum(
            (data["running_hours"] for data in engine_usage.values()),
            ZERO,
        )

        def consumption_rate(consumption: Decimal, hours: Decimal) -> Decimal | None:
            return consumption / hours if hours > ZERO else None

        return {
            "total_consumption": total_consumption,
            "total_production": total_production,
            "consumption_per_unit": consumption_per_unit,
            "main_engine_running_hours": engine_usage["ME"]["running_hours"],
            "main_engine_consumption": engine_usage["ME"]["consumption"],
            "main_engine_l_per_hour": consumption_rate(
                engine_usage["ME"]["consumption"],
                engine_usage["ME"]["running_hours"],
            ),
            "aux_engine_running_hours": engine_usage["AUX"]["running_hours"],
            "aux_engine_consumption": engine_usage["AUX"]["consumption"],
            "aux_engine_l_per_hour": consumption_rate(
                engine_usage["AUX"]["consumption"],
                engine_usage["AUX"]["running_hours"],
            ),
            "dg_running_hours": engine_usage["DG"]["running_hours"],
            "dg_consumption": engine_usage["DG"]["consumption"],
            "dg_l_per_hour": consumption_rate(
                engine_usage["DG"]["consumption"],
                engine_usage["DG"]["running_hours"],
            ),
            "total_engine_running_hours": total_engine_running_hours,
            "total_l_per_engine_hour": consumption_rate(
                total_consumption,
                total_engine_running_hours,
            ),
        }


