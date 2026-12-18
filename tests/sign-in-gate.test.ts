// The sign-in gate every request passes through before reaching a page or API route.
// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getClaims = vi.fn();
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims } }),
}));

import { updateSession } from "@/lib/supabase/middleware";

const request = (path: string) => new NextRequest(`http://localhost${path}`);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
  getClaims.mockReset();
  getClaims.mockResolvedValue({ data: { claims: null } });
});

describe("sign-in gate with nobody signed in", () => {
  it("answers an API route with the 401 envelope", async () => {
    const res = await updateSession(request("/api/members"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "unauthenticated", message: "Sign in required." },
    });
  });

  it("sends a page to the login screen", async () => {
    const res = await updateSession(request("/members"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost/auth/login");
  });

  it("lets a scheduled job through to the route, which checks its own secret", async () => {
    const res = await updateSession(request("/api/cron/refresh-coords"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("still gates an API route whose name only starts with cron", async () => {
    const res = await updateSession(request("/api/cronjobs"));
    expect(res.status).toBe(401);
  });
});
