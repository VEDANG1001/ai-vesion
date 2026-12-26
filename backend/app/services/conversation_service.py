"""Conversation and message persistence service."""

import re
from datetime import datetime, timezone
from typing import Any, List

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError
from app.models.conversation import Conversation
from app.models.message import Message

_GREETING_PREFIX_RE = re.compile(
    r"^(?:hey|hi|hello|okay|ok|yo|please|can you|could you)\s+"
    r"(?:mood\s*ai[,\s]*)?",
    re.IGNORECASE,
)


def _generate_short_title(text: str, max_words: int = 6, max_chars: int = 56) -> str:
    """Create a clean, short chat title from the user's first message."""
    cleaned = " ".join(text.strip().split())
    stripped = _GREETING_PREFIX_RE.sub("", cleaned).strip(" ,.!?-:")
    candidate = stripped if len(stripped) >= 4 else cleaned
    candidate = candidate.strip(" ,.!?:;\"'")
    if not candidate:
        return "New Conversation"

    words = candidate.split()
    title = " ".join(words[:max_words])
    if len(title) > max_chars:
        title = title[:max_chars].rsplit(" ", 1)[0] or title[:max_chars]
    title = title.rstrip(" ,.!?:;")
    if len(words) > max_words or len(candidate) > max_chars:
        title = f"{title}…"
    return title[0].upper() + title[1:]


class ConversationService:
    """Handles conversation CRUD, history retrieval, and turn persistence."""

    async def create(self, db: AsyncSession, title: str = "New Conversation") -> Conversation:
        conv = Conversation(title=title.strip() or "New Conversation")
        db.add(conv)
        await db.commit()
        await db.refresh(conv)
        return conv

    async def list_all(self, db: AsyncSession) -> list[tuple[Conversation, int]]:
        count_subq = (
            select(Message.conversation_id, func.count(Message.id).label("msg_count"))
            .group_by(Message.conversation_id)
            .subquery()
        )
        stmt = (
            select(Conversation, func.coalesce(count_subq.c.msg_count, 0))
            .outerjoin(count_subq, Conversation.id == count_subq.c.conversation_id)
            .order_by(desc(Conversation.updated_at))
        )
        result = await db.execute(stmt)
        return [(row[0], int(row[1])) for row in result.all()]

    async def get(self, db: AsyncSession, conversation_id: str) -> Conversation:
        stmt = select(Conversation).where(Conversation.id == conversation_id)
        result = await db.execute(stmt)
        conv = result.scalar_one_or_none()
        if conv is None:
            raise NotFoundError(f"Conversation '{conversation_id}' not found.")
        return conv

    async def ensure_exists(self, db: AsyncSession, conversation_id: str) -> Conversation:
        stmt = select(Conversation).where(Conversation.id == conversation_id)
        result = await db.execute(stmt)
        conv = result.scalar_one_or_none()
        if conv is None:
            conv = Conversation(id=conversation_id, title="Voice Session")
            db.add(conv)
            await db.commit()
            await db.refresh(conv)
        return conv

    async def rename(self, db: AsyncSession, conversation_id: str, title: str) -> Conversation:
        conv = await self.get(db, conversation_id)
        clean_title = " ".join(title.strip().split())
        if not clean_title:
            clean_title = "New Conversation"
        conv.title = clean_title[:200]
        conv.updated_at = datetime.now(timezone.utc)
        await db.commit()
        await db.refresh(conv)
        return conv

    async def delete(self, db: AsyncSession, conversation_id: str) -> None:
        conv = await self.get(db, conversation_id)
        await db.delete(conv)
        await db.commit()

    async def get_recent_history(
        self, db: AsyncSession, conversation_id: str, limit: int = 20
    ) -> List[dict[str, str]]:
        stmt = (
            select(Message)
            .where(Message.conversation_id == conversation_id)
            .order_by(desc(Message.created_at))
            .limit(limit)
        )
        result = await db.execute(stmt)
        rows = list(reversed(result.scalars().all()))
        return [{"role": m.role, "content": m.content} for m in rows]

    async def add_message(
        self,
        db: AsyncSession,
        conversation_id: str,
        role: str,
        content: str,
        detected_emotion: str | None = None,
        effective_emotion: str | None = None,
        emotion_confidence: float | None = None,
        emotion_intensity: float | None = None,
        emotion_is_uncertain: bool = False,
        acoustic_features: dict[str, Any] | None = None,
        was_interrupted: bool = False,
        latency_ms: float | None = None,
    ) -> Message:
        conv = await self.get(db, conversation_id)
        msg = Message(
            conversation_id=conversation_id,
            role=role,
            content=content,
            detected_emotion=detected_emotion,
            effective_emotion=effective_emotion,
            emotion_confidence=emotion_confidence,
            emotion_intensity=emotion_intensity,
            emotion_is_uncertain=emotion_is_uncertain,
            acoustic_features=acoustic_features,
            was_interrupted=was_interrupted,
            latency_ms=latency_ms,
        )
        db.add(msg)

        if role == "user" and conv.title in ("New Conversation", "Voice Session"):
            conv.title = _generate_short_title(content)

        if role == "user" and effective_emotion:
            conv.last_emotion = effective_emotion
        conv.updated_at = datetime.now(timezone.utc)

        await db.commit()
        await db.refresh(msg)
        return msg
