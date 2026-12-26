"""Closing feedback endpoint: POST /api/v1/feedback."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_feedback_service
from app.database.session import get_db
from app.schemas.feedback import FeedbackRequest
from app.services.feedback_service import FeedbackService

router = APIRouter(prefix="/feedback", tags=["Closing Feedback"])


@router.post("")
async def create_feedback(
    payload: FeedbackRequest,
    db: AsyncSession = Depends(get_db),
    service: FeedbackService = Depends(get_feedback_service),
) -> dict:
    """Return cached closing rubric feedback or generate & persist it in conversations.summary."""
    return await service.get_or_generate(db, payload.conversation_id)
