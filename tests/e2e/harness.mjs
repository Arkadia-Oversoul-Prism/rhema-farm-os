import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ||
  "postgresql://rhema:rhema_dev_password@127.0.0.1:5432/rhema_farm_os_test?schema=public";

export const ADMIN = {
  name: "Divine Favour Yusuf (Prestige)",
  email: "prestige@test.local",
  password: "prestige-test-password-123"
};

export const MANAGER = {
  name: "Praise",
  email: "praise@test.local",
  password: "praise-test-password-123"
};

export const AUTH_SECRET = "test-secret-that-is-long-enough-for-nextauth-1234";

export function prepareDatabase() {
  const host = new URL(TEST_DATABASE_URL).hostname;
  if (!["localhost", "127.0.0.1"].includes(host)) {
    throw new Error(`Refusing to reset a non-local database host: ${host}`);
  }
  const env = { ...process.env, DATABASE_URL: TEST_DATABASE_URL };
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    cwd: root,
    env,
    stdio: "pipe"
  });
  execFileSync("npx", ["tsx", "prisma/seed.ts"], {
    cwd: root,
    env: {
      ...env,
      SEED_ORG_NAME: "Rhema Farms",
      SEED_ADMIN_NAME: ADMIN.name,
      SEED_ADMIN_EMAIL: ADMIN.email,
      SEED_ADMIN_PASSWORD: ADMIN.password,
      SEED_MANAGER_NAME: MANAGER.name,
      SEED_MANAGER_EMAIL: MANAGER.email,
      SEED_MANAGER_PASSWORD: MANAGER.password
    },
    stdio: "pipe"
  });
}

export function startApp({ port, env = {} } = {}) {
  const mediaRoot = mkdtempSync(join(tmpdir(), "rhema-media-"));
  const importRoot = mkdtempSync(join(tmpdir(), "rhema-imports-"));
  const child = spawn("npx", ["next", "start", "-p", String(port)], {
    cwd: root,
    detached: true,
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: TEST_DATABASE_URL,
      AUTH_SECRET,
      AUTH_URL: `http://127.0.0.1:${port}`,
      AUTH_TRUST_HOST: "true",
      MEDIA_ROOT: mediaRoot,
      IMPORT_ROOT: importRoot,
      ...env
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  return {
    child,
    mediaRoot,
    importRoot,
    getOutput: () => output,
    stop: () => {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      rmSync(mediaRoot, { recursive: true, force: true });
      rmSync(importRoot, { recursive: true, force: true });
    }
  };
}

export async function waitForApp(baseUrl, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.status === 200) return;
    } catch {
      /* not ready yet */
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  throw new Error(`App did not become ready at ${baseUrl}`);
}

export function createCookieClient(baseUrl) {
  const cookies = new Map();

  const cookieHeader = () =>
    [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");

  const remember = (response) => {
    for (const raw of response.headers.getSetCookie()) {
      const [pair] = raw.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value === "") cookies.delete(name);
      else cookies.set(name, value);
    }
  };

  const request = async (path, init = {}) => {
    const headers = new Headers(init.headers || {});
    if (cookies.size > 0) headers.set("cookie", cookieHeader());
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers, redirect: "manual" });
    remember(response);
    return response;
  };

  const json = async (method, path, body) => {
    const response = await request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    const text = await response.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: response.status, data };
  };

  const signIn = async (email, password) => {
    const csrfResponse = await request("/api/auth/csrf");
    const { csrfToken } = await csrfResponse.json();
    const body = new URLSearchParams({ csrfToken, email, password, callbackUrl: `${baseUrl}/` });
    const response = await request("/api/auth/callback/credentials", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const probe = await request("/api/divisions");
    return { response, authenticated: probe.status === 200 };
  };

  return { request, json, signIn, cookies };
}
