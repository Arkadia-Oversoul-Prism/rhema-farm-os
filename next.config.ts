import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["argon2"],
  experimental: {
    serverActions: { bodySizeLimit: "12mb" }
  }
};

export default nextConfig;
