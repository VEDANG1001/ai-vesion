import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';

export interface CapturedUtterance {
  wavBase64: string;
  wavBlob: Blob;
  durationMs: number;
}

@Injectable({ providedIn: 'root' })
export class AudioCaptureService {
  private readonly targetSampleRate = 16000;
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highPassNode: BiquadFilterNode | null = null;
  private lowPassNode: BiquadFilterNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private freqBins: Uint8Array | null = null;

  private preRollChunks: Float32Array[] = [];
  private readonly maxPreRollChunks = 4; // ~340ms pre-roll so first syllable isn't clipped
  private speechChunks: Float32Array[] = [];
  private isSpeaking = false;
  private candidateSpeechMs = 0;
  private lastSpeechAt = 0;
  private speechStartAt = 0;

  // Adaptive background noise floor (EMA updated only during silence)
  private noiseFloor = 0.006;
  private aiSpeaking = false;

  private vadThreshold = 0.032;
  private silenceTimeoutMs = 850;
  private readonly minSpeechMs = 450;
  private readonly confirmSpeechMs = 170;      // Sustained voice needed to start listening
  private readonly confirmBargeInMs = 380;     // Stronger sustained voice needed to interrupt AI
  private readonly bargeInMultiplier = 1.85;   // Higher energy bar while AI is speaking
  private readonly minVoiceBandRatio = 0.56;   // 200Hz–3400Hz energy ratio vs full spectrum

  readonly micActive = signal(false);
  readonly muted = signal(false);
  readonly level = signal(0);
  readonly userSpeaking = signal(false);

  readonly speechStart$ = new Subject<void>();
  readonly utteranceReady$ = new Subject<CapturedUtterance>();
  readonly error$ = new Subject<string>();

  configure(vadThreshold: number, silenceTimeoutMs: number): void {
    this.vadThreshold = vadThreshold;
    this.silenceTimeoutMs = silenceTimeoutMs;
  }

  /** Tell the VAD whether the AI is currently speaking/thinking so it applies stricter barge-in filtering. */
  setAiSpeaking(active: boolean): void {
    this.aiSpeaking = active;
    if (active && !this.isSpeaking) {
      this.candidateSpeechMs = 0;
    }
  }

  async start(): Promise<boolean> {
    if (this.micActive()) {
      return true;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        this.error$.next('Microphone access requires a modern browser on localhost or HTTPS.');
        return false;
      }

      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      this.audioContext = new AudioContext();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);

      // Voice-band cleanup filters:
      // - High-pass @ 100 Hz removes fan/AC rumble, desk bumps, low hum
      // - Low-pass @ 3800 Hz removes high-frequency hiss and sharp clicks
      this.highPassNode = this.audioContext.createBiquadFilter();
      this.highPassNode.type = 'highpass';
      this.highPassNode.frequency.value = 100;
      this.highPassNode.Q.value = 0.707;

      this.lowPassNode = this.audioContext.createBiquadFilter();
      this.lowPassNode.type = 'lowpass';
      this.lowPassNode.frequency.value = 3800;
      this.lowPassNode.Q.value = 0.707;

      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 512;
      this.analyserNode.smoothingTimeConstant = 0.7;
      this.freqBins = new Uint8Array(this.analyserNode.frequencyBinCount);

      this.processorNode = this.audioContext.createScriptProcessor(4096, 1, 1);
      this.processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
        this.handleAudioFrame(event.inputBuffer.getChannelData(0), event.inputBuffer.sampleRate);
      };

      this.sourceNode.connect(this.highPassNode);
      this.highPassNode.connect(this.lowPassNode);
      this.lowPassNode.connect(this.analyserNode);
      this.analyserNode.connect(this.processorNode);
      this.processorNode.connect(this.audioContext.destination);

      this.noiseFloor = 0.006;
      this.micActive.set(true);
      this.muted.set(false);
      return true;
    } catch (err: any) {
      this.error$.next(err?.message || 'Unable to access microphone. Please check browser permissions.');
      return false;
    }
  }

  stop(): void {
    this.flushCurrentUtterance();
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode.onaudioprocess = null;
      this.processorNode = null;
    }
    if (this.analyserNode) {
      this.analyserNode.disconnect();
      this.analyserNode = null;
    }
    if (this.lowPassNode) {
      this.lowPassNode.disconnect();
      this.lowPassNode = null;
    }
    if (this.highPassNode) {
      this.highPassNode.disconnect();
      this.highPassNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    this.freqBins = null;
    this.micActive.set(false);
    this.userSpeaking.set(false);
    this.level.set(0);
    this.resetSpeechBuffer();
  }

  toggleMute(): boolean {
    const next = !this.muted();
    this.muted.set(next);
    if (next) {
      this.flushCurrentUtterance();
      this.level.set(0);
      this.userSpeaking.set(false);
    }
    return next;
  }

  getWaveformData(target: Uint8Array): void {
    if (!this.analyserNode || this.muted() || !this.micActive()) {
      target.fill(128);
      return;
    }
    this.analyserNode.getByteTimeDomainData(target);
  }

  flushCurrentUtterance(): void {
    if (!this.isSpeaking || this.speechChunks.length === 0) {
      this.resetSpeechBuffer();
      return;
    }
    const durationMs = performance.now() - this.speechStartAt;
    if (durationMs >= this.minSpeechMs) {
      const merged = this.mergeAndDownsample(
        this.speechChunks,
        this.audioContext?.sampleRate || 48000,
        this.targetSampleRate
      );
      const wavBuffer = this.encodeWav(merged, this.targetSampleRate);
      const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
      const wavBase64 = this.arrayBufferToBase64(wavBuffer);
      this.utteranceReady$.next({ wavBase64, wavBlob, durationMs });
    }
    this.resetSpeechBuffer();
  }

  private handleAudioFrame(input: Float32Array, sampleRate: number): void {
    if (this.muted()) {
      this.level.set(0);
      return;
    }

    const frameMs = (input.length / Math.max(sampleRate, 1)) * 1000;

    // 1. Compute RMS energy of filtered voice-band signal
    let sumSq = 0;
    for (let i = 0; i < input.length; i++) {
      sumSq += input[i] * input[i];
    }
    const rms = Math.sqrt(sumSq / input.length);
    const normalizedLevel = Math.min(1, rms * 6.5);
    this.level.set(normalizedLevel);

    // 2. Check energy ratio in human speech frequencies (200 Hz – 3400 Hz)
    const voiceBandRatio = this.computeVoiceBandRatio(sampleRate);

    // 3. Adaptive threshold based on ambient room noise floor
    const baseThreshold = Math.max(this.vadThreshold, this.noiseFloor * 2.8);
    const effectiveThreshold = this.aiSpeaking
      ? baseThreshold * this.bargeInMultiplier
      : baseThreshold;

    const frameHasVoice = rms >= effectiveThreshold && voiceBandRatio >= this.minVoiceBandRatio;
    const now = performance.now();

    // Update ambient noise floor slowly when not speaking (tracks fans/AC/room hum)
    if (!this.isSpeaking && !frameHasVoice) {
      const alpha = rms < this.noiseFloor ? 0.12 : 0.03;
      this.noiseFloor = Math.min(0.035, Math.max(0.002, this.noiseFloor * (1 - alpha) + rms * alpha));
    }

    const chunkCopy = new Float32Array(input);

    if (!this.isSpeaking) {
      // Maintain short pre-roll ring buffer so starting syllables are preserved
      this.preRollChunks.push(chunkCopy);
      if (this.preRollChunks.length > this.maxPreRollChunks) {
        this.preRollChunks.shift();
      }

      if (frameHasVoice) {
        this.candidateSpeechMs += frameMs;
        const requiredMs = this.aiSpeaking ? this.confirmBargeInMs : this.confirmSpeechMs;
        if (this.candidateSpeechMs >= requiredMs) {
          this.isSpeaking = true;
          this.speechStartAt = now - this.candidateSpeechMs;
          this.lastSpeechAt = now;
          this.speechChunks = [...this.preRollChunks];
          this.preRollChunks = [];
          this.candidateSpeechMs = 0;
          this.userSpeaking.set(true);
          this.speechStart$.next();
        }
      } else {
        // Decay candidate counter smoothly instead of snapping on a single quiet syllable gap
        this.candidateSpeechMs = Math.max(0, this.candidateSpeechMs - frameMs * 0.8);
      }
      return;
    }

    // Already in active speech turn
    this.speechChunks.push(chunkCopy);
    if (rms >= baseThreshold && voiceBandRatio >= this.minVoiceBandRatio * 0.82) {
      this.lastSpeechAt = now;
    } else if (now - this.lastSpeechAt >= this.silenceTimeoutMs) {
      this.flushCurrentUtterance();
    }
  }

  private computeVoiceBandRatio(sampleRate: number): number {
    if (!this.analyserNode || !this.freqBins) {
      return 1;
    }
    this.analyserNode.getByteFrequencyData(this.freqBins);
    const binHz = sampleRate / this.analyserNode.fftSize;
    const lowBin = Math.max(1, Math.floor(200 / binHz));
    const highBin = Math.min(this.freqBins.length - 1, Math.ceil(3400 / binHz));

    let totalEnergy = 0;
    let voiceEnergy = 0;
    for (let i = 1; i < this.freqBins.length; i++) {
      const e = this.freqBins[i] * this.freqBins[i];
      totalEnergy += e;
      if (i >= lowBin && i <= highBin) {
        voiceEnergy += e;
      }
    }
    if (totalEnergy <= 1e-4) {
      return 0;
    }
    return voiceEnergy / totalEnergy;
  }

  private resetSpeechBuffer(): void {
    this.speechChunks = [];
    this.preRollChunks = [];
    this.candidateSpeechMs = 0;
    this.isSpeaking = false;
    this.userSpeaking.set(false);
    this.lastSpeechAt = 0;
    this.speechStartAt = 0;
  }

  private mergeAndDownsample(chunks: Float32Array[], origSr: number, targetSr: number): Float32Array {
    let totalLen = 0;
    for (const c of chunks) {
      totalLen += c.length;
    }
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    if (origSr === targetSr) {
      return merged;
    }
    const ratio = origSr / targetSr;
    const outLen = Math.max(1, Math.round(merged.length / ratio));
    const output = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(merged.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += merged[j];
        count++;
      }
      output[i] = count > 0 ? sum / count : merged[Math.min(start, merged.length - 1)];
    }
    return output;
  }

  private encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);

    const writeString = (pos: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(pos + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, samples.length * 2, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
    return buffer;
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
}
