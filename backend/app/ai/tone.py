"""Student tone classifier for the Margaret care training scenario."""

from typing import Literal, Sequence

from app.schemas.emotion import EmotionResult

StudentTone = Literal["rushed", "patient", "neutral"]

# Pitch (F0 mean in Hz) and vocal energy/intensity thresholds — independent of speaking speed.
# - pitch_mean_hz < 165  -> patient (calm, lower vocal tone)
# - pitch_mean_hz <= 200 and (rms_energy < 0.065 [Energy 6.5] or intensity < 0.40 [40%]) -> patient
# - 165 <= pitch <= 200  -> neutral (natural conversational tone)
# - pitch_mean_hz > 200  -> rushed  (raised, tenser vocal tone)
PITCH_PATIENT_MAX_HZ = 165.0
PITCH_RUSHED_MIN_HZ = 200.0
POLITE_MAX_RMS_ENERGY = 0.065  # Shown as "Energy 6.5" in UI (rms_energy * 100)
POLITE_MAX_INTENSITY = 0.40    # Shown as "Intensity 40%" in UI
HIGH_RMS_ENERGY = 0.11
HIGH_INTENSITY = 0.70
RUSHED_INTENSITY = 0.50
PATIENT_INTENSITY = 0.45


def classify_student_tone(
    emotion_result: EmotionResult,
    recent_speech_rates: Sequence[float] = (),  # Kept for signature compatibility; unused.
    confidence_floor: float = 0.30,
) -> StudentTone:
    """
    Classify the student's vocal tone into 'rushed', 'patient', or 'neutral'
    using vocal pitch (Hz) and energy/intensity rather than speaking speed.

    Model path (when SER label is trustworthy, i.e. is_uncertain is False):
    - 'rushed': effective_emotion in {'angry', 'frustrated'} and
      (confidence >= confidence_floor or intensity >= RUSHED_INTENSITY).
    - 'patient': effective_emotion in {'calm', 'happy'} and intensity <= PATIENT_INTENSITY.

    Acoustic pitch & energy path (runs whenever acoustic features are present):
    - 'rushed': pitch_mean_hz > 200 Hz, OR high vocal energy/intensity
      (rms_energy >= 0.11 or intensity >= 0.70).
    - 'patient': 0 < pitch_mean_hz < 165 Hz (and energy/intensity is not high).
    - 'neutral': 165 Hz <= pitch_mean_hz <= 200 Hz, or no vocal signal.
    """
    del recent_speech_rates  # Explicitly ignore speaking speed.

    eff = emotion_result.effective_emotion
    conf = emotion_result.confidence
    intensity = emotion_result.intensity
    features = emotion_result.acoustic_features

    if not emotion_result.is_uncertain:
        if eff in {"angry", "frustrated"} and (
            conf >= confidence_floor or intensity >= RUSHED_INTENSITY
        ):
            return "rushed"
        if eff in {"calm", "happy"} and intensity <= PATIENT_INTENSITY:
            return "patient"

    if features is None:
        return "neutral"

    pitch = features.pitch_mean_hz
    rms = features.rms_energy

    # High vocal energy or intensity reads as rushed/forceful regardless of speed
    if rms >= HIGH_RMS_ENERGY or intensity >= HIGH_INTENSITY:
        return "rushed"

    if pitch > PITCH_RUSHED_MIN_HZ:
        return "rushed"

    if 0 < pitch < PITCH_PATIENT_MAX_HZ:
        return "patient"

    if pitch <= PITCH_RUSHED_MIN_HZ and (
        rms < POLITE_MAX_RMS_ENERGY or intensity < POLITE_MAX_INTENSITY
    ):
        return "patient"

    # 165 <= pitch <= 200 Hz with normal energy/intensity (or pitch unavailable) -> neutral
    return "neutral"
