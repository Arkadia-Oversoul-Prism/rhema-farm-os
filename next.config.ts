import type { NextConfig } from "next";

const importMaxBytes = Number(process.env.AI_IMPORT_MAX_BYTES) || 10 * 1024 * 1024;

const nextConfig: NextConfig = {
  serverExternalPackages: ["argon2"],
  experimental: {
    serverActions: { bodySizeLimit: "12mb" },
    // Route handlers are capped here before they reach the import parser.
    middlewareClientMaxBodySize: importMaxBytes + 2 * 1024 * 1024
  },
  async rewrites() {
    return [{ source: "/.well-known/:path*", destination: "/well-known/:path*" }];
  }
};

export default nextConfig;
