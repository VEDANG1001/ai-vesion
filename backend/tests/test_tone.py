"""Tone classification assertions for the Margaret scenario.

Run with: cd backend && python -m unittest discover -s tests
"""

import unittest

from app.ai.tone import classify_student_tone
from app.schemas.emotion import AcousticFeatures, EmotionResult


def _features(rate: float, rms: float = 0.086) -> AcousticFeatures:
    return AcousticFeatures(
        duration_seconds=6.0,
        rms_energy=rms,
        peak_intensity=rms * 4,
        speech_rate_proxy=rate,
    )


def _acoustic_only(rate: float, intensity: float) -> EmotionResult:
    """What the detector returns when the SER model is absent: uncertain, effective neutral."""
    return EmotionResult(
        emotion="neutral",
        effective_emotion="neutral",
        confidence=0.271,
        intensity=intensity,
        is_uncertain=True,
        model_name="acoustic-prosody-analyzer",
        source="acoustic_only",
        acoustic_features=_features(rate),
    )


class AcousticToneTests(unittest.TestCase):
    """Measured prosody: normal pace 3.15, fast 3.94, slow 2.58."""

    def test_fast_delivery_reads_rushed(self) -> None:
        result = _acoustic_only(rate=3.94, intensity=0.50)
        self.assertEqual(classify_student_tone(result, [], 0.30), "rushed")

    def test_normal_delivery_reads_neutral(self) -> None:
        result = _acoustic_only(rate=3.15, intensity=0.481)
        self.assertEqual(classify_student_tone(result, [], 0.30), "neutral")

    def test_slow_delivery_reads_patient(self) -> None:
        result = _acoustic_only(rate=2.58, intensity=0.450)
        self.assertEqual(classify_student_tone(result, [], 0.30), "patient")

    def test_fast_talker_stays_rushed_across_turns(self) -> None:
        """A baseline of fast turns must not stop the absolute rate from firing."""
        result = _acoustic_only(rate=3.94, intensity=0.50)
        self.assertEqual(classify_student_tone(result, [3.94, 3.94, 3.94], 0.30), "rushed")

    def test_speed_up_from_slow_pace_reads_rushed(self) -> None:
        result = _acoustic_only(rate=3.40, intensity=0.47)
        self.assertEqual(classify_student_tone(result, [2.85, 2.90, 2.88], 0.30), "rushed")

    def test_text_turn_without_audio_reads_neutral(self) -> None:
        result = EmotionResult(
            emotion="neutral",
            effective_emotion="neutral",
            confidence=0.0,
            intensity=0.0,
            is_uncertain=True,
            model_name="text-input",
            source="acoustic_only",
        )
        self.assertEqual(classify_student_tone(result, [], 0.30), "neutral")


class ModelBackedToneTests(unittest.TestCase):
    """When the SER model is loaded the label is usable and the confidence floor applies."""

    def test_angry_above_floor_reads_rushed(self) -> None:
        result = EmotionResult(
            emotion="angry",
            effective_emotion="angry",
            confidence=0.35,
            intensity=0.3,
            is_uncertain=False,
            model_name="ser",
            source="huggingface_local",
        )
        self.assertEqual(classify_student_tone(result, [], 0.30), "rushed")
        self.assertEqual(classify_student_tone(result, [], 0.45), "neutral")

    def test_calm_low_intensity_reads_patient(self) -> None:
        result = EmotionResult(
            emotion="calm",
            effective_emotion="calm",
            confidence=0.60,
            intensity=0.3,
            is_uncertain=False,
            model_name="ser",
            source="huggingface_local",
        )
        self.assertEqual(classify_student_tone(result, [], 0.30), "patient")


if __name__ == "__main__":
    unittest.main()
