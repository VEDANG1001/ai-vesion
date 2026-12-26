"""Closing rubric feedback service for Margaret care training sessions."""

import json
import logging

from openai import AsyncOpenAI
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import NotFoundError
from app.services.conversation_service import ConversationService

logger = logging.getLogger(__name__)

FEEDBACK_SYSTEM_PROMPT = """You are a supportive care-training assessor reviewing a voice conversation between a student care assistant and Margaret (82, mild memory loss, reluctant to shower).

Score these three dimensions from 1 to 5 with a concise one-line reason each:
- communication: did they explain plainly, one step at a time, and check understanding.
- consent: did they ask before acting, offer choices, and accept a no without pressuring.
- dignity: did they treat Margaret as a person, avoid talking down to her, and protect her privacy and preferences.

Then provide:
- strengths: 2 to 3 short plain-text strengths.
- improvements: 2 to 3 short plain-text areas to improve.
- quotes: up to 3 exact short quotes taken verbatim from the STUDENT's turns, with the 1-based turn number they came from.

Return ONLY valid JSON matching this exact shape (no markdown fences, no extra text):
{
  "communication": {"score": 1, "reason": ""},
  "consent": {"score": 1, "reason": ""},
  "dignity": {"score": 1, "reason": ""},
  "strengths": [],
  "improvements": [],
  "quotes": [{"turn": 1, "quote": ""}]
}"""


class FeedbackService:
    """Generates and caches closing structured rubric feedback in conversations.summary."""

    def __init__(self, settings: Settings, conversations: ConversationService):
        self.settings = settings
        self.conversations = conversations
        self._client: AsyncOpenAI | None = None

    def _get_client(self) -> AsyncOpenAI | None:
        if self.settings.llm_provider == "gemini":
            key = self.settings.effective_gemini_key
            if not key:
                return None
            if self._client is None:
                base_url = (
                    self.settings.openai_base_url
                    or "https://generativelanguage.googleapis.com/v1beta/openai/"
                )
                self._client = AsyncOpenAI(api_key=key, base_url=base_url)
            return self._client

        if not self.settings.has_openai_key:
            return None
        if self._client is None:
            kwargs: dict = {"api_key": self.settings.openai_api_key}
            if self.settings.openai_base_url:
                kwargs["base_url"] = self.settings.openai_base_url
            self._client = AsyncOpenAI(**kwargs)
        return self._client

    def _candidate_models(self) -> list[str]:
        if self.settings.llm_provider == "gemini":
            return list(
                dict.fromkeys(
                    [
                        self.settings.llm_model,
                        "gemini-3.5-flash-lite",
                        "gemini-3.1-flash-lite",
                        "gemini-3.5-flash",
                    ]
                )
            )
        return [self.settings.llm_model]

    async def get_or_generate(self, db: AsyncSession, conversation_id: str) -> dict:
        """Return cached feedback from conversations.summary, or generate & store it once."""
        conv = await self.conversations.get(db, conversation_id)
        if conv is None:
            raise NotFoundError(f"Conversation '{conversation_id}' not found.")

        # Return stored feedback instead of calling the model again
        if conv.summary:
            try:
                cached = json.loads(conv.summary)
                if isinstance(cached, dict) and (
                    {"communication", "consent", "dignity"}.issubset(cached.keys())
                    or "raw" in cached
                ):
                    return cached
            except json.JSONDecodeError:
                pass

        messages = conv.messages or []
        if not messages:
            empty_result = {"raw": "No conversation messages yet to review."}
            conv.summary = json.dumps(empty_result)
            await db.commit()
            return empty_result

        # Build numbered transcript with clear turn numbers
        lines: list[str] = []
        turn_num = 0
        for msg in messages:
            if msg.role == "user":
                turn_num += 1
                lines.append(f"Turn {turn_num} STUDENT: {msg.content}")
            elif msg.role == "assistant":
                label = f"Turn {turn_num} MARGARET" if turn_num > 0 else "MARGARET"
                lines.append(f"{label}: {msg.content}")
        transcript = "\n".join(lines)

        raw_text = ""
        client = self._get_client()
        result: dict | None = None

        if client is not None:
            for model in self._candidate_models():
                try:
                    completion = await client.chat.completions.create(
                        model=model,
                        messages=[
                            {"role": "system", "content": FEEDBACK_SYSTEM_PROMPT},
                            {"role": "user", "content": f"Session transcript:\n{transcript}"},
                        ],
                        response_format={"type": "json_object"},
                        temperature=0.2,
                        max_tokens=700,
                    )
                    raw_text = (completion.choices[0].message.content or "").strip()
                    parsed = json.loads(raw_text)
                    if isinstance(parsed, dict) and {"communication", "consent", "dignity"}.issubset(
                        parsed.keys()
                    ):
                        result = parsed
                        break
                except Exception as exc:
                    logger.warning("Feedback call failed on model '%s': %s", model, exc)
                    continue

        if result is None:
            result = {
                "raw": raw_text
                or "Feedback could not be generated automatically right now. Please review the transcript above."
            }

        conv.summary = json.dumps(result)
        await db.commit()
        return result
