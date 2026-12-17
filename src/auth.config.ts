import type { NextAuthConfig } from "next-auth";

// Edge-safe: must not import Prisma or argon2.
export const authConfig = {
  session: { strategy: "jwt", maxAge: 8 * 60 * 60 },
  pages: { signIn: "/login" },
  callbacks: {
    authorized({ auth, request }) {
      const path = request.nextUrl.pathname;
      if (
        path === "/login" ||
        path.startsWith("/api/auth") ||
        path === "/api/health" ||
        path.startsWith("/.well-known/") ||
        path.startsWith("/docs/")
      ) {
        return true;
      }
      // API routes answer 401/403 themselves so clients get JSON, not a redirect.
      if (path.startsWith("/api/")) return true;
      return Boolean(auth?.user);
    },
    jwt({ token, user }) {
      if (user) {
        token.uid = user.id;
        token.role = (user as { role?: string }).role;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.uid as string;
        session.user.role = token.role as "ADMIN" | "EXECUTIVE" | "OPERATIONS_MANAGER" | "MARKETING";
      }
      return session;
    }
  },
  providers: []
} satisfies NextAuthConfig;
