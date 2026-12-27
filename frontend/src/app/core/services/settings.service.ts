import { Injectable, signal } from '@angular/core';
import { PERSONA_DEFAULT_VOICES } from '../config/persona.config';
import { DEFAULT_SETTINGS, MoodAISettings } from '../models/settings.model';

const STORAGE_KEY = 'moodai_settings_v4';
const PERSONA_DEFAULT_MIGRATION_KEY = 'moodai_persona_default_v1';

@Injectable({ providedIn: 'root' })
export class SettingsService {
  readonly settings = signal<MoodAISettings>(this.load());

  private load(): MoodAISettings {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const stored: MoodAISettings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
        // One-time migration: a visitor who saved settings before Margaret became the default
        // lands in the Margaret scenario once. From then on their own choice sticks.
        if (!localStorage.getItem(PERSONA_DEFAULT_MIGRATION_KEY)) {
          stored.persona = DEFAULT_SETTINGS.persona;
          if (PERSONA_DEFAULT_VOICES.has(stored.ttsVoice)) {
            stored.ttsVoice = DEFAULT_SETTINGS.ttsVoice;
          }
          localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
        }
        localStorage.setItem(PERSONA_DEFAULT_MIGRATION_KEY, '1');
        return stored;
      }
      localStorage.setItem(PERSONA_DEFAULT_MIGRATION_KEY, '1');
    } catch {
      // Ignore storage errors
    }
    return { ...DEFAULT_SETTINGS };
  }

  update(patch: Partial<MoodAISettings>): void {
    const next = { ...this.settings(), ...patch };
    this.settings.set(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }

  reset(): void {
    this.settings.set({ ...DEFAULT_SETTINGS });
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
}
