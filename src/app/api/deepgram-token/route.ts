import { DeepgramClient, DeepgramError } from "@deepgram/sdk";

export const runtime = "nodejs";

const TOKEN_TTL_SECONDS = 60;

function cannotGrantTokens(error: unknown): boolean {
  if (error instanceof DeepgramError && error.statusCode === 403) {
    return true;
  }

  const message = error instanceof Error ? error.message : "";
  return message.includes("FORBIDDEN") || message.includes("Insufficient permissions");
}

export async function POST() {
  const apiKey = process.env.DEEPGRAM_API_KEY;

  if (!apiKey) {
    return Response.json(
      {
        error:
          "Missing DEEPGRAM_API_KEY. Add it in Vercel Environment Variables (and .env.local locally).",
      },
      { status: 500 },
    );
  }

  try {
    const client = new DeepgramClient({ apiKey });
    const tokenResponse = await client.auth.v1.tokens.grant({
      ttl_seconds: TOKEN_TTL_SECONDS,
    });

    if (!tokenResponse.access_token) {
      return Response.json(
        { error: "Deepgram did not return an access token." },
        { status: 502 },
      );
    }

    return Response.json(
      { accessToken: tokenResponse.access_token },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    if (cannotGrantTokens(error)) {
      // Keys without Member (or higher) cannot mint JWTs. The listen key still
      // works for browser WebSockets, which is enough for local + Vercel.
      return Response.json(
        { apiKey },
        {
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    const message =
      error instanceof Error && error.message
        ? error.message
        : "Failed to create a Deepgram access token.";

    return Response.json({ error: message }, { status: 502 });
  }
}
