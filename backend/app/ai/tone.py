"""Student tone classifier for the Margaret care training scenario."""

from typing import Literal, Sequence

from app.schemas.emotion import EmotionResult

StudentTone = Literal["rushed", "patient", "neutral"]

# Classify student tone strictly from pitch (F0 mean in Hz):
# - 0 < pitch_mean_hz < 175    -> patient
# - 175 <= pitch_mean_hz <= 210 -> neutral
# - pitch_mean_hz > 210        -> rushed
# - no vocal pitch detected    -> neutral
PITCH_PATIENT_MAX_HZ = 175.0
PITCH_RUSHED_MIN_HZ = 210.0


def classify_student_tone(
    emotion_result: EmotionResult,
    recent_speech_rates: Sequence[float] = (),  # Kept for signature compatibility; unused.
    confidence_floor: float = 0.30,             # Kept for signature compatibility; unused.
) -> StudentTone:
    """Classify the student's vocal tone strictly by mean pitch (Hz)."""
    del recent_speech_rates, confidence_floor

    features = emotion_result.acoustic_features
    if features is None or features.pitch_mean_hz <= 0:
        return "neutral"

    pitch = features.pitch_mean_hz

    if pitch > PITCH_RUSHED_MIN_HZ:
        return "rushed"
    if pitch < PITCH_PATIENT_MAX_HZ:
        return "patient"
    return "neutral"
