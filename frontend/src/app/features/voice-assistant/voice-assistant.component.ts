import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { getEmotionTheme } from '../../core/config/emotion-theme.config';
import {
  PERSONA_CONFIG,
  PERSONA_DEFAULT_VOICES,
  PERSONA_ORDER,
} from '../../core/config/persona.config';
import { environment } from '../../../environments/environment';
import { ConversationSummary, Message } from '../../core/models/conversation.model';
import { EmotionResult } from '../../core/models/emotion.model';
import { Usage } from '../../core/models/usage.model';
import { ProviderStatus, VoiceUIState } from '../../core/models/voice-state.model';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { SettingsService } from '../../core/services/settings.service';
import { WebSocketService } from '../../core/services/websocket.service';
import { AiOrbComponent } from '../../shared/components/ai-orb/ai-orb.component';
import { AudioWaveformComponent } from '../../shared/components/audio-waveform/audio-waveform.component';
import { MoodBadgeComponent } from '../../shared/components/mood-badge/mood-badge.component';
import { StatusPillComponent } from '../../shared/components/status-pill/status-pill.component';
import { AudioCaptureService } from '../../shared/services/audio-capture.service';
import { AudioPlayerService } from '../../shared/services/audio-player.service';
import { SafeMarkdownPipe } from '../../shared/pipes/safe-markdown.pipe';
import { ConversationSidebarComponent } from '../conversations/conversation-sidebar.component';
import { SettingsPanelComponent } from '../settings/settings-panel.component';

@Component({
  selector: 'app-voice-assistant',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    AiOrbComponent,
    AudioWaveformComponent,
    MoodBadgeComponent,
    StatusPillComponent,
    ConversationSidebarComponent,
    SettingsPanelComponent,
    SafeMarkdownPipe,
  ],
  templateUrl: './voice-assistant.component.html',
  styleUrl: './voice-assistant.component.scss',
})
export class VoiceAssistantComponent implements OnInit, OnDestroy {
  @ViewChild('transcriptScroll') transcriptScroll?: ElementRef<HTMLDivElement>;
  @ViewChild('usageChipBtn') usageChipBtn?: ElementRef<HTMLButtonElement>;

  private readonly api = inject(ApiService);
  private readonly ws = inject(WebSocketService);
  private readonly capture = inject(AudioCaptureService);
  private readonly player = inject(AudioPlayerService);
  private readonly settingsService = inject(SettingsService);
  readonly notify = inject(NotificationService);

  private readonly subs = new Subscription();

  readonly settings = this.settingsService.settings;
  readonly conversations = signal<ConversationSummary[]>([]);
  readonly conversationsLoading = signal<boolean>(true);
  readonly activeConversationId = signal<string | null>(null);
  readonly messages = signal<Message[]>([]);
  readonly uiState = signal<VoiceUIState>('idle');
  readonly latestEmotion = signal<EmotionResult | null>(null);
  readonly lastTone = signal<string | null>(null);
  readonly personaAck = signal<string | null>(null);
  readonly escalation = signal<{ level: number; reasons: string[] } | null>(null);
  readonly feedbackLoading = signal<boolean>(false);
  readonly feedbackResult = signal<any | null>(null);
  readonly feedbackOpen = signal<boolean>(false);
  readonly usage = signal<Usage | null>(null);
  readonly usagePopoverOpen = signal<boolean>(false);

  readonly usageLabel = computed(() => {
    const u = this.usage();
    if (!u) return '— tokens';
    const n = u.total_tokens;
    if (n < 1000) return `${n} tokens`;
    if (n < 10000) return `${(n / 1000).toFixed(1)}k tokens`;
    return `${Math.round(n / 1000)}k tokens`;
  });

  readonly usageTooltip = computed(() => {
    const u = this.usage();
    if (!u) return 'Token usage unavailable';
    return `${u.total_tokens.toLocaleString()} tokens (${u.input_tokens.toLocaleString()} in / ${u.output_tokens.toLocaleString()} out)`;
  });

  readonly trainerName = environment.trainerName;
  readonly trainerContact = environment.trainerContact;
  readonly personaConfig = PERSONA_CONFIG;

  readonly liveTranscript = signal<string>('');
  readonly streamingResponse = signal<string>('');
  readonly providerStatus = signal<ProviderStatus | null>(null);
  readonly errorBanner = signal<string | null>(null);

  readonly sidebarOpen = signal(false);
  readonly settingsOpen = signal(false);
  readonly showTranscriptDrawer = signal(true);
  readonly typedInput = signal('');

  readonly micActive = this.capture.micActive;
  readonly micMuted = this.capture.muted;
  readonly speakerMuted = this.player.muted;
  readonly autoplayBlocked = this.player.autoplayBlocked;
  readonly wsStatus = this.ws.status;
  readonly wsConnected = this.ws.connected;

  private creatingConversation = false;

  readonly activeLevel = computed(() =>
    this.uiState() === 'speaking' ? this.player.outputLevel() : this.capture.level()
  );

  readonly activeEmotion = computed(() => this.latestEmotion()?.effective_emotion ?? 'neutral');

  readonly isBusy = computed(() =>
    ['processing', 'detecting_emotion', 'thinking', 'speaking'].includes(this.uiState())
  );

  constructor() {
    // Dynamically update global CSS emotion tokens as user mood shifts
    effect(() => {
      const theme = getEmotionTheme(this.activeEmotion());
      const root = document.documentElement;
      root.style.setProperty('--emotion-primary', theme.primary);
      root.style.setProperty('--emotion-secondary', theme.secondary);
      root.style.setProperty('--emotion-glow', theme.glow);
    });

    // Reflect active TTS playback state smoothly & enable stricter noise-proof barge-in VAD
    effect(() => {
      const speaking = this.player.speaking();
      const busy = this.isBusy();
      this.capture.setAiSpeaking(speaking || busy);
      if (speaking && this.uiState() !== 'listening') {
        this.uiState.set('speaking');
      } else if (!speaking && this.uiState() === 'speaking') {
        this.uiState.set(this.micActive() && !this.micMuted() ? 'listening' : 'idle');
      }
    });
  }

  ngOnInit(): void {
    this.applyAudioSettings();
    this.loadHealth();
    this.loadConversations(true);

    // WebSocket event stream
    this.subs.add(
      this.ws.events$.subscribe((evt) => this.handleWsEvent(evt))
    );

    // Client VAD speech start -> barge-in only when enabled & confirmed sustained speech
    this.subs.add(
      this.capture.speechStart$.subscribe(() => {
        const aiActive = this.player.speaking() || this.isBusy();
        if (aiActive && !this.settings().bargeInEnabled) {
          return;
        }
        if (aiActive && this.settings().bargeInEnabled) {
          this.stopAIResponse(false);
        }
        this.uiState.set('listening');
        this.errorBanner.set(null);
      })
    );

    // Client VAD completed an utterance -> create draft conversation lazily if needed, then send WAV
    this.subs.add(
      this.capture.utteranceReady$.subscribe(async (utt) => {
        if (!this.settings().continuousMode && this.micActive()) {
          return;
        }
        const convId = await this.ensureConversationReady();
        if (!convId) {
          return;
        }
        const sent = this.ws.sendAudioUtterance(utt.wavBase64, 'audio/wav');
        if (!sent) {
          this.errorBanner.set('Voice connection is reconnecting. Please try again.');
          this.uiState.set('error');
        }
      })
    );

    this.subs.add(
      this.capture.error$.subscribe((msg) => {
        this.notify.show(msg, 'error');
        this.errorBanner.set(msg);
        this.uiState.set('error');
      })
    );
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    this.capture.stop();
    this.player.stopAll();
    this.ws.disconnect();
  }

  applyAudioSettings(): void {
    const s = this.settings();
    this.capture.configure(s.vadThreshold, s.silenceTimeoutMs);
    this.ws.sendConfig(s.ttsProvider, s.ttsVoice, s.persona);
  }

  togglePersona(): void {
    const current = this.settings().persona;
    const idx = PERSONA_ORDER.indexOf(current);
    const next = PERSONA_ORDER[(idx + 1) % PERSONA_ORDER.length];
    const nextConfig = PERSONA_CONFIG[next];
    const currentVoice = this.settings().ttsVoice;

    // Update voice to the mode's default only if the current voice is one of the mode defaults
    const patch: any = { persona: next };
    if (PERSONA_DEFAULT_VOICES.has(currentVoice)) {
      patch.ttsVoice = nextConfig.defaultVoice;
    }

    this.settingsService.update(patch);
    if (next !== 'margaret') {
      this.escalation.set(null);
      this.lastTone.set(null);
    }
    this.applyAudioSettings();
    // Start a fresh conversation so the new persona never inherits earlier turns as context.
    this.startLocalDraft();
    this.notify.show(`Switched to ${nextConfig.label}.`, 'info', 3000);
  }

  resetMargaretSession(): void {
    this.stopAIResponse(false);
    this.escalation.set(null);
    this.lastTone.set(null);
    this.feedbackResult.set(null);
    this.feedbackOpen.set(false);
    this.startLocalDraft();
    this.notify.show('Margaret session reset.', 'info', 2500);
  }

  stopSimulation(): void {
    this.stopAIResponse(false);
    this.escalation.set(null);
    this.lastTone.set(null);
    this.feedbackResult.set(null);
    this.feedbackOpen.set(false);
    this.settingsService.update({
      persona: 'assistant',
      ttsVoice: PERSONA_CONFIG.assistant.defaultVoice,
    });
    this.startLocalDraft();
    this.notify.show('Simulation stopped. Returned to Standard mode.', 'info', 3000);
  }

  requestClosingFeedback(): void {
    const convId = this.activeConversationId();
    if (!convId) {
      this.notify.show('Have a short conversation with Margaret first.', 'info');
      return;
    }
    this.feedbackLoading.set(true);
    this.feedbackOpen.set(true);
    this.api.getFeedback(convId).subscribe({
      next: (res) => {
        this.feedbackResult.set(res);
        this.feedbackLoading.set(false);
      },
      error: (err) => {
        this.feedbackLoading.set(false);
        this.feedbackResult.set({ raw: err?.message || 'Could not generate feedback right now.' });
      },
    });
  }

  copyFeedbackAsText(): void {
    const f = this.feedbackResult();
    if (!f) return;
    let text = '';
    if (f.raw) {
      text = `MoodAI Feedback\n\n${f.raw}`;
    } else {
      const strengths = (f.strengths || []).map((s: string) => `- ${s}`).join('\n');
      const improvements = (f.improvements || []).map((s: string) => `- ${s}`).join('\n');
      const quotes = (f.quotes || []).map((q: any) => `- Turn ${q.turn}: "${q.quote}"`).join('\n');
      text = [
        'Margaret Practice — Closing Feedback',
        '',
        `Communication: ${f.communication?.score}/5 — ${f.communication?.reason}`,
        `Consent: ${f.consent?.score}/5 — ${f.consent?.reason}`,
        `Dignity: ${f.dignity?.score}/5 — ${f.dignity?.reason}`,
        '',
        'Strengths:',
        strengths || '- (none)',
        '',
        'Improvements:',
        improvements || '- (none)',
        '',
        'Quotes:',
        quotes || '- (none)',
      ].join('\n');
    }
    navigator.clipboard?.writeText(text).then(
      () => this.notify.show('Feedback copied to clipboard.', 'success', 2500),
      () => this.notify.show('Could not copy feedback.', 'error')
    );
  }

  loadHealth(): void {
    this.api.getHealth().subscribe({
      next: (status) => this.providerStatus.set(status),
      error: () => {},
    });
  }

  loadConversations(selectFirst = false): void {
    if (selectFirst) {
      this.conversationsLoading.set(true);
    }
    this.api.listConversations().subscribe({
      next: (list) => {
        const nonEmpty = list.filter((c) => c.message_count > 0 || c.id === this.activeConversationId());
        this.conversations.set(nonEmpty);
        this.conversationsLoading.set(false);
        if (selectFirst) {
          if (nonEmpty.length > 0) {
            this.selectConversation(nonEmpty[0].id);
          } else {
            this.startLocalDraft();
          }
        }
      },
      error: () => {
        this.conversationsLoading.set(false);
        if (selectFirst && !this.activeConversationId()) {
          this.startLocalDraft();
        }
      },
    });
  }

  /** Clicking New Conversation keeps a local draft only — no POST until first message is sent. */
  createNewConversation(): void {
    this.stopAIResponse(false);
    this.startLocalDraft();
    this.sidebarOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.usagePopoverOpen()) {
      this.closeUsagePopover();
    }
  }

  toggleUsagePopover(event: Event): void {
    event.stopPropagation();
    this.usagePopoverOpen.update((open) => !open);
  }

  closeUsagePopover(): void {
    this.usagePopoverOpen.set(false);
    setTimeout(() => this.usageChipBtn?.nativeElement.focus(), 0);
  }

  private zeroUsage(): Usage {
    return {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      input_cost_usd: 0,
      output_cost_usd: 0,
      total_cost_usd: 0,
      budget_tokens: 20000,
      remaining_tokens: 20000,
    };
  }

  private startLocalDraft(): void {
    this.ws.disconnect(false); // keeps status 'ready'
    this.activeConversationId.set(null);
    this.messages.set([]);
    this.liveTranscript.set('');
    this.streamingResponse.set('');
    this.latestEmotion.set(null);
    this.lastTone.set(null);
    this.personaAck.set(null);
    this.escalation.set(null);
    this.feedbackResult.set(null);
    this.feedbackOpen.set(false);
    this.usage.set(this.zeroUsage());
    this.usagePopoverOpen.set(false);
    this.errorBanner.set(null);
    this.uiState.set(this.micActive() && !this.micMuted() ? 'listening' : 'idle');
  }

  /** Creates a conversation on the backend only when the first real message/utterance is sent. */
  private async ensureConversationReady(): Promise<string | null> {
    const existing = this.activeConversationId();
    if (existing) {
      const ok = await this.ws.ensureConnected(existing);
      if (ok) this.applyAudioSettings();
      return ok ? existing : null;
    }
    if (this.creatingConversation) {
      return null;
    }
    this.creatingConversation = true;
    try {
      const conv = await new Promise<any>((resolve, reject) => {
        this.api.createConversation('New Conversation').subscribe({
          next: resolve,
          error: reject,
        });
      });
      this.activeConversationId.set(conv.id);
      this.conversations.update((list) => [
        {
          id: conv.id,
          title: conv.title,
          last_emotion: conv.last_emotion,
          message_count: 0,
          created_at: conv.created_at,
          updated_at: conv.updated_at,
        },
        ...list,
      ]);
      const ok = await this.ws.ensureConnected(conv.id);
      if (!ok) {
        this.errorBanner.set('Could not connect to live voice server.');
        this.uiState.set('error');
        return null;
      }
      this.applyAudioSettings();
      return conv.id;
    } catch (err: any) {
      this.notify.show(err?.message || 'Could not start conversation.', 'error');
      return null;
    } finally {
      this.creatingConversation = false;
    }
  }

  selectConversation(id: string): void {
    this.stopAIResponse(false);
    this.activeConversationId.set(id);
    this.liveTranscript.set('');
    this.streamingResponse.set('');
    this.errorBanner.set(null);
    this.sidebarOpen.set(false);
    this.ws.connect(id);
    setTimeout(() => this.applyAudioSettings(), 300);

    this.api.getConversation(id).subscribe({
      next: (detail) => {
        this.messages.set(detail.messages);
        this.scrollToBottom();
      },
      error: (err) => this.notify.show(err.message, 'error'),
    });

    this.api.getUsage(id).subscribe({
      next: (u) => this.usage.set(u),
      error: () => this.usage.set(null),
    });
  }

  renameConversation(event: { id: string; title: string }): void {
    // Optimistically update sidebar immediately
    this.conversations.update((list) =>
      list.map((c) => (c.id === event.id ? { ...c, title: event.title } : c))
    );
    this.api.renameConversation(event.id, event.title).subscribe({
      next: (updated) => {
        this.conversations.update((list) =>
          list.map((c) => (c.id === updated.id ? { ...c, title: updated.title } : c))
        );
        this.notify.show('Conversation renamed.', 'success', 2200);
      },
      error: (err) => {
        this.notify.show(err.message, 'error');
        this.loadConversations(false);
      },
    });
  }

  deleteConversation(id: string): void {
    this.api.deleteConversation(id).subscribe({
      next: () => {
        const wasActive = this.activeConversationId() === id;
        this.conversations.update((list) => list.filter((c) => c.id !== id));
        if (wasActive) {
          this.messages.set([]);
          this.liveTranscript.set('');
          this.streamingResponse.set('');
          this.latestEmotion.set(null);
          const remaining = this.conversations();
          if (remaining.length > 0) {
            this.selectConversation(remaining[0].id);
          } else {
            this.startLocalDraft();
          }
        }
      },
      error: (err) => this.notify.show(err.message, 'error'),
    });
  }

  async toggleMicrophone(): Promise<void> {
    if (this.micActive()) {
      this.capture.stop();
      if (!this.isBusy()) {
        this.uiState.set('idle');
      }
      return;
    }

    const ok = await this.capture.start();
    if (ok) {
      this.uiState.set('listening');
      this.errorBanner.set(null);
      this.applyAudioSettings();
    }
  }

  toggleMicMute(): void {
    const muted = this.capture.toggleMute();
    if (muted && this.uiState() === 'listening') {
      this.uiState.set('idle');
    } else if (!muted && this.micActive()) {
      this.uiState.set('listening');
    }
  }

  toggleSpeakerMute(): void {
    this.player.toggleMute();
  }

  stopAIResponse(notifyState = true): void {
    this.player.stopAll();
    this.ws.sendInterrupt();
    if (notifyState) {
      this.uiState.set('interrupted');
      setTimeout(() => {
        if (this.uiState() === 'interrupted') {
          this.uiState.set(this.micActive() && !this.micMuted() ? 'listening' : 'idle');
        }
      }, 900);
    }
  }

  replayBlockedAudio(): void {
    this.player.replayBlockedAudio();
  }

  async sendTypedMessage(): Promise<void> {
    const text = this.typedInput().trim();
    if (!text) return;
    this.errorBanner.set(null);
    this.typedInput.set('');
    this.liveTranscript.set(text);
    this.streamingResponse.set('');

    const convId = await this.ensureConversationReady();
    if (!convId) {
      this.uiState.set('error');
      return;
    }
    const sent = this.ws.sendTextMessage(text);
    if (!sent) {
      this.errorBanner.set('Not connected to MoodAI backend WebSocket.');
      this.uiState.set('error');
    }
  }

  private handleWsEvent(evt: any): void {
    const type = evt?.type;
    const payload = evt?.payload || {};

    switch (type) {
      case 'ready':
        this.applyAudioSettings();
        break;

      case 'config_ack':
        // The persona the backend actually accepted for this socket.
        if (payload.persona) {
          this.personaAck.set(payload.persona as string);
        }
        break;

      case 'state':
        if (payload.state) {
          this.uiState.set(payload.state as VoiceUIState);
        }
        break;

      case 'emotion':
        this.latestEmotion.set(payload as EmotionResult);
        break;

      case 'tone':
        if (payload.tone) {
          this.lastTone.set(payload.tone);
          // Attach tone chip directly to the most recent user message bubble
          this.messages.update((list) => {
            const copy = [...list];
            for (let i = copy.length - 1; i >= 0; i--) {
              if (copy[i].role === 'user') {
                copy[i] = { ...copy[i], tone: payload.tone };
                break;
              }
            }
            return copy;
          });
        }
        break;

      case 'escalation':
        this.escalation.set({
          level: payload.level ?? 2,
          reasons: Array.isArray(payload.reasons) ? payload.reasons : [],
        });
        break;

      case 'usage':
        if (payload && typeof payload.total_tokens === 'number') {
          this.usage.set(payload as Usage);
        }
        break;

      case 'transcription':
        if (payload.empty) {
          this.liveTranscript.set('');
        } else if (payload.text) {
          this.liveTranscript.set(payload.text);
          this.streamingResponse.set('');
          // Append optimistic user message to history immediately
          const tempUser: Message = {
            id: `temp-u-${Date.now()}`,
            conversation_id: this.activeConversationId() || '',
            role: 'user',
            content: payload.text,
            detected_emotion: this.latestEmotion()?.emotion,
            effective_emotion: this.latestEmotion()?.effective_emotion,
            emotion_confidence: this.latestEmotion()?.confidence,
            emotion_is_uncertain: this.latestEmotion()?.is_uncertain,
            created_at: new Date().toISOString(),
          };
          this.messages.update((list) => [...list, tempUser]);
          this.scrollToBottom();
        }
        break;

      case 'title_updated':
        if (payload.conversation_id && payload.title) {
          this.conversations.update((list) =>
            list.map((c) =>
              c.id === payload.conversation_id ? { ...c, title: payload.title } : c
            )
          );
        }
        break;

      case 'response_delta':
        if (payload.delta) {
          this.streamingResponse.update((prev) => prev + payload.delta);
          this.scrollToBottom();
        }
        break;

      case 'audio_chunk':
        if (this.settings().autoPlayVoice && payload.data) {
          this.player.enqueue(payload.data, payload.mime_type || 'audio/mpeg', evt.turn_id);
        }
        break;

      case 'response_done':
        if (payload.usage && typeof payload.usage.total_tokens === 'number') {
          this.usage.set(payload.usage as Usage);
        }
        if (payload.text) {
          const finalMsg: Message = {
            id: payload.assistant_message_id || `temp-a-${Date.now()}`,
            conversation_id: this.activeConversationId() || '',
            role: 'assistant',
            content: payload.text,
            effective_emotion: payload.effective_emotion,
            was_interrupted: payload.was_interrupted,
            latency_ms: payload.latency_ms,
            created_at: new Date().toISOString(),
          };
          this.messages.update((list) => [...list, finalMsg]);
          this.streamingResponse.set('');
          this.scrollToBottom();
          this.loadConversations(false);
        }
        break;

      case 'interrupted':
        this.player.stopAll();
        this.uiState.set('interrupted');
        break;

      case 'error':
        this.errorBanner.set(payload.message || 'An error occurred during processing.');
        this.notify.show(payload.message || 'Voice pipeline error', 'error');
        break;
    }
  }

  private scrollToBottom(): void {
    setTimeout(() => {
      const el = this.transcriptScroll?.nativeElement;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }, 30);
  }
}
