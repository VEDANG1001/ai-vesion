"""Async streaming LLM service using OpenAI or any OpenAI-compatible API."""

import logging
from collections.abc import AsyncIterator, Sequence

from openai import AsyncOpenAI

from app.ai.prompts import build_system_messages
from app.core.config import Settings
from app.core.exceptions import ConfigurationError, ProviderError
from app.schemas.emotion import EmotionLabel

logger = logging.getLogger(__name__)


class LLMService:
    """Generates emotion-aware conversational responses with token streaming."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self._client: AsyncOpenAI | None = None

    def _get_client(self) -> AsyncOpenAI:
        if self.settings.llm_provider == "gemini":
            gemini_key = self.settings.effective_gemini_key
            if not gemini_key:
                raise ConfigurationError(
                    "GEMINI_API_KEY is not configured. Add your free Google Gemini key in backend/.env.",
                    code="llm_missing_api_key",
                )
            if self._client is None:
                base_url = (
                    self.settings.openai_base_url
                    or "https://generativelanguage.googleapis.com/v1beta/openai/"
                )
                self._client = AsyncOpenAI(api_key=gemini_key, base_url=base_url)
            return self._client

        if not self.settings.has_openai_key:
            raise ConfigurationError(
                "OPENAI_API_KEY is not configured. Set OPENAI_API_KEY or switch LLM_PROVIDER=gemini in backend/.env.",
                code="llm_missing_api_key",
            )
        if self._client is None:
            kwargs: dict = {"api_key": self.settings.openai_api_key}
            if self.settings.openai_base_url:
                kwargs["base_url"] = self.settings.openai_base_url
            self._client = AsyncOpenAI(**kwargs)
        return self._client

    def _build_messages(
        self,
        user_message: str,
        history: Sequence[dict[str, str]],
        detected_emotion: EmotionLabel,
        effective_emotion: EmotionLabel,
        confidence: float,
        intensity: float,
        is_uncertain: bool,
        personal_memories: Sequence[str] = (),
        persona: str = "assistant",
        tone: str | None = None,
        escalated: bool = False,
        trainer_contact: str = "",
    ) -> list[dict[str, str]]:
        messages = build_system_messages(
            detected_emotion=detected_emotion,
            effective_emotion=effective_emotion,
            confidence=confidence,
            intensity=intensity,
            is_uncertain=is_uncertain,
            personal_memories=personal_memories,
            persona=persona,
            tone=tone,
            escalated=escalated,
            trainer_contact=trainer_contact,
        )
        for item in history[-self.settings.conversation_context_limit :]:
            role = item.get("role", "user")
            content = (item.get("content") or "").strip()
            if role in ("user", "assistant") and content:
                messages.append({"role": role, "content": content})
        messages.append({"role": "user", "content": user_message})
        return messages

    def _candidate_models(self) -> list[str]:
        primary = self.settings.llm_model
        if self.settings.llm_provider == "gemini":
            return list(
                dict.fromkeys(
                    [
                        primary,
                        "gemini-3.5-flash-lite",
                        "gemini-3.1-flash-lite",
                        "gemini-3.5-flash",
                        "gemini-flash-lite-latest",
                    ]
                )
            )
        return [primary]

    @staticmethod
    def _is_retryable_quota_error(exc: Exception) -> bool:
        status_code = getattr(exc, "status_code", None)
        if status_code in (429, 503, 404):
            return True
        msg = str(exc).lower()
        return "429" in msg or "quota" in msg or "resource_exhausted" in msg or "503" in msg

    async def generate(
        self,
        user_message: str,
        history: Sequence[dict[str, str]],
        detected_emotion: EmotionLabel = "neutral",
        effective_emotion: EmotionLabel = "neutral",
        confidence: float = 0.0,
        intensity: float = 0.0,
        is_uncertain: bool = True,
        personal_memories: Sequence[str] = (),
        persona: str = "assistant",
        tone: str | None = None,
        escalated: bool = False,
        trainer_contact: str = "",
    ) -> str:
        """Generate a complete emotion-aware response with automatic Gemini quota fallback."""
        client = self._get_client()
        messages = self._build_messages(
            user_message=user_message,
            history=history,
            detected_emotion=detected_emotion,
            effective_emotion=effective_emotion,
            confidence=confidence,
            intensity=intensity,
            is_uncertain=is_uncertain,
            personal_memories=personal_memories,
            persona=persona,
            tone=tone,
            escalated=escalated,
            trainer_contact=trainer_contact,
        )
        last_exc: Exception | None = None
        for model in self._candidate_models():
            try:
                completion = await client.chat.completions.create(
                    model=model,
                    messages=messages,  # type: ignore[arg-type]
                    temperature=self.settings.llm_temperature,
                    max_tokens=self.settings.llm_max_tokens,
                )
                return (completion.choices[0].message.content or "").strip()
            except Exception as exc:
                last_exc = exc
                if self._is_retryable_quota_error(exc) and self.settings.llm_provider == "gemini":
                    logger.warning("Gemini LLM model '%s' hit %s; trying fallback.", model, exc)
                    continue
                logger.exception("LLM generation failed.")
                raise ProviderError(
                    f"LLM provider error: {exc}",
                    code="llm_provider_error",
                ) from exc

        if last_exc and self._is_retryable_quota_error(last_exc):
            raise ProviderError(
                "Free Gemini quota is temporarily full. Please wait a minute and try again.",
                code="llm_quota_exceeded",
                status_code=429,
            )
        raise ProviderError(f"LLM provider error: {last_exc}", code="llm_provider_error")

    async def stream(
        self,
        user_message: str,
        history: Sequence[dict[str, str]],
        detected_emotion: EmotionLabel = "neutral",
        effective_emotion: EmotionLabel = "neutral",
        confidence: float = 0.0,
        intensity: float = 0.0,
        is_uncertain: bool = True,
        personal_memories: Sequence[str] = (),
        persona: str = "assistant",
        tone: str | None = None,
        escalated: bool = False,
        trainer_contact: str = "",
    ) -> AsyncIterator[str]:
        """Yield LLM response text deltas in real time with automatic Gemini quota fallback."""
        client = self._get_client()
        messages = self._build_messages(
            user_message=user_message,
            history=history,
            detected_emotion=detected_emotion,
            effective_emotion=effective_emotion,
            confidence=confidence,
            intensity=intensity,
            is_uncertain=is_uncertain,
            personal_memories=personal_memories,
            persona=persona,
            tone=tone,
            escalated=escalated,
            trainer_contact=trainer_contact,
        )
        last_exc: Exception | None = None
        for model in self._candidate_models():
            yielded_any = False
            try:
                stream = await client.chat.completions.create(
                    model=model,
                    messages=messages,  # type: ignore[arg-type]
                    temperature=self.settings.llm_temperature,
                    max_tokens=self.settings.llm_max_tokens,
                    stream=True,
                    stream_options={"include_usage": True},
                )
                async for chunk in stream:
                    usage = getattr(chunk, "usage", None)
                    if usage is not None:
                        logger.info(
                            "LLM usage (model=%s, persona=%s): prompt_tokens=%s completion_tokens=%s total_tokens=%s",
                            model,
                            persona,
                            getattr(usage, "prompt_tokens", None),
                            getattr(usage, "completion_tokens", None),
                            getattr(usage, "total_tokens", None),
                        )
                    if not chunk.choices:
                        continue
                    delta = chunk.choices[0].delta
                    if delta and delta.content:
                        yielded_any = True
                        yield delta.content
                return
            except Exception as exc:
                last_exc = exc
                if (
                    not yielded_any
                    and self._is_retryable_quota_error(exc)
                    and self.settings.llm_provider == "gemini"
                ):
                    logger.warning("Gemini stream model '%s' hit %s; trying fallback.", model, exc)
                    continue
                logger.exception("LLM streaming failed.")
                raise ProviderError(
                    f"LLM streaming error: {exc}",
                    code="llm_provider_error",
                ) from exc

        if last_exc and self._is_retryable_quota_error(last_exc):
            raise ProviderError(
                "Free Gemini quota is temporarily full. Please wait a minute and try again.",
                code="llm_quota_exceeded",
                status_code=429,
            )
        raise ProviderError(f"LLM streaming error: {last_exc}", code="llm_provider_error")
