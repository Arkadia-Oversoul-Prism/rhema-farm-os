import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["argon2"],
  experimental: {
    serverActions: { bodySizeLimit: "12mb" }
  },
  async rewrites() {
    return [{ source: "/.well-known/:path*", destination: "/well-known/:path*" }];
  }
};

export default nextConfig;
