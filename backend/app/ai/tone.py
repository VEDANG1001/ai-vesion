"""Student tone classifier for the Margaret care training scenario."""

from typing import Literal, Sequence

from app.schemas.emotion import EmotionResult

StudentTone = Literal["rushed", "patient", "neutral"]

# The deployed image runs without the SER model (no torch, no HF token), so the detector falls
# back to the acoustic prior and confidence lands around 0.27, under any usable gate. That keeps
# effective_emotion pinned at neutral, which means tone has to be readable from prosody alone.
# Thresholds below were measured with this repo's own extractor on one sentence delivered three
# ways through the Margaret voice:
#   normal pace  speech_rate_proxy 3.15, intensity 0.48
#   fast pace    speech_rate_proxy 3.94, intensity 0.50
#   slow pace    speech_rate_proxy 2.58, intensity 0.45
FAST_RATE = 3.55
SLOW_RATE = 2.75
FAST_RATE_RATIO = 1.15
FAST_RATE_FLOOR = 2.90
REFERENCE_CEILING = 3.25
RUSHED_INTENSITY = 0.50
PATIENT_INTENSITY = 0.45
PATIENT_RATE_INTENSITY = 0.48


def classify_student_tone(
    emotion_result: EmotionResult,
    recent_speech_rates: Sequence[float] = (),
    confidence_floor: float = 0.30,
) -> StudentTone:
    """
    Classify the student's vocal tone into 'rushed', 'patient', or 'neutral'.

    Two paths, because the emotion label is not always usable.

    Model path, when the SER model is loaded and the label is trustworthy (is_uncertain false):
    - 'rushed': effective_emotion in {'angry', 'frustrated'} and
      (confidence >= confidence_floor or intensity >= RUSHED_INTENSITY).
    - 'patient': effective_emotion in {'calm', 'happy'} and intensity <= PATIENT_INTENSITY.

    Prosody path, which needs no model and runs whenever acoustic features are present:
    - 'rushed': speech_rate_proxy >= FAST_RATE, or the current rate is at least FAST_RATE_RATIO
      times the student's own recent average, while that average is itself not fast. A baseline
      built only from the student's fast turns can never be exceeded, so the absolute rate carries
      a fast talker and the ratio only catches a sudden speed-up from an unhurried pace.
    - 'patient': speech_rate_proxy <= SLOW_RATE and intensity <= PATIENT_RATE_INTENSITY.
    - otherwise 'neutral'.

    confidence_floor must match the SER confidence threshold in use
    (Settings.ser_confidence_threshold), otherwise the confidence branch can never fire when the
    emotion detector caps confidence below it.
    """
    eff = emotion_result.effective_emotion
    conf = emotion_result.confidence
    intensity = emotion_result.intensity
    features = emotion_result.acoustic_features

    if not emotion_result.is_uncertain:
        if eff in {"angry", "frustrated"} and (conf >= confidence_floor or intensity >= RUSHED_INTENSITY):
            return "rushed"
        if eff in {"calm", "happy"} and intensity <= PATIENT_INTENSITY:
            return "patient"

    if features is None:
        return "neutral"

    rate = features.speech_rate_proxy

    if rate >= FAST_RATE:
        return "rushed"

    if recent_speech_rates:
        valid = [r for r in recent_speech_rates[-3:] if r > 0]
        if valid:
            reference = sum(valid) / len(valid)
            if (
                reference <= REFERENCE_CEILING
                and rate >= reference * FAST_RATE_RATIO
                and rate >= FAST_RATE_FLOOR
            ):
                return "rushed"

    if 0 < rate <= SLOW_RATE and intensity <= PATIENT_RATE_INTENSITY:
        return "patient"

    return "neutral"
