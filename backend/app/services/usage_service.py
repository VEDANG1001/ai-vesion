"""Per-conversation token usage accounting, USD cost calculation, and local budget."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.models.conversation import Conversation
from app.schemas.usage import UsageReport


def compute_usage_dict(
    input_tokens: int,
    output_tokens: int,
    settings: Settings | None = None,
) -> dict:
    """Compute token totals, USD costs (rounded to 6 dp), and local session budget."""
    cfg = settings or get_settings()
    in_tok = max(0, int(input_tokens or 0))
    out_tok = max(0, int(output_tokens or 0))
    total_tok = in_tok + out_tok

    input_cost = round((in_tok / 1_000_000) * cfg.gemini_input_rate_per_mtok, 6)
    output_cost = round((out_tok / 1_000_000) * cfg.gemini_output_rate_per_mtok, 6)
    total_cost = round(input_cost + output_cost, 6)

    budget = max(0, int(cfg.session_token_budget))
    remaining = max(0, budget - total_tok)

    return {
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "total_tokens": total_tok,
        "input_cost_usd": input_cost,
        "output_cost_usd": output_cost,
        "total_cost_usd": total_cost,
        "budget_tokens": budget,
        "remaining_tokens": remaining,
    }


async def increment_conversation_usage(
    db: AsyncSession,
    conversation_id: str,
    usage: UsageReport,
    settings: Settings | None = None,
) -> dict:
    """
    Atomically increment conversation token counters using a single SQL UPDATE
    (no read-modify-write race between concurrent turns), then return updated usage dict.
    """
    in_delta = max(0, int(usage.input_tokens or 0))
    out_delta = max(0, int(usage.output_tokens or 0))

    if in_delta > 0 or out_delta > 0:
        stmt = (
            update(Conversation)
            .where(Conversation.id == conversation_id)
            .values(
                input_tokens=Conversation.input_tokens + in_delta,
                output_tokens=Conversation.output_tokens + out_delta,
            )
        )
        await db.execute(stmt)
        await db.commit()

    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        return compute_usage_dict(0, 0, settings)
    await db.refresh(conv)
    return compute_usage_dict(conv.input_tokens, conv.output_tokens, settings)
