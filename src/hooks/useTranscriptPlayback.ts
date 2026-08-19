"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type PlaybackError = {
  id: string;
  message: string;
};

export function useTranscriptPlayback() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);

  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [error, setError] = useState<PlaybackError | null>(null);

  const stopPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audioRef.current = null;
    }

    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    setPlayingId(null);
  }, []);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      stopPlayback();
    };
  }, [stopPlayback]);

  const play = useCallback(
    async (id: string, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        setError({ id, message: "This transcript line is empty." });
        return;
      }

      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      stopPlayback();
      setError(null);
      setLoadingId(id);

      try {
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: trimmed }),
        });

        if (requestId !== requestIdRef.current) {
          return;
        }

        if (!response.ok) {
          let message = "Could not generate speech for this line.";
          try {
            const payload = (await response.json()) as { error?: string };
            if (payload.error) {
              message = payload.error;
            }
          } catch {
            // Keep the default message when the body is not JSON.
          }
          setError({ id, message });
          return;
        }

        const blob = await response.blob();
        if (requestId !== requestIdRef.current) {
          return;
        }

        const objectUrl = URL.createObjectURL(blob);
        objectUrlRef.current = objectUrl;

        const audio = new Audio(objectUrl);
        audioRef.current = audio;
        audio.onended = () => {
          if (requestId !== requestIdRef.current) {
            return;
          }
          stopPlayback();
        };
        audio.onerror = () => {
          if (requestId !== requestIdRef.current) {
            return;
          }
          setError({ id, message: "The generated audio could not be played." });
          stopPlayback();
        };

        setPlayingId(id);
        await audio.play();
      } catch (caught) {
        if (requestId !== requestIdRef.current) {
          return;
        }
        setError({
          id,
          message:
            caught instanceof Error
              ? caught.message
              : "Could not generate speech for this line.",
        });
        stopPlayback();
      } finally {
        if (requestId === requestIdRef.current) {
          setLoadingId(null);
        }
      }
    },
    [stopPlayback],
  );

  return {
    loadingId,
    playingId,
    error,
    play,
  };
}
