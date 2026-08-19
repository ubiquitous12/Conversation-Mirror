"use client";

import { useEffect, useRef } from "react";
import { useMicrophone, type TranscriptLine } from "../hooks/useMicrophone";
import { useTranscriptPlayback } from "../hooks/useTranscriptPlayback";

export default function Home() {
  const {
    status,
    errorMessage,
    isListening,
    isStarting,
    start,
    stop,
    finalLines,
    interimLine,
  } = useMicrophone();
  const { loadingId, playingId, error: playbackError, play } = useTranscriptPlayback();

  const transcriptEndRef = useRef<HTMLLIElement | null>(null);
  const visibleLines = interimLine ? [...finalLines, interimLine] : finalLines;

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [visibleLines.length, interimLine?.text]);

  return (
    <div className="flex flex-1 flex-col bg-zinc-50 text-zinc-900">
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-2">
            <h1 className="text-3xl font-semibold tracking-tight">
              Conversation Mirror
            </h1>
            <StatusIndicator status={status} />
            {errorMessage ? (
              <p className="text-sm text-red-600" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </div>

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                void start();
              }}
              disabled={isListening || isStarting}
              className="rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isStarting ? "Starting…" : "Start Conversation"}
            </button>
            <button
              type="button"
              onClick={stop}
              disabled={!isListening}
              className="rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Stop
            </button>
          </div>
        </header>

        <section
          aria-label="Conversation transcript"
          className="flex min-h-0 flex-1 flex-col gap-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm"
        >
          <h2 className="text-sm font-medium uppercase tracking-wide text-zinc-500">
            Transcript
          </h2>

          {visibleLines.length === 0 ? (
            <p className="px-3 py-6 text-sm text-zinc-500">
              Start a conversation to see live transcription.
            </p>
          ) : (
            <ul className="flex flex-1 flex-col gap-3 overflow-y-auto">
              {visibleLines.map((line, index) => {
                const isInterim = Boolean(interimLine && line.id === interimLine.id);
                const isLast = index === visibleLines.length - 1;

                return (
                  <li key={line.id} ref={isLast ? transcriptEndRef : null}>
                    <TranscriptItem
                      line={line}
                      isInterim={isInterim}
                      isLoading={loadingId === line.id}
                      isPlaying={playingId === line.id}
                      errorMessage={
                        playbackError?.id === line.id ? playbackError.message : null
                      }
                      onPlay={() => {
                        void play(line.id, line.text);
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}

function TranscriptItem({
  line,
  isInterim,
  isLoading,
  isPlaying,
  errorMessage,
  onPlay,
}: {
  line: TranscriptLine;
  isInterim: boolean;
  isLoading: boolean;
  isPlaying: boolean;
  errorMessage: string | null;
  onPlay: () => void;
}) {
  const playLabel = isLoading ? "Loading…" : isPlaying ? "Playing" : "Play";

  return (
    <div
      className={`rounded-lg px-3 py-3 ${isInterim ? "opacity-70" : ""}`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {line.speaker ? (
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-zinc-500">
              {line.speaker}
            </span>
          ) : null}
          <p
            className={`text-base leading-relaxed ${
              isInterim ? "text-zinc-500 italic" : "text-zinc-800"
            }`}
          >
            {line.text}
          </p>
        </div>

        {isInterim ? null : (
          <button
            type="button"
            onClick={onPlay}
            disabled={isLoading || isPlaying}
            className="shrink-0 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {playLabel}
          </button>
        )}
      </div>

      {errorMessage ? (
        <p className="mt-2 text-xs text-red-600" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}

function StatusIndicator({
  status,
}: {
  status: "Idle" | "Listening" | "Stopped";
}) {
  const color =
    status === "Listening"
      ? "bg-emerald-500"
      : status === "Stopped"
        ? "bg-amber-500"
        : "bg-zinc-400";

  return (
    <p className="flex items-center gap-2 text-sm text-zinc-600">
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${color}`} />
      <span>
        Status: <span className="font-medium text-zinc-900">{status}</span>
      </span>
    </p>
  );
}
