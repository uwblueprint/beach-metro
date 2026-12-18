import { describe, expect, it } from "vitest";

import { rowsMatchIssueBundles } from "@/lib/bundle-labels";

describe("rowsMatchIssueBundles", () => {
  it("matches when the route's rows are the issue's bundles one for one", () => {
    expect(rowsMatchIssueBundles([50, 25], [{ papers: 50 }, { papers: 25 }])).toBe(true);
  });

  it("refuses a route split differently from the issue it is going out in", () => {
    expect(rowsMatchIssueBundles([25, 25], [{ papers: 50 }])).toBe(false);
    expect(rowsMatchIssueBundles([25, 50], [{ papers: 50 }, { papers: 25 }])).toBe(false);
  });

  it("refuses a route with no bundles in the open issue", () => {
    expect(rowsMatchIssueBundles([50], undefined)).toBe(false);
  });
});
