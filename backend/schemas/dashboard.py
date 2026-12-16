from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict


class FuelDashboardRow(BaseModel):
    shift_id: int
    vessel_id: int
    vessel_name: str
    project_id: int | None = None

    shift_date: date
    shift_name: str | None
    status: str

    opening_fuel: Decimal
    received_fuel: Decimal
    transfer_in: Decimal

    me_consumption: Decimal
    me_hours: Decimal

    aux_consumption: Decimal
    aux_hours: Decimal

    dg_consumption: Decimal
    dg_hours: Decimal

    total_engine_consumption: Decimal
    transfer_out: Decimal
    issue_out: Decimal

    adjustment_in: Decimal
    adjustment_out: Decimal

    closing_fuel: Decimal
    advancement_m: Decimal | None = None
    dredging_hours: Decimal | None = None
    fuel_threshold_litres: Decimal

    flags: list[str]

    model_config = ConfigDict(from_attributes=True)


class FuelDashboardResponse(BaseModel):
    rows: list[FuelDashboardRow]

    total_fuel: Decimal
    total_received: Decimal
    total_transfer_in: Decimal
    total_consumption: Decimal
    average_daily_consumption: Decimal
    total_transfer_out: Decimal
    total_issue_out: Decimal
    total_advancement_m: Decimal
    total_dredging_hours: Decimal

    record_count: int
    submitted_count: int

    negative_balance_count: int
    low_fuel_count: int

    page: int
    page_size: int
    total_records: int
    total_pages: int

class VesselFuelBalance(BaseModel):
    vessel_id: int
    vessel_name: str
    project_id: int | None = None

    current_fuel: Decimal
    latest_opening_fuel: Decimal
    fuel_threshold_litres: Decimal

    recent_consumption: Decimal
    average_daily_consumption: Decimal
    estimated_days_remaining: Decimal | None = None

    flags: list[str]  

class FuelEfficiencyResponse(BaseModel):
    total_consumption: Decimal
    total_production: Decimal
    consumption_per_unit: Decimal | None = None
    main_engine_running_hours: Decimal
    main_engine_consumption: Decimal
    main_engine_l_per_hour: Decimal | None = None
    aux_engine_running_hours: Decimal
    aux_engine_consumption: Decimal
    aux_engine_l_per_hour: Decimal | None = None
    dg_running_hours: Decimal
    dg_consumption: Decimal
    dg_l_per_hour: Decimal | None = None
    total_engine_running_hours: Decimal
    total_l_per_engine_hour: Decimal | None = None

