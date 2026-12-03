"""Validated optional reference and itinerary prices."""
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class Price(BaseModel):
    minimum: int = Field(ge=0, le=10**12)
    maximum: int | None = Field(default=None, ge=0, le=10**12)
    unit: Literal["person", "group"] = "person"
    currency: str = Field(default="VND", pattern=r"^[A-Z]{3}$")
    note: str = Field(default="", max_length=160)

    @model_validator(mode="after")
    def validate_range(self):
        if self.maximum is not None and self.maximum < self.minimum:
            raise ValueError("Giá tối đa phải lớn hơn hoặc bằng giá tối thiểu.")
        return self
