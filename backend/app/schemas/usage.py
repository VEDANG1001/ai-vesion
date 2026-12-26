"""Token usage and session cost schemas."""

from dataclasses import dataclass

from pydantic import BaseModel, Field


@dataclass
class UsageReport:
    """Token counts captured from a single LLM call (0/0/0 if unavailable)."""

    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0


class UsageResponse(BaseModel):
    """Per-conversation token usage, USD cost, and local session budget."""

    input_tokens: int = Field(..., ge=0)
    output_tokens: int = Field(..., ge=0)
    total_tokens: int = Field(..., ge=0)
    input_cost_usd: float = Field(..., ge=0.0)
    output_cost_usd: float = Field(..., ge=0.0)
    total_cost_usd: float = Field(..., ge=0.0)
    budget_tokens: int = Field(..., ge=0)
    remaining_tokens: int = Field(..., ge=0)
