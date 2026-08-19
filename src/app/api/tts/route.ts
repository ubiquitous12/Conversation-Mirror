import { ElevenLabsClient, ElevenLabsError } from "@elevenlabs/elevenlabs-js";

export const runtime = "nodejs";

const MAX_TEXT_LENGTH = 5000;
const TTS_MODEL_ID = "eleven_flash_v2_5";
const DEFAULT_VOICE_ID = "Xb7hH8MSUJpSbSDYk0k2";

export async function POST(request: Request) {
  const apiKey = process.env.ELEVENLABS_API_KEY;

  if (!apiKey) {
    return Response.json(
      {
        error:
          "Missing ELEVENLABS_API_KEY. Add it to .env.local and restart the server.",
      },
      { status: 500 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be JSON." }, { status: 400 });
  }

  const text =
    typeof body === "object" &&
    body !== null &&
    "text" in body &&
    typeof body.text === "string"
      ? body.text.trim()
      : "";

  if (!text) {
    return Response.json({ error: "Transcript text is required." }, { status: 400 });
  }

  if (text.length > MAX_TEXT_LENGTH) {
    return Response.json(
      { error: `Transcript text must be ${MAX_TEXT_LENGTH} characters or fewer.` },
      { status: 400 },
    );
  }

  const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_VOICE_ID;

  try {
    const elevenlabs = new ElevenLabsClient({ apiKey });
    const audio = await elevenlabs.textToSpeech.convert(voiceId, {
      text,
      modelId: TTS_MODEL_ID,
      outputFormat: "mp3_44100_128",
    });

    return new Response(audio, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message = formatElevenLabsError(error);
    const status =
      error instanceof ElevenLabsError && error.statusCode
        ? error.statusCode
        : 502;

    return Response.json({ error: message }, { status });
  }
}

function formatElevenLabsError(error: unknown): string {
  if (error instanceof ElevenLabsError) {
    return error.message || "ElevenLabs could not generate speech.";
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Failed to generate speech.";
}
