from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field


class InitialOpeningFuelCreate(BaseModel):
    vessel_id: int
    shift_date: date
    opening_fuel: Decimal = Field(ge=0)


class OpeningFuelCorrection(BaseModel):
    opening_fuel: Decimal = Field(ge=0)
    reason: str = Field(min_length=1, max_length=1000)


class ShiftReopenRequest(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)


class FuelTransactionCreate(BaseModel):
    vessel_id: int
    shift_date: date
    shift_name: str
    transaction_type: str
    quantity: Decimal = Field(gt=0)
    adjustment_direction: str | None = None
    reference_type: str | None = None
    reference_id: int | None = None
    remarks: str | None = Field(default=None, max_length=500)
    source_vessel_id: int | None = None
    fuel_source: str | None = Field(default=None, max_length=200)


class FuelTransactionResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: int
    shift_id: int
    vessel_id: int
    transaction_type: str
    quantity: Decimal
    affects_balance: bool = True
    adjustment_direction: str | None
    reference_type: str | None
    reference_id: int | None
    transfer_id: int | None = None
    # Set on a reversal row: the row it cancels.
    reverses_transaction_id: int | None = None
    transaction_date: datetime
    remarks: str | None
    created_by_user_id: int
    created_at: datetime
    source_vessel_id: int | None
    fuel_source: str | None
    counterparty_vessel_name: str | None = None


class ShiftProductionDataUpdate(BaseModel):
    advancement_m: Decimal | None = Field(default=None, ge=0)
    dredging_hours: Decimal | None = Field(default=None, ge=0)


class AdminShiftProductionDataUpdate(ShiftProductionDataUpdate):
    reason: str = Field(min_length=1, max_length=1000)


class AdminShiftCloseRequest(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)


class AdminAdjustmentCorrection(BaseModel):
    quantity: Decimal = Field(gt=0)
    direction: Literal["IN", "OUT"]
    reason: str = Field(min_length=1, max_length=1000)
    reconcile_downstream: bool = False


class AdminReceiptCorrection(BaseModel):
    quantity: Decimal = Field(gt=0)
    source_vessel_id: int | None = None
    fuel_source: str | None = Field(default=None, max_length=200)
    remarks: str | None = Field(default=None, max_length=500)
    reason: str = Field(min_length=1, max_length=1000)
    reconcile_downstream: bool = False


class ShiftResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: int
    vessel_id: int
    shift_date: date
    shift_name: str
    opening_fuel: Decimal
    calculated_closing_fuel: Decimal | None
    advancement_m: Decimal | None
    dredging_hours: Decimal | None
    status: str
    created_at: datetime
    closed_at: datetime | None
    # MORNING: the day's only shift. Evening recorded automatically for such
    # a day: source "SINGLE_SHIFT", close_source "AUTO_SINGLE_SHIFT".
    single_shift_day: bool | None = None
    source: str | None = None
    close_source: str | None = None
    # Set by FuelService.annotate_later_shift on single-shift responses.
    has_later_shift: bool = False
    next_shift_label: str | None = None


class ShiftBalanceResponse(BaseModel):
    shift_id: int
    vessel_id: int
    shift_date: date
    shift_name: str

    opening_fuel: Decimal
    received_fuel: Decimal
    transfer_in: Decimal
    engine_consumption: Decimal
    transfer_out: Decimal
    issue_out: Decimal
    adjustment_in: Decimal
    adjustment_out: Decimal
    closing_fuel: Decimal

class ShiftCloseResponse(BaseModel):
    id: int
    vessel_id: int
    shift_date: date
    shift_name: str
    opening_fuel: Decimal
    calculated_closing_fuel: Decimal
    advancement_m: Decimal | None
    dredging_hours: Decimal | None
    status: str
    closed_at: datetime | None

    model_config = {"from_attributes": True}

class ShiftOpenRequest(BaseModel):
    vessel_id: int
    shift_date: date
    shift_name: str
    # MORNING only: no evening shift is worked that day.
    single_shift_day: bool = False

class SingleShiftDayUpdate(BaseModel):
    single_shift_day: bool

class CloseCheckResponse(BaseModel):
    key: str
    label: str
    ok: bool
    detail: str | None = None
    message: str | None = None
    waivable: bool = False

class ShiftReportResponse(BaseModel):
    shift: ShiftResponse
    balance: ShiftBalanceResponse
    transactions: list[FuelTransactionResponse]
    # What closing the shift still needs; empty unless the shift is OPEN.
    close_checks: list[CloseCheckResponse] = []
