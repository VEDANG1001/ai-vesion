import { Injectable, signal } from '@angular/core';

interface QueuedChunk {
  base64: string;
  mimeType: string;
  turnId?: number;
}

@Injectable({ providedIn: 'root' })
export class AudioPlayerService {
  private audioContext: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private queue: QueuedChunk[] = [];
  private replayChunks: QueuedChunk[] = [];
  private isDecoding = false;
  private nextStartTime = 0;
  private levelTimer: number | null = null;
  private currentTurnId: number | null = null;
  private generation = 0;

  readonly speaking = signal(false);
  readonly muted = signal(false);
  readonly outputLevel = signal(0);
  // Set true if browser autoplay blocks audio.play() / ctx.resume()
  readonly autoplayBlocked = signal(false);

  private ensureContext(): AudioContext {
    if (!this.audioContext) {
      this.audioContext = new AudioContext();

      // Gentle broadcast-style voice leveling so speech stays warm, even, and clear
      this.compressor = this.audioContext.createDynamicsCompressor();
      this.compressor.threshold.value = -20;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 3.2;
      this.compressor.attack.value = 0.006;
      this.compressor.release.value = 0.14;

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 256;

      this.compressor.connect(this.analyser);
      this.analyser.connect(this.audioContext.destination);
    }
    return this.audioContext;
  }

  enqueue(base64: string, mimeType: string, turnId?: number): void {
    if (this.muted() || !base64) {
      return;
    }
    if (turnId !== undefined) {
      if (this.currentTurnId !== null && turnId < this.currentTurnId) {
        return;
      }
      if (this.currentTurnId !== turnId) {
        this.replayChunks = [];
      }
      this.currentTurnId = turnId;
    }
    const chunk: QueuedChunk = { base64, mimeType, turnId };
    this.replayChunks.push(chunk);
    this.queue.push(chunk);
    this.pumpQueue();
  }

  /** Manual play button handler when autoplay was rejected by the browser. */
  async replayBlockedAudio(): Promise<void> {
    if (this.replayChunks.length === 0) {
      this.autoplayBlocked.set(false);
      return;
    }
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.autoplayBlocked.set(false);
      this.queue = [...this.replayChunks];
      this.pumpQueue();
    } catch {
      this.autoplayBlocked.set(true);
    }
  }

  stopAll(): void {
    this.generation++;
    this.queue = [];
    this.isDecoding = false;
    this.nextStartTime = 0;
    this.speaking.set(false);
    this.outputLevel.set(0);
    this.autoplayBlocked.set(false);

    if (this.levelTimer !== null) {
      cancelAnimationFrame(this.levelTimer);
      this.levelTimer = null;
    }

    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.activeSources.clear();
  }

  toggleMute(): boolean {
    const next = !this.muted();
    this.muted.set(next);
    if (next) {
      this.stopAll();
    }
    return next;
  }

  getWaveformData(target: Uint8Array): void {
    if (!this.analyser || !this.speaking()) {
      target.fill(128);
      return;
    }
    this.analyser.getByteTimeDomainData(target);
  }

  /**
   * Decodes chunks ahead of time and schedules them back-to-back using
   * AudioContext.currentTime for gapless, natural sentence transitions.
   */
  private async pumpQueue(): Promise<void> {
    if (this.isDecoding) {
      return;
    }
    this.isDecoding = true;
    const myGen = this.generation;

    try {
      while (this.queue.length > 0 && myGen === this.generation) {
        const next = this.queue.shift()!;
        if (
          next.turnId !== undefined &&
          this.currentTurnId !== null &&
          next.turnId < this.currentTurnId
        ) {
          continue;
        }

        try {
          const ctx = this.ensureContext();
          if (ctx.state === 'suspended') {
            try {
              await ctx.resume();
            } catch {
              this.autoplayBlocked.set(true);
              this.speaking.set(false);
              return;
            }
            if ((ctx.state as AudioContextState) !== 'running') {
              // Browser autoplay policy blocked audio without user gesture
              this.autoplayBlocked.set(true);
              this.queue.unshift(next);
              this.speaking.set(false);
              return;
            }
          }

          const arrayBuffer = this.base64ToArrayBuffer(next.base64);
          const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

          if (myGen !== this.generation || this.muted()) {
            return;
          }

          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(this.compressor ?? this.analyser ?? ctx.destination);

          // Gapless lookahead scheduling eliminates robotic micro-gaps between chunks
          const startAt = Math.max(ctx.currentTime + 0.025, this.nextStartTime);
          this.nextStartTime = startAt + audioBuffer.duration;

          this.activeSources.add(source);
          this.autoplayBlocked.set(false);
          if (!this.speaking()) {
            this.speaking.set(true);
            this.startLevelMonitor();
          }

          source.onended = () => {
            this.activeSources.delete(source);
            source.disconnect();
            if (this.activeSources.size === 0 && this.queue.length === 0 && !this.isDecoding) {
              this.speaking.set(false);
              this.outputLevel.set(0);
              this.nextStartTime = 0;
              if (this.levelTimer !== null) {
                cancelAnimationFrame(this.levelTimer);
                this.levelTimer = null;
              }
            }
          };

          source.start(startAt);
        } catch (err) {
          console.warn('[MoodAI Player] Failed to decode/play audio chunk:', err);
          this.autoplayBlocked.set(true);
        }
      }
    } finally {
      if (myGen === this.generation) {
        this.isDecoding = false;
        if (this.activeSources.size === 0 && this.queue.length === 0) {
          this.speaking.set(false);
          this.outputLevel.set(0);
          this.nextStartTime = 0;
        } else if (this.queue.length > 0 && !this.autoplayBlocked()) {
          this.pumpQueue();
        }
      }
    }
  }

  private startLevelMonitor(): void {
    if (this.levelTimer !== null) {
      cancelAnimationFrame(this.levelTimer);
    }
    const buf = new Uint8Array(64);
    const tick = () => {
      if (!this.speaking() || !this.analyser) {
        this.outputLevel.set(0);
        return;
      }
      this.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      this.outputLevel.set(Math.min(1, Math.sqrt(sum / buf.length) * 4.5));
      this.levelTimer = requestAnimationFrame(tick);
    };
    this.levelTimer = requestAnimationFrame(tick);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
}
