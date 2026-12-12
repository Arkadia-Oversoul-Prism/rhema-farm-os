import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: "ADMIN" | "EXECUTIVE" | "OPERATIONS_MANAGER" | "MARKETING";
    } & DefaultSession["user"];
  }

  interface User {
    role?: "ADMIN" | "EXECUTIVE" | "OPERATIONS_MANAGER" | "MARKETING";
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    uid?: string;
    role?: string;
  }
}
