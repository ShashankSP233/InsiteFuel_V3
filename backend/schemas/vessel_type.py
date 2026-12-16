from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class VesselTypeCreate(BaseModel):
    name: str = Field(
        min_length=1,
        max_length=50,
    )


class VesselTypeUpdate(BaseModel):
    is_active: bool


class VesselTypeResponse(BaseModel):
    model_config = ConfigDict(
        from_attributes=True,
    )

    id: int
    name: str
    is_active: bool
    vessel_count: int = 0
    created_at: datetime
    updated_at: datetime
