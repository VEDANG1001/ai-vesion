"""Tone classification assertions based strictly on pitch (Hz).

Run with: cd backend && python -m unittest discover -s tests
"""

import unittest

from app.ai.tone import classify_student_tone
from app.schemas.emotion import AcousticFeatures, EmotionResult


def _result(
    pitch_hz: float,
    emotion: str = "neutral",
    rms: float = 0.05,
    intensity: float = 0.45,
    rate: float = 3.0,
    is_uncertain: bool = True,
) -> EmotionResult:
    return EmotionResult(
        emotion=emotion,            # type: ignore[arg-type]
        effective_emotion=emotion,  # type: ignore[arg-type]
        confidence=0.80 if not is_uncertain else 0.27,
        intensity=intensity,
        is_uncertain=is_uncertain,
        model_name="acoustic-prosody-analyzer",
        source="acoustic_only",
        acoustic_features=AcousticFeatures(
            duration_seconds=4.0,
            rms_energy=rms,
            peak_intensity=min(1.0, rms * 4),
            pitch_mean_hz=pitch_hz,
            speech_rate_proxy=rate,
        ),
    )


class PitchOnlyToneTests(unittest.TestCase):
    """Pitch thresholds: <170 patient, 170-210 neutral, >210 rushed."""

    def test_below_170_reads_patient(self) -> None:
        self.assertEqual(classify_student_tone(_result(pitch_hz=140.0)), "patient")
        self.assertEqual(classify_student_tone(_result(pitch_hz=169.9)), "patient")

    def test_between_170_and_210_reads_neutral(self) -> None:
        self.assertEqual(classify_student_tone(_result(pitch_hz=170.0)), "neutral")
        self.assertEqual(classify_student_tone(_result(pitch_hz=190.0)), "neutral")
        self.assertEqual(classify_student_tone(_result(pitch_hz=210.0)), "neutral")

    def test_above_210_reads_rushed(self) -> None:
        self.assertEqual(classify_student_tone(_result(pitch_hz=210.1)), "rushed")
        self.assertEqual(classify_student_tone(_result(pitch_hz=245.0)), "rushed")

    def test_other_parameters_are_ignored(self) -> None:
        # High speed, high energy, high intensity, angry label — pitch < 170 still wins.
        low = _result(pitch_hz=155.0, emotion="angry", rms=0.20, intensity=0.95, rate=7.0, is_uncertain=False)
        self.assertEqual(classify_student_tone(low, [2.0, 2.0, 2.0], 0.10), "patient")

        # Calm label, low energy, slow speed — pitch > 210 still wins.
        high = _result(pitch_hz=225.0, emotion="calm", rms=0.01, intensity=0.10, rate=1.5, is_uncertain=False)
        self.assertEqual(classify_student_tone(high), "rushed")

    def test_missing_or_zero_pitch_reads_neutral(self) -> None:
        self.assertEqual(classify_student_tone(_result(pitch_hz=0.0)), "neutral")
        text_only = EmotionResult(
            emotion="neutral",
            effective_emotion="neutral",
            confidence=0.0,
            intensity=0.0,
            is_uncertain=True,
            model_name="text-input",
            source="acoustic_only",
        )
        self.assertEqual(classify_student_tone(text_only), "neutral")


if __name__ == "__main__":
    unittest.main()
