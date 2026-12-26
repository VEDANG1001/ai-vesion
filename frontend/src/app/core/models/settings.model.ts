export type PersonaMode = 'assistant' | 'companion' | 'margaret';

export interface MoodAISettings {
  persona: PersonaMode;
  continuousMode: boolean;
  autoPlayVoice: boolean;
  bargeInEnabled: boolean;
  vadThreshold: number;       // Client-side RMS speech threshold
  silenceTimeoutMs: number;   // Silence duration to auto-finish utterance
  ttsProvider: 'edge' | 'openai' | 'elevenlabs' | 'cartesia';
  ttsVoice: string;
  showEmotionIndicator: boolean;
  showAcousticDetails: boolean;
}

export const DEFAULT_SETTINGS: MoodAISettings = {
  persona: 'assistant',
  continuousMode: true,
  autoPlayVoice: true,
  bargeInEnabled: true,
  vadThreshold: 0.032,
  silenceTimeoutMs: 850,
  ttsProvider: 'edge',
  ttsVoice: 'en-US-AvaMultilingualNeural',
  showEmotionIndicator: true,
  showAcousticDetails: false,
};
