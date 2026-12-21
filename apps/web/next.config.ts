import path from "node:path";
import type { NextConfig } from "next";
import {
  EMBED_HEADERS_SOURCE,
  NON_EMBED_HEADERS_SOURCE,
  embedBaseSecurityHeaders,
  securityHeaders,
} from "./lib/security-headers";

const nextConfig: NextConfig = {
  output: "standalone",
  // Monorepo: trace files from the repository root so workspace packages are included.
  outputFileTracingRoot: path.join(__dirname, "../.."),
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: NON_EMBED_HEADERS_SOURCE, headers: [...securityHeaders] },
      { source: EMBED_HEADERS_SOURCE, headers: [...embedBaseSecurityHeaders] },
    ];
  },
};

export default nextConfig;
