import { PersonaMode } from '../models/settings.model';

export interface PersonaConfig {
  id: PersonaMode;
  label: string;
  pillLabel: string;
  description: string;
  defaultVoice: string;
}

export const PERSONA_ORDER: PersonaMode[] = ['assistant', 'companion', 'margaret'];

export const PERSONA_CONFIG: Record<PersonaMode, PersonaConfig> = {
  assistant: {
    id: 'assistant',
    label: 'MoodAI Standard',
    pillLabel: 'Standard',
    description: 'Fast, direct, emotion-aware conversational assistant.',
    defaultVoice: 'en-US-AvaMultilingualNeural',
  },
  companion: {
    id: 'companion',
    label: 'Caring Companion',
    pillLabel: 'Caring Mode',
    description: 'Warm, calm, respectful young-adult tone with slower, clearer speech.',
    defaultVoice: 'en-US-AvaMultilingualNeural',
  },
  margaret: {
    id: 'margaret',
    label: 'Margaret (Care Scenario)',
    pillLabel: 'Margaret',
    description: 'Training scenario: Margaret, 82, mild memory loss, reluctant to shower.',
    defaultVoice: 'en-IN-NeerjaExpressiveNeural',
  },
};

export const PERSONA_DEFAULT_VOICES = new Set<string>(
  Object.values(PERSONA_CONFIG).map((p) => p.defaultVoice)
);
