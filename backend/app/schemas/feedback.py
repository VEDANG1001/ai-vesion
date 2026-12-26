"""Schemas for Step 6 closing feedback rubric (POST /api/v1/feedback)."""

from typing import List

from pydantic import BaseModel, Field


class FeedbackRequest(BaseModel):
    """Request body for POST /api/v1/feedback."""

    conversation_id: str = Field(..., min_length=1)


class DimensionScore(BaseModel):
    """One rubric dimension scored 1-5 with a one-line reason."""

    score: int = Field(..., ge=1, le=5)
    reason: str


class TranscriptQuote(BaseModel):
    """A quote pulled from a specific turn of the student's session."""

    turn: int = Field(..., ge=1)
    quote: str


class StructuredFeedback(BaseModel):
    """Structured rubric result saved in conversations.summary."""

    communication: DimensionScore
    consent: DimensionScore
    dignity: DimensionScore
    strengths: List[str] = Field(default_factory=list)
    improvements: List[str] = Field(default_factory=list)
    quotes: List[TranscriptQuote] = Field(default_factory=list)
