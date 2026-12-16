from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class VesselTypeCreate(BaseModel):
    name: str = Field(
        min_length=1,
        max_length=50,
    )
    # Omit to keep the old rule (only "Dredger" needs dredging data).
    requires_dredging_data: bool | None = None


class VesselTypeUpdate(BaseModel):
    is_active: bool | None = None
    requires_dredging_data: bool | None = None


class VesselTypeResponse(BaseModel):
    model_config = ConfigDict(
        from_attributes=True,
    )

    id: int
    name: str
    is_active: bool
    requires_dredging_data: bool = False
    vessel_count: int = 0
    created_at: datetime
    updated_at: datetime
