"use client";

import { DeepgramClient } from "@deepgram/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  MicrophoneCapture,
  MicrophoneError,
} from "../lib/microphone";
import { speakerFromUnknown } from "../lib/transcript-speaker";
import type { ServerTranscriptMessage } from "../lib/live-messages";

export type ConversationStatus = "Idle" | "Listening" | "Stopped";

export type TranscriptLine = {
  id: string;
  speaker: string | null;
  text: string;
};

type DeepgramLiveSocket = Awaited<
  ReturnType<DeepgramClient["listen"]["v2"]["connect"]>
>;

function formatMicrophoneError(error: MicrophoneError): string {
  switch (error.code) {
    case "permission_denied":
      return "Microphone permission denied. Allow access in your browser settings and try again.";
    case "microphone_unavailable":
      return "No usable microphone was found. Check that a mic is connected and not in use.";
    case "already_recording":
      return "Recording is already active.";
    case "not_supported":
      return "This browser does not support microphone capture.";
    default:
      return error.message || "Something went wrong while accessing the microphone.";
  }
}

function formatStartError(error: unknown): string {
  if (error instanceof MicrophoneError) {
    return formatMicrophoneError(error);
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Failed to start recording.";
}

function formatSpeaker(speaker: number | null): string | null {
  return speaker == null ? null : `Speaker ${speaker}`;
}

type DeepgramBrowserAuth =
  | { accessToken: string; apiKey?: undefined }
  | { apiKey: string; accessToken?: undefined };

async function fetchDeepgramBrowserAuth(): Promise<DeepgramBrowserAuth> {
  const response = await fetch("/api/deepgram-token", { method: "POST" });
  let payload: { accessToken?: string; apiKey?: string; error?: string } = {};

  try {
    payload = (await response.json()) as {
      accessToken?: string;
      apiKey?: string;
      error?: string;
    };
  } catch {
    payload = {};
  }

  if (!response.ok) {
    throw new Error(
      payload.error || "Could not get a transcription token from the server.",
    );
  }

  if (payload.accessToken) {
    return { accessToken: payload.accessToken };
  }

  if (payload.apiKey) {
    return { apiKey: payload.apiKey };
  }

  throw new Error(
    payload.error || "Could not get a transcription token from the server.",
  );
}

export function useMicrophone() {
  const captureRef = useRef<MicrophoneCapture | null>(null);
  const connectionRef = useRef<DeepgramLiveSocket | null>(null);
  const readyRef = useRef(false);
  const pendingAudioRef = useRef<ArrayBufferLike[]>([]);
  const stopRequestedRef = useRef(false);

  const [status, setStatus] = useState<ConversationStatus>("Idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [finalLines, setFinalLines] = useState<TranscriptLine[]>([]);
  const [interimLine, setInterimLine] = useState<TranscriptLine | null>(null);

  const applyTranscript = useCallback((message: ServerTranscriptMessage) => {
    const text = message.text.trim();
    if (!text) {
      return;
    }

    const line: TranscriptLine = {
      id: message.id,
      speaker: formatSpeaker(message.speaker),
      text,
    };

    if (message.isFinal) {
      setFinalLines((previous) => {
        const alreadyStored = previous.some(
          (existing) => existing.id === line.id && existing.text === line.text,
        );
        if (alreadyStored) {
          return previous;
        }

        const withoutSameTurn = previous.filter((existing) => existing.id !== line.id);
        return [...withoutSameTurn, line];
      });
      setInterimLine((current) => (current?.id === line.id ? null : current));
      return;
    }

    setInterimLine(line);
  }, []);

  const closeConnection = useCallback(() => {
    readyRef.current = false;
    pendingAudioRef.current = [];
    const connection = connectionRef.current;
    connectionRef.current = null;
    if (!connection) {
      return;
    }

    try {
      connection.sendCloseStream({ type: "CloseStream" });
    } catch {
      // Connection may already be closed.
    }

    try {
      connection.close();
    } catch {
      // Connection may already be closed.
    }
  }, []);

  useEffect(() => {
    const capture = new MicrophoneCapture({
      onPcmChunk: (chunk) => {
        const connection = connectionRef.current;
        if (!connection) {
          return;
        }
        if (!readyRef.current) {
          pendingAudioRef.current.push(chunk);
          return;
        }
        connection.sendMedia(new Uint8Array(chunk));
      },
      onError: (error) => {
        setErrorMessage(formatMicrophoneError(error));
        setStatus("Stopped");
        captureRef.current?.stop();
        closeConnection();
      },
    });

    captureRef.current = capture;

    return () => {
      stopRequestedRef.current = true;
      capture.stop();
      captureRef.current = null;
      closeConnection();
    };
  }, [closeConnection]);

  const start = useCallback(async () => {
    const capture = captureRef.current;
    if (!capture) {
      return;
    }

    if (capture.isRecording || isStarting) {
      setErrorMessage(
        formatMicrophoneError(
          new MicrophoneError("already_recording", "Recording is already active."),
        ),
      );
      return;
    }

    setErrorMessage(null);
    setIsStarting(true);
    setFinalLines([]);
    setInterimLine(null);
    stopRequestedRef.current = false;
    readyRef.current = false;
    pendingAudioRef.current = [];

    try {
      const { sampleRate } = await capture.start();
      const auth = await fetchDeepgramBrowserAuth();

      if (stopRequestedRef.current) {
        capture.stop();
        return;
      }

      const client = new DeepgramClient({
        ...(auth.accessToken
          ? { accessToken: auth.accessToken }
          : { apiKey: auth.apiKey }),
        reconnect: false,
      });

      const connection = await client.listen.v2.connect({
        model: "flux-general-en",
        encoding: "linear16",
        sample_rate: sampleRate,
        Authorization: auth.accessToken
          ? `Bearer ${auth.accessToken}`
          : `Token ${auth.apiKey}`,
      });

      connectionRef.current = connection;

      connection.on("message", (message) => {
        if (stopRequestedRef.current) {
          return;
        }

        if (message.type === "Error") {
          setErrorMessage(
            message.description || message.code || "Deepgram reported a fatal error.",
          );
          setStatus("Stopped");
          captureRef.current?.stop();
          closeConnection();
          return;
        }

        if (message.type !== "TurnInfo") {
          return;
        }

        const text = message.transcript?.trim();
        if (!text) {
          return;
        }

        applyTranscript({
          type: "transcript",
          id: `turn-${message.turn_index}`,
          text,
          isFinal: message.event === "EndOfTurn",
          speaker: speakerFromUnknown(message),
        });
      });

      connection.on("error", (error) => {
        if (stopRequestedRef.current) {
          return;
        }
        setErrorMessage(error.message || "Lost the connection to the transcription server.");
        setStatus("Stopped");
        captureRef.current?.stop();
        closeConnection();
      });

      connection.on("close", () => {
        if (stopRequestedRef.current) {
          return;
        }
        captureRef.current?.stop();
        connectionRef.current = null;
        readyRef.current = false;
        setStatus((current) => (current === "Listening" ? "Stopped" : current));
      });

      connection.connect();
      await connection.waitForOpen();

      if (stopRequestedRef.current) {
        capture.stop();
        closeConnection();
        return;
      }

      readyRef.current = true;
      for (const chunk of pendingAudioRef.current) {
        connection.sendMedia(new Uint8Array(chunk));
      }
      pendingAudioRef.current = [];
      setStatus("Listening");
    } catch (error) {
      capture.stop();
      closeConnection();
      setErrorMessage(formatStartError(error));
      setStatus("Stopped");
    } finally {
      setIsStarting(false);
    }
  }, [applyTranscript, closeConnection, isStarting]);

  const stop = useCallback(() => {
    const capture = captureRef.current;
    stopRequestedRef.current = true;
    const wasRecording = capture?.stop() ?? false;
    closeConnection();

    if (!wasRecording && status !== "Listening") {
      return;
    }

    setErrorMessage(null);
    setStatus("Stopped");
  }, [closeConnection, status]);

  return {
    status,
    errorMessage,
    isListening: status === "Listening",
    isStarting,
    start,
    stop,
    finalLines,
    interimLine,
  };
}
