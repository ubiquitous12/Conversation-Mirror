export type MicrophoneErrorCode =
  | "permission_denied"
  | "microphone_unavailable"
  | "already_recording"
  | "not_supported"
  | "unknown";

export class MicrophoneError extends Error {
  readonly code: MicrophoneErrorCode;

  constructor(code: MicrophoneErrorCode, message: string) {
    super(message);
    this.name = "MicrophoneError";
    this.code = code;
  }
}

export type PcmReadyInfo = {
  sampleRate: number;
};

export type MicrophoneCaptureOptions = {
  onReady?: (info: PcmReadyInfo) => void;
  onPcmChunk?: (chunk: ArrayBufferLike) => void;
  onError?: (error: MicrophoneError) => void;
};

const TARGET_SAMPLE_RATE = 16000;
const TARGET_CHUNK_MS = 80;

const PCM_WORKLET_NAME = "pcm-capture-processor";

const PCM_WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._pending = [];
    this._pendingLength = 0;
    this._target = Math.max(1, Math.round(sampleRate * ${TARGET_CHUNK_MS / 1000}));
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) {
      return true;
    }

    this._pending.push(channel.slice());
    this._pendingLength += channel.length;

    while (this._pendingLength >= this._target) {
      const merged = new Float32Array(this._target);
      let offset = 0;

      while (offset < this._target && this._pending.length > 0) {
        const next = this._pending[0];
        const needed = this._target - offset;

        if (next.length <= needed) {
          merged.set(next, offset);
          offset += next.length;
          this._pending.shift();
        } else {
          merged.set(next.subarray(0, needed), offset);
          this._pending[0] = next.subarray(needed);
          offset += needed;
        }
      }

      this._pendingLength -= this._target;
      this.port.postMessage(floatTo16BitPcm(merged).buffer);
    }

    return true;
  }
}

function floatTo16BitPcm(input) {
  const pcm = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const sample = Math.max(-1, Math.min(1, input[i]));
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return pcm;
}

registerProcessor("${PCM_WORKLET_NAME}", PcmCaptureProcessor);
`;

function mapGetUserMediaError(error: unknown): MicrophoneError {
  if (error instanceof MicrophoneError) {
    return error;
  }

  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name: string }).name)
      : "";

  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return new MicrophoneError(
      "permission_denied",
      "Microphone permission was denied.",
    );
  }

  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    name === "NotReadableError" ||
    name === "TrackStartError" ||
    name === "OverconstrainedError"
  ) {
    return new MicrophoneError(
      "microphone_unavailable",
      "No usable microphone was found.",
    );
  }

  const message =
    error instanceof Error ? error.message : "Failed to access the microphone.";

  return new MicrophoneError("unknown", message);
}

function floatTo16BitPcm(input: Float32Array): Int16Array {
  const pcm = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const sample = Math.max(-1, Math.min(1, input[i]));
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return pcm;
}

/**
 * Captures microphone audio as 16-bit PCM chunks (~80ms) for live streaming.
 */
export class MicrophoneCapture {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private gainNode: GainNode | null = null;
  private pendingSamples: Float32Array[] = [];
  private pendingLength = 0;
  private recording = false;
  private readonly onReady?: MicrophoneCaptureOptions["onReady"];
  private readonly onPcmChunk?: MicrophoneCaptureOptions["onPcmChunk"];
  private readonly onError?: MicrophoneCaptureOptions["onError"];

  constructor(options: MicrophoneCaptureOptions = {}) {
    this.onReady = options.onReady;
    this.onPcmChunk = options.onPcmChunk;
    this.onError = options.onError;
  }

  get isRecording(): boolean {
    return this.recording;
  }

  async start(): Promise<{ sampleRate: number }> {
    if (this.recording) {
      throw new MicrophoneError(
        "already_recording",
        "Recording is already active.",
      );
    }

    if (
      typeof window === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioContext === "undefined"
    ) {
      throw new MicrophoneError(
        "not_supported",
        "Microphone capture is not supported in this browser.",
      );
    }

    this.cleanup();

    let stream: MediaStream;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch (error) {
      throw mapGetUserMediaError(error);
    }

    this.mediaStream = stream;

    const audioContext = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
    this.audioContext = audioContext;

    try {
      if (audioContext.state === "suspended") {
        await audioContext.resume();
      }

      const source = audioContext.createMediaStreamSource(stream);
      this.sourceNode = source;

      const gain = audioContext.createGain();
      gain.gain.value = 0;
      this.gainNode = gain;

      this.onReady?.({ sampleRate: audioContext.sampleRate });

      const usedWorklet = await this.tryStartWorklet(audioContext, source, gain);
      if (!usedWorklet) {
        this.startScriptProcessor(audioContext, source, gain);
      }

      gain.connect(audioContext.destination);
      this.recording = true;
      return { sampleRate: audioContext.sampleRate };
    } catch (error) {
      this.cleanup();
      throw mapGetUserMediaError(error);
    }
  }

  /**
   * Stops an active recording. Safe to call when not recording —
   * returns false without throwing.
   */
  stop(): boolean {
    const wasActive = this.recording;

    if (!wasActive) {
      console.warn("[MicrophoneCapture] stop() called while inactive.");
      this.releaseResources();
      return false;
    }

    this.releaseResources();
    return true;
  }

  private async tryStartWorklet(
    audioContext: AudioContext,
    source: MediaStreamAudioSourceNode,
    gain: GainNode,
  ): Promise<boolean> {
    if (typeof audioContext.audioWorklet?.addModule !== "function") {
      return false;
    }

    const blob = new Blob([PCM_WORKLET_SOURCE], {
      type: "application/javascript",
    });
    const workletUrl = URL.createObjectURL(blob);

    try {
      await audioContext.audioWorklet.addModule(workletUrl);
      const workletNode = new AudioWorkletNode(audioContext, PCM_WORKLET_NAME);
      workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (event.data) {
          this.onPcmChunk?.(event.data);
        }
      };
      workletNode.onprocessorerror = () => {
        this.onError?.(
          new MicrophoneError(
            "unknown",
            "Audio worklet reported an error while capturing audio.",
          ),
        );
        this.cleanup();
      };

      source.connect(workletNode);
      workletNode.connect(gain);
      this.workletNode = workletNode;
      return true;
    } catch (error) {
      console.warn(
        "[MicrophoneCapture] AudioWorklet unavailable, falling back:",
        error,
      );
      return false;
    } finally {
      URL.revokeObjectURL(workletUrl);
    }
  }

  private startScriptProcessor(
    audioContext: AudioContext,
    source: MediaStreamAudioSourceNode,
    gain: GainNode,
  ): void {
    const bufferSize = 2048;
    const processor = audioContext.createScriptProcessor(bufferSize, 1, 1);
    const targetLength = Math.max(
      1,
      Math.round(audioContext.sampleRate * (TARGET_CHUNK_MS / 1000)),
    );

    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      const input = event.inputBuffer.getChannelData(0);
      this.pendingSamples.push(new Float32Array(input));
      this.pendingLength += input.length;

      while (this.pendingLength >= targetLength) {
        const merged = new Float32Array(targetLength);
        let offset = 0;

        while (offset < targetLength && this.pendingSamples.length > 0) {
          const next = this.pendingSamples[0];
          const needed = targetLength - offset;

          if (next.length <= needed) {
            merged.set(next, offset);
            offset += next.length;
            this.pendingSamples.shift();
          } else {
            merged.set(next.subarray(0, needed), offset);
            this.pendingSamples[0] = next.subarray(needed);
            offset += needed;
          }
        }

        this.pendingLength -= targetLength;
        const pcm = floatTo16BitPcm(merged);
        this.onPcmChunk?.(pcm.buffer);
      }
    };

    source.connect(processor);
    processor.connect(gain);
    this.processorNode = processor;
  }

  private cleanup(): void {
    this.releaseResources();
  }

  private releaseResources(): void {
    this.recording = false;
    this.pendingSamples = [];
    this.pendingLength = 0;

    const processor = this.processorNode;
    const worklet = this.workletNode;
    const source = this.sourceNode;
    const gain = this.gainNode;
    const audioContext = this.audioContext;
    const stream = this.mediaStream;

    this.processorNode = null;
    this.workletNode = null;
    this.sourceNode = null;
    this.gainNode = null;
    this.audioContext = null;
    this.mediaStream = null;

    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        // Already disconnected.
      }
    }

    if (worklet) {
      worklet.port.onmessage = null;
      worklet.onprocessorerror = null;
      try {
        worklet.disconnect();
      } catch {
        // Already disconnected.
      }
    }

    if (source) {
      try {
        source.disconnect();
      } catch {
        // Already disconnected.
      }
    }

    if (gain) {
      try {
        gain.disconnect();
      } catch {
        // Already disconnected.
      }
    }

    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }

    if (audioContext && audioContext.state !== "closed") {
      void audioContext.close().catch((error) => {
        console.warn("[MicrophoneCapture] Failed to close AudioContext:", error);
      });
    }
  }
}
