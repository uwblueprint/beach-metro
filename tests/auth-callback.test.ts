// The email-link callback that signs someone in and forwards them on.
// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession: async () => ({ error: null }) } }),
}));

import { GET } from "@/app/auth/callback/route";

const forward = async (next: string) =>
  (
    await GET(
      new Request(`http://localhost/auth/callback?code=abc&next=${encodeURIComponent(next)}`),
    )
  ).headers.get("location");

describe("auth callback", () => {
  it("forwards to a path on this site", async () => {
    expect(await forward("/auth/update-password")).toBe("http://localhost/auth/update-password");
  });

  it("sends anything that would leave the site to the home page instead", async () => {
    for (const next of ["@evil.com", "//evil.com", "/\\evil.com", "https://evil.com"]) {
      expect(await forward(next)).toBe("http://localhost/");
    }
  });
});
