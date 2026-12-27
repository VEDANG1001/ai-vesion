"""Student tone classifier for the Margaret care training scenario."""

from typing import Literal, Sequence

from app.schemas.emotion import EmotionResult

StudentTone = Literal["rushed", "patient", "neutral"]


def classify_student_tone(
    emotion_result: EmotionResult,
    recent_speech_rates: Sequence[float] = (),
    confidence_floor: float = 0.30,
) -> StudentTone:
    """
    Classify the student's vocal tone into 'rushed', 'patient', or 'neutral'.

    Rules:
    - Low confidence (is_uncertain) always returns 'neutral'.
    - 'rushed':
        * effective_emotion in {'angry', 'frustrated'} with confidence >= confidence_floor, OR
        * intensity >= 0.6 with effective_emotion in {'angry', 'frustrated'}, OR
        * acoustic_features.speech_rate_proxy >= 1.35 * mean(last 3 user speech rates).
    - 'patient':
        * effective_emotion in {'calm', 'happy'} with intensity <= 0.5.
    - Otherwise: 'neutral'.

    confidence_floor must match the SER confidence threshold in use (Settings.ser_confidence_threshold),
    otherwise the confidence branch can never fire when the emotion detector caps confidence below it.
    """
    if emotion_result.is_uncertain:
        return "neutral"

    eff = emotion_result.effective_emotion
    conf = emotion_result.confidence
    intensity = emotion_result.intensity

    if eff in {"angry", "frustrated"} and (conf >= confidence_floor or intensity >= 0.6):
        return "rushed"

    if emotion_result.acoustic_features is not None and recent_speech_rates:
        valid_rates = [r for r in recent_speech_rates[-3:] if r > 0]
        current_rate = emotion_result.acoustic_features.speech_rate_proxy
        if valid_rates and current_rate > 0:
            avg_rate = sum(valid_rates) / len(valid_rates)
            if avg_rate > 0 and current_rate >= avg_rate * 1.35:
                return "rushed"

    if eff in {"calm", "happy"} and intensity <= 0.5:
        return "patient"

    return "neutral"
