// One full office cycle through the services the screens call, against a local
// Supabase database: people and routes go in, an issue goes out with printed
// labels, pay is locked and paid, and the CSV and overview report what was paid.
// Self-skips unless SUPABASE_DB_URL and SUPABASE_SECRET_KEY are set and the
// schema is pushed. Every row created here is deleted in afterAll.
// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";

const HAS_ENV = Boolean(process.env.SUPABASE_DB_URL && process.env.SUPABASE_SECRET_KEY);

async function schemaReady(): Promise<boolean> {
  if (!HAS_ENV) return false;
  try {
    const { error } = await createAdminClient().from("captains").select("id").limit(1);
    if (error) {
      console.warn(`[integration] skipping office cycle suite — ${error.message}.`);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const RUN = await schemaReady();

const services = RUN
  ? {
      captains: await import("@/lib/services/captains"),
      volunteers: await import("@/lib/services/volunteers"),
      routes: await import("@/lib/services/routes"),
      years: await import("@/lib/services/financial-years"),
      issues: await import("@/lib/services/issues"),
      payouts: await import("@/lib/services/payouts"),
      labels: await import("@/lib/services/labels"),
      overview: await import("@/lib/services/overview"),
    }
  : null;

const S = () => services!;
const TAG = `ITCYCLE-${crypto.randomUUID().slice(0, 8)}`;
const ids = {
  captainIds: [] as string[],
  territoryIds: [] as string[],
  volunteerIds: [] as string[],
  routeIds: [] as string[],
  yearIds: [] as string[],
  addressIds: [] as string[],
};

async function makeCaptain(label: string, payRate: number) {
  const captain = await S().captains.createCaptainRecord({
    displayName: `IT ${TAG} ${label}`,
    firstName: "IT",
    lastName: `${TAG} ${label}`,
    email: `${TAG.toLowerCase()}-${label.toLowerCase()}@example.com`,
    phone: "416-555-0110",
    payType: "bundle",
    payRate,
    payCadence: "biweekly",
    startDate: "2026-01-01",
    endDate: null,
    note: null,
  });
  ids.captainIds.push(captain.id);
  ids.territoryIds.push(captain.territory!.id);
  return captain;
}

describe.skipIf(!RUN)("an office cycle from roster to paid", () => {
  it("prints, locks, pays, exports and reports the same bundles", async () => {
    const captain = await makeCaptain("Captain", 1.25);
    const other = await makeCaptain("Other", 1);

    // A volunteer walking a 75-paper street (bundles of 50 and 25), plus one
    // 50-paper drop the captain carries: three bundles at $1.25.
    const volunteer = await S().volunteers.createVolunteerRecord({
      displayName: `IT ${TAG} Volunteer`,
      firstName: "IT",
      lastName: `${TAG} Volunteer`,
      email: `${TAG.toLowerCase()}-vol@example.com`,
      phone: "416-555-0111",
      address: { addressLines: [`9 ${TAG} Way`] },
      captainTerritoryId: captain.territory!.id,
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    ids.volunteerIds.push(volunteer.id);
    ids.addressIds.push(volunteer.address.id);
    const street = await S().routes.createRouteRecord({
      startAddress: { addressLines: [`1 ${TAG} Way`] },
      endAddress: { addressLines: [`99 ${TAG} Way`] },
      streetName: `${TAG} Way`,
      side: null,
      assignedVolunteerId: volunteer.id,
      houseCount: 30,
      bundles: [{ papers: 50 }, { papers: 25 }],
      note: null,
    });
    ids.routeIds.push(street.id);
    ids.addressIds.push(street.startAddress.id, street.endAddress.id);
    const drop = await S().routes.createRouteRecord({
      streetName: `${TAG} Plaza`,
      startAddress: { addressLines: [`5 ${TAG} Plaza`] },
      endAddress: { addressLines: [`5 ${TAG} Plaza`] },
      houseCount: 0,
      bundles: [{ papers: 50 }],
      assignedCaptainId: captain.id,
    });
    ids.routeIds.push(drop.id);
    ids.addressIds.push(drop.startAddress.id);

    const year = await S().years.createYear({ name: `${TAG} year`, startDate: "2026-03-01" });
    ids.yearIds.push(year.id);
    const [issue] = await S().issues.createIssuesBatch(year.id, {
      issues: [{ name: `${TAG} issue`, date: "2026-06-09" }],
    });
    const cell = async () =>
      (await S().payouts.listPayouts(issue.id)).find((p) => p.captainId === captain.id)!;
    expect((await cell()).calculatedAmount).toBe(3.75);

    // The label sheet lists both deliveries; printing them marks all three labelled.
    const mine = async () =>
      (await S().labels.listLabels(issue.id)).groups
        .flatMap((g) => g.routes)
        .filter((r) => r.routeId === street.id || r.routeId === drop.id);
    const before = await mine();
    expect(before.map((r) => r.bundleCount).sort()).toEqual([1, 2]);
    const bundles = before.flatMap((r) =>
      r.bundles.map((b) => ({ deliveryId: r.deliveryId, bundleIndex: b.bundleIndex })),
    );
    const exported = await S().labels.exportLabelSheet({
      bundles,
      issueId: issue.id,
      markLabelled: true,
    });
    expect(exported.labelCount).toBe(3);
    expect((await mine()).every((r) => r.labelledCount === r.bundleCount)).toBe(true);

    // Lock on bundling day freezes $3.75. Moving the volunteer to another captain
    // afterwards moves the live calculation but not the frozen pay.
    await S().issues.lockIssue(issue.id);
    await S().volunteers.updateVolunteerRecord(volunteer.id, {
      captainTerritoryId: other.territory!.id,
    });
    const locked = await cell();
    expect(locked.calculatedAmount).toBe(1.25);
    expect(locked.effectiveAmount).toBe(3.75);

    await S().payouts.markPayoutPaid(locked.id);
    const { csv } = await S().years.exportYearCsv(year.id);
    expect(csv).toContain("3.75 (paid)");

    // The issue carries every active route in the database, not only this test's,
    // so the overview's papers are checked against the label sheet's for the same issue.
    const sheetPapers = (await S().labels.listLabels(issue.id)).groups
      .flatMap((g) => g.routes)
      .reduce((sum, r) => sum + r.papers, 0);
    expect(sheetPapers).toBeGreaterThanOrEqual(125);
    const overview = await S().overview.getOverview({ yearId: year.id, period: "ytd" });
    expect(overview.papersPerIssue.find((p) => p.issueId === issue.id)?.papers).toBe(sheetPapers);
    expect(overview.captainPayments.find((l) => l.captainId === captain.id)?.amount).toBe(3.75);
  });

  afterAll(async () => {
    if (!RUN) return;
    const client = createAdminClient();
    // FK-safe order; each year cascades its issues, payouts, deliveries and labels.
    for (const id of ids.yearIds) await client.from("financial_years").delete().eq("id", id);
    if (ids.routeIds.length > 0) {
      await client.from("route_deliveries").delete().in("route_id", ids.routeIds);
      await client.from("volunteer_routes").delete().in("id", ids.routeIds);
    }
    for (const id of ids.volunteerIds) await client.from("volunteers").delete().eq("id", id);
    for (const id of ids.addressIds) await client.from("addresses").delete().eq("id", id);
    if (ids.captainIds.length > 0) {
      await client.from("captain_payouts").delete().in("captain_id", ids.captainIds);
    }
    for (const id of ids.territoryIds) {
      await client.from("captain_territories").delete().eq("id", id);
    }
    for (const id of ids.captainIds) await client.from("captains").delete().eq("id", id);
  });
});
