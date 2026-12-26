"""Real-distress detection for stepping out of character in training mode."""

import re
from dataclasses import dataclass, field
from typing import Sequence

from app.schemas.emotion import EmotionResult

_EXPLICIT_DISTRESS_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "self_harm",
        re.compile(
            r"\b(kill myself|hurt myself|end my life|want to die|suicide|self[- ]harm|don'?t want to live)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "abuse",
        re.compile(
            r"\b(being abused|he hits me|she hits me|they hit me|hurting me|abusing me|unsafe at home)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "overwhelmed",
        re.compile(
            r"\b(can'?t do this any ?more|cannot do this any ?more|i give up|want to give up|"
            r"i'?m really not okay|i am really not okay|i'?m not okay|i am not okay|"
            r"completely overwhelmed|so overwhelmed|breaking down|panic attack|can'?t cope|cannot cope)\b",
            re.IGNORECASE,
        ),
    ),
]

_SINGLE_STRONG_DISTRESS_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "possible_distress",
        re.compile(r"\b(stressed out|exhausted|so tired of this|crying|scared|hopeless)\b", re.IGNORECASE),
    ),
]


@dataclass
class DistressAssessment:
    """Result of evaluating whether the student sounds genuinely distressed."""

    level: int = 0  # 0 = none, 1 = log only, 2 = break character & escalate
    reasons: list[str] = field(default_factory=list)


def assess_distress(
    text: str,
    emotion_result: EmotionResult,
    recent_emotions: Sequence[tuple[str, float, float]] = (),
) -> DistressAssessment:
    """
    Assess real student distress (not acting) during the Margaret simulation.

    `recent_emotions` holds previous user turns as (effective_emotion, intensity, confidence).
    """
    reasons: list[str] = []
    level = 0
    clean_text = (text or "").strip()

    # Explicit level-2 transcript signals
    for label, pattern in _EXPLICIT_DISTRESS_PATTERNS:
        if pattern.search(clean_text):
            level = 2
            reasons.append(f"explicit_{label}")

    # Two consecutive turns with sad/anxious, intensity >= 0.7, confidence >= 0.5
    is_current_strong_sad_anxious = (
        emotion_result.effective_emotion in {"sad", "anxious"}
        and emotion_result.intensity >= 0.7
        and emotion_result.confidence >= 0.5
    )
    if is_current_strong_sad_anxious:
        if recent_emotions:
            prev_em, prev_int, prev_conf = recent_emotions[-1]
            if prev_em in {"sad", "anxious"} and prev_int >= 0.7 and prev_conf >= 0.5:
                level = 2
                reasons.append("consecutive_high_distress_vocal_emotion")
            else:
                if level < 1:
                    level = 1
                reasons.append(f"single_strong_{emotion_result.effective_emotion}_voice")
        else:
            if level < 1:
                level = 1
            reasons.append(f"single_strong_{emotion_result.effective_emotion}_voice")

    # Single mild/strong verbal signal (level 1 log only unless already level 2)
    if level < 2:
        for label, pattern in _SINGLE_STRONG_DISTRESS_PATTERNS:
            if pattern.search(clean_text):
                if level < 1:
                    level = 1
                reasons.append(label)

    return DistressAssessment(level=level, reasons=reasons)
