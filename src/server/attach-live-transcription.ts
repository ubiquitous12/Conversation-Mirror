import { DeepgramClient } from "@deepgram/sdk";
import type { IncomingMessage } from "http";
import type { Server as HttpServer } from "http";
import type { Duplex } from "stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  isClientAudioStartMessage,
  type ServerMessage,
} from "../lib/live-messages";

const LIVE_PATH = "/api/live";

function sendJson(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }
  socket.send(JSON.stringify(message));
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return Buffer.from(data);
}

function speakerFromUnknown(value: unknown): number | null {
  if (typeof value !== "object" || value === null || !("words" in value)) {
    return null;
  }

  const words = (value as { words?: Array<{ speaker?: number }> }).words;
  if (!Array.isArray(words) || words.length === 0) {
    return null;
  }

  const speaker = words.find((word) => typeof word.speaker === "number")?.speaker;
  return typeof speaker === "number" ? speaker : null;
}

export function attachLiveTranscription(
  server: HttpServer,
  handleUpgrade: (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => Promise<void>,
): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const { pathname } = new URL(
      request.url ?? "/",
      `http://${request.headers.host ?? "localhost"}`,
    );

    if (pathname === LIVE_PATH) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
      return;
    }

    void handleUpgrade(request, socket, head);
  });

  wss.on("connection", (clientSocket: WebSocket) => {
    void handleClientConnection(clientSocket);
  });
}

async function handleClientConnection(clientSocket: WebSocket): Promise<void> {
  const apiKey = process.env.DEEPGRAM_API_KEY;

  if (!apiKey) {
    sendJson(clientSocket, {
      type: "error",
      message:
        "Missing DEEPGRAM_API_KEY. Add it to .env.local and restart the server.",
    });
    clientSocket.close();
    return;
  }

  const pendingAudio: Buffer[] = [];
  let closed = false;
  let connecting = false;
  let deepgram:
    | Awaited<ReturnType<DeepgramClient["listen"]["v2"]["connect"]>>
    | null = null;

  const cleanup = () => {
    if (closed) {
      return;
    }
    closed = true;

    try {
      deepgram?.sendCloseStream({ type: "CloseStream" });
    } catch {
      // Connection may already be closed.
    }

    try {
      deepgram?.close();
    } catch {
      // Connection may already be closed.
    }

    deepgram = null;

    if (
      clientSocket.readyState === WebSocket.OPEN ||
      clientSocket.readyState === WebSocket.CONNECTING
    ) {
      clientSocket.close();
    }
  };

  const startDeepgram = async (sampleRate: number) => {
    if (closed || deepgram || connecting) {
      return;
    }

    connecting = true;

    const client = new DeepgramClient({
      apiKey,
      reconnect: false,
    });

    const connection = await client.listen.v2.connect({
      model: "flux-general-en",
      encoding: "linear16",
      sample_rate: sampleRate,
      Authorization: `Token ${apiKey}`,
    });

    connection.on("message", (message) => {
      if (closed) {
        return;
      }

      if (message.type === "Error") {
        sendJson(clientSocket, {
          type: "error",
          message: message.description || message.code || "Deepgram reported a fatal error.",
        });
        cleanup();
        return;
      }

      if (message.type !== "TurnInfo") {
        return;
      }

      const text = message.transcript?.trim();
      if (!text) {
        return;
      }

      sendJson(clientSocket, {
        type: "transcript",
        id: `turn-${message.turn_index}`,
        text,
        isFinal: message.event === "EndOfTurn",
        speaker: speakerFromUnknown(message),
      });
    });

    connection.on("error", (error) => {
      if (closed) {
        return;
      }
      sendJson(clientSocket, {
        type: "error",
        message: error.message || "Deepgram connection error.",
      });
      cleanup();
    });

    connection.on("close", () => {
      cleanup();
    });

    connection.connect();
    await connection.waitForOpen();

    if (closed) {
      connecting = false;
      connection.close();
      return;
    }

    connecting = false;
    deepgram = connection;

    for (const chunk of pendingAudio) {
      connection.sendMedia(chunk);
    }
    pendingAudio.length = 0;

    sendJson(clientSocket, { type: "ready" });
  };

  clientSocket.on("message", (data, isBinary) => {
    if (closed) {
      return;
    }

    if (!isBinary) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(toBuffer(data).toString("utf8"));
      } catch {
        sendJson(clientSocket, {
          type: "error",
          message: "Received invalid JSON from the browser.",
        });
        return;
      }

      if (!isClientAudioStartMessage(parsed)) {
        return;
      }

      void startDeepgram(parsed.sampleRate).catch((error: unknown) => {
        connecting = false;
        const message =
          error instanceof Error
            ? error.message
            : "Failed to connect to Deepgram.";
        sendJson(clientSocket, { type: "error", message });
        cleanup();
      });
      return;
    }

    const buffer = toBuffer(data);

    if (!deepgram) {
      pendingAudio.push(buffer);
      return;
    }

    deepgram.sendMedia(buffer);
  });

  clientSocket.on("close", cleanup);
  clientSocket.on("error", cleanup);
}
