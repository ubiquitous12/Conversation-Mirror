import { createServer } from "http";
import { loadEnvConfig } from "@next/env";
import next from "next";
import { attachLiveTranscription } from "./src/server/attach-live-transcription";

loadEnvConfig(process.cwd());

const port = parseInt(process.env.PORT || "3000", 10);
const hostname = process.env.HOSTNAME || "localhost";
const dev = process.env.NODE_ENV !== "production";

async function main() {
  const app = next({ dev, hostname, port });
  const handle = app.getRequestHandler();

  await app.prepare();

  const handleUpgrade = app.getUpgradeHandler();
  const server = createServer((req, res) => {
    void handle(req, res);
  });

  attachLiveTranscription(server, handleUpgrade);

  server.listen(port, () => {
    console.log(
      `> Ready on http://${hostname}:${port} as ${dev ? "development" : process.env.NODE_ENV}`,
    );
  });
}

main().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
