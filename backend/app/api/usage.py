"""Token usage & session cost endpoint: GET /api/v1/usage/{conversation_id}."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_conversation_service
from app.core.config import get_settings
from app.database.session import get_db
from app.schemas.usage import UsageResponse
from app.services.conversation_service import ConversationService
from app.services.usage_service import compute_usage_dict

router = APIRouter(prefix="/usage", tags=["Usage & Cost"])


@router.get("/{conversation_id}", response_model=UsageResponse)
async def get_conversation_usage(
    conversation_id: str,
    db: AsyncSession = Depends(get_db),
    conversations: ConversationService = Depends(get_conversation_service),
) -> UsageResponse:
    """Return cumulative token usage, USD cost, and local session budget for a conversation."""
    conv = await conversations.get(db, conversation_id)  # Raises 404 if not found
    data = compute_usage_dict(conv.input_tokens, conv.output_tokens, get_settings())
    return UsageResponse(**data)
