export type ClientAudioStartMessage = {
  type: "audio-start";
  sampleRate: number;
  encoding: "linear16";
};

export type ServerReadyMessage = {
  type: "ready";
};

export type ServerErrorMessage = {
  type: "error";
  message: string;
};

export type ServerTranscriptMessage = {
  type: "transcript";
  id: string;
  text: string;
  isFinal: boolean;
  speaker: number | null;
};

export type ServerMessage =
  | ServerReadyMessage
  | ServerErrorMessage
  | ServerTranscriptMessage;

export function isClientAudioStartMessage(
  value: unknown,
): value is ClientAudioStartMessage {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const message = value as Partial<ClientAudioStartMessage>;
  return (
    message.type === "audio-start" &&
    message.encoding === "linear16" &&
    typeof message.sampleRate === "number" &&
    Number.isFinite(message.sampleRate) &&
    message.sampleRate > 0
  );
}
