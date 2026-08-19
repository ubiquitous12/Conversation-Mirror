"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MicrophoneCapture,
  MicrophoneError,
} from "../lib/microphone";
import type { ServerMessage, ServerTranscriptMessage } from "../lib/live-messages";

export type ConversationStatus = "Idle" | "Listening" | "Stopped";

export type TranscriptLine = {
  id: string;
  speaker: string | null;
  text: string;
};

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

function liveSocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/live`;
}

function formatSpeaker(speaker: number | null): string | null {
  return speaker == null ? null : `Speaker ${speaker}`;
}

function waitForSocketOpen(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.OPEN) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("Could not connect to the transcription server."));
    };
    const cleanup = () => {
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onError);
    };
    socket.addEventListener("open", onOpen);
    socket.addEventListener("error", onError);
  });
}

export function useMicrophone() {
  const captureRef = useRef<MicrophoneCapture | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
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

  const closeSocket = useCallback(() => {
    readyRef.current = false;
    pendingAudioRef.current = [];
    const socket = socketRef.current;
    socketRef.current = null;
    if (!socket) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close();
    }
  }, []);

  useEffect(() => {
    const capture = new MicrophoneCapture({
      onReady: ({ sampleRate }) => {
        const socket = socketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
          return;
        }
        socket.send(
          JSON.stringify({
            type: "audio-start",
            sampleRate,
            encoding: "linear16",
          }),
        );
      },
      onPcmChunk: (chunk) => {
        const socket = socketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) {
          return;
        }
        if (!readyRef.current) {
          pendingAudioRef.current.push(chunk);
          return;
        }
        socket.send(chunk);
      },
      onError: (error) => {
        setErrorMessage(formatMicrophoneError(error));
        setStatus("Stopped");
        captureRef.current?.stop();
        closeSocket();
      },
    });

    captureRef.current = capture;

    return () => {
      stopRequestedRef.current = true;
      capture.stop();
      captureRef.current = null;
      closeSocket();
    };
  }, [closeSocket]);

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

    const socket = new WebSocket(liveSocketUrl());
    socket.binaryType = "arraybuffer";
    socketRef.current = socket;

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") {
        return;
      }

      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }

      if (message.type === "ready") {
        readyRef.current = true;
        for (const chunk of pendingAudioRef.current) {
          socket.send(chunk);
        }
        pendingAudioRef.current = [];
        return;
      }

      if (message.type === "error") {
        setErrorMessage(message.message);
        setStatus("Stopped");
        captureRef.current?.stop();
        closeSocket();
        return;
      }

      if (message.type === "transcript") {
        applyTranscript(message);
      }
    };

    socket.onerror = () => {
      if (stopRequestedRef.current) {
        return;
      }
      setErrorMessage("Lost the connection to the transcription server.");
      setStatus("Stopped");
      captureRef.current?.stop();
      closeSocket();
    };

    socket.onclose = () => {
      if (stopRequestedRef.current) {
        return;
      }
      captureRef.current?.stop();
      socketRef.current = null;
      readyRef.current = false;
      setStatus((current) => (current === "Listening" ? "Stopped" : current));
    };

    try {
      await waitForSocketOpen(socket);
      await capture.start();
      setStatus("Listening");
    } catch (error) {
      capture.stop();
      closeSocket();

      const micError =
        error instanceof MicrophoneError
          ? error
          : new MicrophoneError(
              "unknown",
              error instanceof Error ? error.message : "Failed to start recording.",
            );

      setErrorMessage(formatMicrophoneError(micError));
      setStatus("Stopped");
    } finally {
      setIsStarting(false);
    }
  }, [applyTranscript, closeSocket, isStarting]);

  const stop = useCallback(() => {
    const capture = captureRef.current;
    stopRequestedRef.current = true;
    const wasRecording = capture?.stop() ?? false;
    closeSocket();

    if (!wasRecording && status !== "Listening") {
      return;
    }

    setErrorMessage(null);
    setStatus("Stopped");
  }, [closeSocket, status]);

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
