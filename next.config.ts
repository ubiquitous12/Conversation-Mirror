import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@elevenlabs/elevenlabs-js", "@deepgram/sdk"],
};

export default nextConfig;
