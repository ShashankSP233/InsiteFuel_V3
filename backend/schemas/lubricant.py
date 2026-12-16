from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class LubricantCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    unit: Literal["L", "kg"] = "L"


class LubricantUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    unit: Literal["L", "kg"] | None = None
    is_active: bool | None = None


class LubricantResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    unit: str
    is_active: bool


class VesselLubricantAdd(BaseModel):
    lubricant_id: int
    opening_quantity: Decimal = Field(ge=0)
    opening_date: date
    remarks: str | None = Field(default=None, max_length=500)


class VesselLubricantActive(BaseModel):
    is_active: bool


class VesselLubricantSummary(BaseModel):
    lubricant_id: int
    name: str
    unit: str
    lubricant_active: bool
    is_active: bool
    balance: Decimal
    opening_date: date | None
    last_change_date: date | None


class LubricantEntryCreate(BaseModel):
    vessel_id: int
    lubricant_id: int
    entry_date: date
    # RECEIPT, CONSUMPTION, ADJUSTMENT_IN, ADJUSTMENT_OUT, or TRANSFER
    # (to_vessel_id is then required).
    kind: Literal["RECEIPT", "CONSUMPTION", "ADJUSTMENT_IN", "ADJUSTMENT_OUT", "TRANSFER"]
    quantity: Decimal = Field(gt=0)
    to_vessel_id: int | None = None
    remarks: str | None = Field(default=None, max_length=500)


class LubricantEntryVoid(BaseModel):
    reason: str = Field(min_length=1, max_length=480)


class LubricantTransactionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    vessel_id: int
    lubricant_id: int
    entry_date: date
    transaction_type: str
    quantity: Decimal
    counterparty_vessel_id: int | None
    paired_transaction_id: int | None
    reverses_transaction_id: int | None
    remarks: str | None
