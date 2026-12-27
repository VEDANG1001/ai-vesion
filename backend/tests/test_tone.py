"""Tone classification assertions based on pitch (Hz) and energy/intensity.

Run with: cd backend && python -m unittest discover -s tests
"""

import unittest

from app.ai.tone import classify_student_tone
from app.schemas.emotion import AcousticFeatures, EmotionResult


def _features(pitch_hz: float, rms: float = 0.05, rate: float = 3.0) -> AcousticFeatures:
    return AcousticFeatures(
        duration_seconds=4.0,
        rms_energy=rms,
        peak_intensity=min(1.0, rms * 4),
        pitch_mean_hz=pitch_hz,
        speech_rate_proxy=rate,
    )


def _acoustic_only(
    pitch_hz: float,
    rms: float = 0.05,
    intensity: float = 0.45,
    rate: float = 3.0,
) -> EmotionResult:
    """Acoustic-only result (SER model absent: uncertain, effective neutral)."""
    return EmotionResult(
        emotion="neutral",
        effective_emotion="neutral",
        confidence=0.27,
        intensity=intensity,
        is_uncertain=True,
        model_name="acoustic-prosody-analyzer",
        source="acoustic_only",
        acoustic_features=_features(pitch_hz=pitch_hz, rms=rms, rate=rate),
    )


class PitchAndEnergyToneTests(unittest.TestCase):
    """Pitch thresholds: <165 patient, 165-200 neutral, >200 rushed; speed ignored."""

    def test_low_pitch_reads_patient(self) -> None:
        result = _acoustic_only(pitch_hz=145.0, rms=0.04, intensity=0.35)
        self.assertEqual(classify_student_tone(result), "patient")

    def test_mid_pitch_reads_neutral(self) -> None:
        self.assertEqual(
            classify_student_tone(_acoustic_only(pitch_hz=165.0, rms=0.07, intensity=0.45)),
            "neutral",
        )
        self.assertEqual(
            classify_student_tone(_acoustic_only(pitch_hz=185.0, rms=0.07, intensity=0.45)),
            "neutral",
        )
        self.assertEqual(
            classify_student_tone(_acoustic_only(pitch_hz=200.0, rms=0.07, intensity=0.45)),
            "neutral",
        )

    def test_under_200hz_with_low_energy_reads_patient(self) -> None:
        # Energy 5.5 (< 6.5) with pitch 185 Hz -> patient
        result = _acoustic_only(pitch_hz=185.0, rms=0.055, intensity=0.48)
        self.assertEqual(classify_student_tone(result), "patient")

    def test_under_200hz_with_low_intensity_reads_patient(self) -> None:
        # Intensity 38% (< 40%) with pitch 190 Hz -> patient
        result = _acoustic_only(pitch_hz=190.0, rms=0.075, intensity=0.38)
        self.assertEqual(classify_student_tone(result), "patient")

    def test_high_pitch_reads_rushed(self) -> None:
        result = _acoustic_only(pitch_hz=215.0, rms=0.05, intensity=0.48)
        self.assertEqual(classify_student_tone(result), "rushed")

    def test_high_energy_reads_rushed_even_with_low_pitch(self) -> None:
        result = _acoustic_only(pitch_hz=150.0, rms=0.14, intensity=0.55)
        self.assertEqual(classify_student_tone(result), "rushed")

    def test_high_intensity_reads_rushed(self) -> None:
        result = _acoustic_only(pitch_hz=180.0, rms=0.06, intensity=0.75)
        self.assertEqual(classify_student_tone(result), "rushed")

    def test_speed_is_ignored_when_pitch_and_energy_are_calm(self) -> None:
        result = _acoustic_only(pitch_hz=150.0, rms=0.04, intensity=0.35, rate=6.5)
        self.assertEqual(classify_student_tone(result, [2.5, 2.6, 2.5]), "patient")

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
        self.assertEqual(classify_student_tone(result), "neutral")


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
