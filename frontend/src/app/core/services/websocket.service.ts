import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { WSEnvelope } from '../models/voice-state.model';

export type WSConnectionStatus = 'ready' | 'live' | 'offline';

@Injectable({ providedIn: 'root' })
export class WebSocketService {
  private socket: WebSocket | null = null;
  private activeConversationId: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionalClose = false;
  private openWaiters: Array<(ok: boolean) => void> = [];

  // First paint stays 'ready'; 'offline' is only set in ws.onerror / ws.onclose
  readonly status = signal<WSConnectionStatus>('ready');
  readonly connected = signal(false);
  readonly events$ = new Subject<WSEnvelope>();

  connect(conversationId: string): void {
    if (
      this.socket &&
      this.activeConversationId === conversationId &&
      this.socket.readyState === WebSocket.OPEN
    ) {
      return;
    }
    this.disconnect(true);
    this.intentionalClose = false;
    this.activeConversationId = conversationId;

    const url = `${environment.wsBaseUrl}/${encodeURIComponent(conversationId)}`;
    this.socket = new WebSocket(url);

    this.socket.onopen = () => {
      this.connected.set(true);
      this.status.set('live');
      this.resolveWaiters(true);
    };

    this.socket.onmessage = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as WSEnvelope;
        this.events$.next(parsed);
      } catch (err) {
        console.warn('[MoodAI WS] Non-JSON event received', err);
      }
    };

    this.socket.onerror = () => {
      this.connected.set(false);
      this.status.set('offline');
      this.resolveWaiters(false);
    };

    this.socket.onclose = () => {
      this.connected.set(false);
      if (!this.intentionalClose) {
        this.status.set('offline');
        this.resolveWaiters(false);
        if (this.activeConversationId) {
          this.reconnectTimer = setTimeout(() => {
            if (this.activeConversationId && !this.intentionalClose) {
              this.connect(this.activeConversationId);
            }
          }, 2500);
        }
      }
    };
  }

  /** Connects to conversationId if needed and resolves when WebSocket is open (or timed out). */
  ensureConnected(conversationId: string, timeoutMs = 8000): Promise<boolean> {
    if (
      this.socket &&
      this.activeConversationId === conversationId &&
      this.socket.readyState === WebSocket.OPEN
    ) {
      return Promise.resolve(true);
    }
    this.connect(conversationId);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      this.openWaiters.push((ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
    });
  }

  disconnect(keepStatus = false): void {
    this.intentionalClose = true;
    this.resolveWaiters(false);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close error
      }
      this.socket = null;
    }
    this.connected.set(false);
    if (!keepStatus) {
      this.status.set('ready');
    }
  }

  sendJson(payload: Record<string, unknown>): boolean {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  sendBinary(buffer: ArrayBuffer): boolean {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(buffer);
      return true;
    }
    return false;
  }

  sendConfig(ttsProvider: string, ttsVoice: string, persona = 'assistant'): void {
    this.sendJson({ type: 'config', tts_provider: ttsProvider, tts_voice: ttsVoice, persona });
  }

  sendAudioUtterance(base64Wav: string, mimeType = 'audio/wav'): boolean {
    return this.sendJson({ type: 'audio_utterance', data: base64Wav, mime_type: mimeType });
  }

  sendTextMessage(text: string): boolean {
    return this.sendJson({ type: 'text_message', text });
  }

  sendInterrupt(): void {
    this.sendJson({ type: 'interrupt' });
  }

  private resolveWaiters(ok: boolean): void {
    const pending = this.openWaiters.splice(0, this.openWaiters.length);
    for (const fn of pending) {
      fn(ok);
    }
  }
}
