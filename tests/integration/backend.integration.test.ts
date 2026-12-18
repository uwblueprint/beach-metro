// End-to-end business-invariant tests against a local Supabase database, through
// the service layer. They self-skip unless SUPABASE_DB_URL and SUPABASE_SECRET_KEY
// are set in .env.local AND the schema has been pushed (pnpm db:push).
// Every row created here is deleted in afterAll.
// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";

import { ServiceError } from "@/lib/api/errors";
import { createAdminClient } from "@/lib/supabase/admin";

const HAS_ENV = Boolean(process.env.SUPABASE_DB_URL && process.env.SUPABASE_SECRET_KEY);

// Env present isn't enough — the schema must actually be reachable (pushed).
// Probe one table so a fresh project skips cleanly instead of failing 40 ways.
async function schemaReady(): Promise<boolean> {
  if (!HAS_ENV) return false;
  try {
    const { error } = await createAdminClient().from("captains").select("id").limit(1);
    if (error) {
      console.warn(
        `[integration] skipping — schema not reachable (${error.message}). Run pnpm db:push.`,
      );
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const RUN = await schemaReady();

// Import services lazily so a missing env never breaks the unit-only run.
const services = RUN
  ? {
      captains: await import("@/lib/services/captains"),
      volunteers: await import("@/lib/services/volunteers"),
      routes: await import("@/lib/services/routes"),
      years: await import("@/lib/services/financial-years"),
      issues: await import("@/lib/services/issues"),
      payouts: await import("@/lib/services/payouts"),
      deliveries: await import("@/lib/services/deliveries"),
    }
  : null;

const S = () => services!;
const created = {
  captainIds: [] as string[],
  volunteerIds: [] as string[],
  routeIds: [] as string[],
  yearIds: [] as string[],
  addressIds: [] as string[],
};

async function expectServiceError(promise: Promise<unknown>, status: number): Promise<void> {
  try {
    await promise;
    expect.unreachable(`expected a ${status} ServiceError`);
  } catch (err) {
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).status).toBe(status);
  }
}

describe.skipIf(!RUN)("backend business invariants (local DB)", () => {
  // Shared scenario state, built up across sequential tests.
  let bundleCaptainId: string; // pay: bundle @ 1.25
  let dropCaptainId: string; // pay: drop @ 2.00
  let territoryId: string;
  let volunteerId: string;
  let routeId: string;
  let vacantRouteId: string;
  let yearId: string;
  let issueId: string;
  let deliveryId: string;
  let bundlePayoutId: string;
  let dropPayoutId: string;

  it("creates captains with their 1:1 territories", async () => {
    const c1 = await S().captains.createCaptainRecord({
      displayName: `IT BundleCaptain`,
      firstName: "IT",
      lastName: "BundleCaptain",
      email: "it-bundle@example.com",
      phone: "416-555-0001",
      payType: "bundle",
      payRate: 1.25,
      payCadence: "biweekly",
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    const c2 = await S().captains.createCaptainRecord({
      displayName: `IT DropCaptain`,
      firstName: "IT",
      lastName: "DropCaptain",
      email: "it-drop@example.com",
      phone: "416-555-0002",
      payType: "drop",
      payRate: 2,
      payCadence: "biweekly",
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    created.captainIds.push(c1.id, c2.id);
    bundleCaptainId = c1.id;
    dropCaptainId = c2.id;
    expect(c1.territory).not.toBeNull();
    territoryId = c1.territory!.id;
  });

  it("creates a volunteer in the bundle captain's territory and routes", async () => {
    const v = await S().volunteers.createVolunteerRecord({
      displayName: `IT Volunteer`,
      firstName: "IT",
      lastName: "Volunteer",
      email: "it-volunteer@example.com",
      phone: "416-555-0003",
      address: { addressLines: ["12 Integration Ave"] },
      captainTerritoryId: territoryId,
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    volunteerId = v.id;
    created.volunteerIds.push(v.id);
    created.addressIds.push(v.address.id);
    expect(v.status).toBe("active");
    expect(v.territory?.id).toBe(territoryId);

    const r = await S().routes.createRouteRecord({
      startAddress: { addressLines: ["1 Integration St"] },
      endAddress: { addressLines: ["99 Integration St"] },
      streetName: "Integration St",
      side: "NORTH",
      assignedVolunteerId: volunteerId,
      houseCount: 60,
      papers: 130,
      note: null,
    });
    routeId = r.id;
    created.routeIds.push(r.id);
    created.addressIds.push(r.startAddress.id, r.endAddress.id);
    expect(r.lifecycle).toBe("assigned");
    expect(r.captain?.id).toBe(bundleCaptainId);

    const vacant = await S().routes.createRouteRecord({
      startAddress: { addressLines: ["2 Vacant Rd"] },
      endAddress: { addressLines: ["50 Vacant Rd"] },
      streetName: "Vacant Rd",
      side: null,
      assignedVolunteerId: null,
      houseCount: 20,
      papers: 40,
      note: null,
    });
    vacantRouteId = vacant.id;
    created.routeIds.push(vacant.id);
    created.addressIds.push(vacant.startAddress.id, vacant.endAddress.id);
    expect(vacant.lifecycle).toBe("vacant");
  });

  it("creates an issue born Open with seeded deliveries and payout cells", async () => {
    const year = await S().years.createYear({
      name: `IT ${crypto.randomUUID().slice(0, 8)}`,
      startDate: "2026-03-01",
    });
    yearId = year.id;
    created.yearIds.push(year.id);

    const [issue] = await S().issues.createIssuesBatch(yearId, {
      issues: [{ name: "IT Issue 1", date: "2026-07-09" }],
    });
    issueId = issue.id;
    expect(issue.status).toBe("open");

    // Issue creation is global (every currently-carried route gets seeded), so
    // seed.sql's own active routes (Marcus x2, Sofia) also get delivery rows
    // here alongside ours — find ours by routeId rather than assuming exclusivity.
    const deliveries = await S().deliveries.listDeliveries(issueId);
    const ourDelivery = deliveries.find((d) => d.routeId === routeId)!;
    expect(ourDelivery).toBeDefined();
    expect(ourDelivery.paperCount).toBe(130);
    expect(ourDelivery.bundles).toEqual([
      { papers: 50 },
      { papers: 50 },
      { papers: 25 },
      { papers: 5 },
    ]);
    expect(ourDelivery.bundleCount).toBe(4);
    deliveryId = ourDelivery.id;

    // Cells for every active captain (seed's 3 + our 2); live calc ran on ours:
    // 4 bundles × 1.25 = 5.00.
    const payouts = await S().payouts.listPayouts(issueId);
    const bundleCell = payouts.find((p) => p.captainId === bundleCaptainId)!;
    const dropCell = payouts.find((p) => p.captainId === dropCaptainId)!;
    expect(bundleCell.calculatedAmount).toBe(5);
    expect(bundleCell.effectiveAmount).toBe(5);
    expect(dropCell.calculatedAmount).toBe(0);
    bundlePayoutId = bundleCell.id;
    dropPayoutId = dropCell.id;

    // Self-consistent: papersToOrder must equal the sum of every delivery's
    // paperCount for the issue (seed's routes included), not just ours.
    const expectedTotal = deliveries.reduce((sum, d) => sum + d.paperCount, 0);
    expect((await S().issues.papersToOrder(issueId)).total).toBe(expectedTotal);
  });

  it("delivery edits reseed the split and re-run the live calc", async () => {
    const d = await S().deliveries.updateDeliveryRecord(deliveryId, { paperCount: 70 });
    expect(d.bundles).toEqual([{ papers: 50 }, { papers: 20 }]); // reseeded
    expect(d.bundleCount).toBe(2);

    let cell = await S().payouts.getPayout(bundlePayoutId);
    expect(cell.calculatedAmount).toBe(2.5); // 2 × 1.25

    // Manual bundle breakdown (irregular split) — count still derives.
    const manual = await S().deliveries.updateDeliveryRecord(deliveryId, {
      bundles: [{ papers: 40 }, { papers: 30 }],
    });
    expect(manual.paperCount).toBe(70);
    expect(manual.bundleCount).toBe(2);

    // Mismatched bundles rejected (422).
    await expectServiceError(
      S().deliveries.updateDeliveryRecord(deliveryId, { bundles: [{ papers: 10 }] }),
      422,
    );

    // Missed deducts in the captain's pay unit: (2 - 1) × 1.25.
    await S().deliveries.updateDeliveryRecord(deliveryId, { missedCount: 1 });
    cell = await S().payouts.getPayout(bundlePayoutId);
    expect(cell.calculatedAmount).toBe(1.25);
    expect(cell.breakdown.totalQuantity).toBe(1);
  });

  it("override follows the paid/unpaid editability rules", async () => {
    const overridden = await S().payouts.overridePayoutAmount(bundlePayoutId, {
      amount: 10,
      reason: "IT override",
    });
    expect(overridden.effectiveAmount).toBe(10);
    expect(overridden.calculationStatus).toBe("overridden");

    const cleared = await S().payouts.clearPayoutOverride(bundlePayoutId);
    expect(cleared.calculationStatus).not.toBe("overridden");
    // Clearing twice is a conflict, not a silent no-op.
    await expectServiceError(S().payouts.clearPayoutOverride(bundlePayoutId), 409);

    // Put it back so the later close/paid assertions have a known amount.
    await S().payouts.overridePayoutAmount(bundlePayoutId, { amount: 10, reason: "IT override" });
  });

  // Settled: paid may be ticked whenever, and closing the issue settles everything.
  // The office ticks people off as they are paid, then closes.
  it("paid can be ticked while the issue is open, and paid locks the cell", async () => {
    const paid = await S().payouts.markPayoutPaid(dropPayoutId); // still open
    expect(paid.paid).toBe(true);
    await expectServiceError(
      S().payouts.overridePayoutAmount(dropPayoutId, { amount: 1, reason: "x" }),
      409,
    ); // paid cell locked
    await expectServiceError(S().payouts.markPayoutPaid(dropPayoutId), 409); // already paid
  });

  // Settled: once an issue is closed, payments no longer change — including cells
  // that were never paid. This reverses the older "unpaid stays editable" rule.
  it("closing settles every cell; reopen is the way back", async () => {
    // Read the paid cell before the round trip, so the assertion below is that
    // it did not move rather than a value copied from another cell.
    const paidBefore = await S().payouts.getPayout(dropPayoutId);

    await S().issues.closeIssue(issueId);
    await expectServiceError(S().issues.closeIssue(issueId), 409); // already closed
    await expectServiceError(
      S().deliveries.updateDeliveryRecord(deliveryId, { dropCount: 1 }),
      409,
    ); // actuals locked

    // The UNPAID cell is now frozen too, purely because the issue is closed.
    await expectServiceError(
      S().payouts.overridePayoutAmount(bundlePayoutId, { amount: 3, reason: "post-close" }),
      409,
    );
    await expectServiceError(S().payouts.markPayoutPaid(bundlePayoutId), 409);
    await expectServiceError(S().payouts.freezePayout(bundlePayoutId), 409);
    await expectServiceError(S().issues.lockIssue(issueId), 409);

    // Reopening is the supported correction, and edits work again afterwards.
    await S().issues.reopenIssue(issueId);
    const editable = await S().payouts.overridePayoutAmount(bundlePayoutId, {
      amount: 3,
      reason: "post-reopen correction",
    });
    expect(editable.effectiveAmount).toBe(3);

    // Paid cell survived the close/reopen round trip untouched. Zero is a real
    // amount here — this captain carries no deliveries on the issue — and a paid
    // cell of zero is legitimate, so the check is that it held its value.
    const paidCell = await S().payouts.getPayout(dropPayoutId);
    expect(paidCell.paid).toBe(true);
    expect(paidCell.effectiveAmount).toBe(paidBefore.effectiveAmount);

    await S().issues.closeIssue(issueId); // leave closed for cleanup realism
  });

  it("volunteer vacation suspends; retire detaches routes; soft delete hides", async () => {
    const onVacation = await S().volunteers.setVolunteerVacation(volunteerId, {
      vacationStart: "2020-01-01",
      vacationEnd: "2099-01-01",
    });
    expect(onVacation.status).toBe("on-vacation");
    const suspended = await S().routes.getRoute(routeId);
    expect(suspended.suspended).toBe(true);

    const retired = await S().volunteers.retireVolunteer(volunteerId);
    expect(retired.status).toBe("retired");
    expect(retired.routesCarried).toHaveLength(0);
    const detached = await S().routes.getRoute(routeId);
    expect(detached.lifecycle).toBe("vacant");
    await expectServiceError(S().volunteers.retireVolunteer(volunteerId), 409);
    await expectServiceError(
      S().routes.assignRouteVolunteer(routeId, volunteerId),
      409, // retired volunteers can't take routes
    );

    await S().routes.softDeleteRoute(vacantRouteId);
    const listed = await S().routes.listRoutes({});
    expect(listed.find((r) => r.id === vacantRouteId)).toBeUndefined();
    await expectServiceError(S().routes.getRoute(vacantRouteId), 404);
  });

  afterAll(async () => {
    if (!RUN) return;
    const client = createAdminClient();
    // FK-safe order; issues/payouts/deliveries cascade from the year.
    for (const id of created.yearIds) await client.from("financial_years").delete().eq("id", id);
    for (const id of created.routeIds) await client.from("volunteer_routes").delete().eq("id", id);
    for (const id of created.volunteerIds) await client.from("volunteers").delete().eq("id", id);
    for (const id of created.addressIds) await client.from("addresses").delete().eq("id", id);
    await client.from("captain_territories").delete().in("assigned_captain_id", created.captainIds);
    for (const id of created.captainIds) await client.from("captains").delete().eq("id", id);
  });
});

// Isolated scenario for the "retiring zeros a captain's open-issue cells"
// invariant.
describe.skipIf(!RUN)("retiring a captain zeros their open-issue cells", () => {
  const ids = {
    captainId: "",
    territoryId: "",
    volunteerId: "",
    routeId: "",
    yearId: "",
    addressIds: [] as string[],
  };

  it("recomputes a retired captain's open cells to zero on retire", async () => {
    // Bundle captain @ $1/bundle, with their auto-created 1:1 territory.
    const captain = await S().captains.createCaptainRecord({
      displayName: `IT RetireKeep`,
      firstName: "IT",
      lastName: "RetireKeep",
      email: `it-retire-${crypto.randomUUID().slice(0, 8)}@example.com`,
      phone: "416-555-0100",
      payType: "bundle",
      payRate: 1,
      payCadence: "biweekly",
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    ids.captainId = captain.id;
    ids.territoryId = captain.territory!.id;

    // Volunteer in that territory, carrying a 50-paper route → exactly 1 bundle.
    const volunteer = await S().volunteers.createVolunteerRecord({
      displayName: `IT RetireKeepVol`,
      firstName: "IT",
      lastName: "RetireKeepVol",
      email: `it-retire-vol-${crypto.randomUUID().slice(0, 8)}@example.com`,
      phone: "416-555-0101",
      address: { addressLines: ["7 Retire Keep Way"] },
      captainTerritoryId: ids.territoryId,
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    ids.volunteerId = volunteer.id;
    ids.addressIds.push(volunteer.address.id);

    const route = await S().routes.createRouteRecord({
      startAddress: { addressLines: ["7 Retire Keep Way"] },
      endAddress: { addressLines: ["77 Retire Keep Way"] },
      streetName: "Retire Keep Way",
      side: null,
      assignedVolunteerId: volunteer.id,
      houseCount: 25,
      papers: 50,
      note: null,
    });
    ids.routeId = route.id;
    ids.addressIds.push(route.startAddress.id, route.endAddress.id);

    // Open issue: seeds the delivery (1 bundle) and the captain's cell → $1.
    const year = await S().years.createYear({
      name: `IT-RK ${crypto.randomUUID().slice(0, 8)}`,
      startDate: "2026-01-01",
    });
    ids.yearId = year.id;
    const [issue] = await S().issues.createIssuesBatch(year.id, {
      issues: [{ name: "RK Issue", date: "2026-07-09" }],
    });

    const before = (await S().payouts.listPayouts(issue.id)).find(
      (p) => p.captainId === captain.id,
    )!;
    expect(before.calculatedAmount).toBe(1); // 1 bundle × $1

    // Retiring detaches the captain's territory and recomputes open issues, so
    // the now-unattributed cell drops to $0 immediately — no other edit needed.
    await S().captains.retireCaptain(captain.id);

    const after = (await S().payouts.listPayouts(issue.id)).find(
      (p) => p.captainId === captain.id,
    )!;
    expect(after.calculatedAmount).toBe(0);
  });

  afterAll(async () => {
    if (!RUN) return;
    const client = createAdminClient();
    // FK-safe order; the year cascades its issues → payouts + deliveries. The
    // territory is deleted by id because retirement already nulled its captain.
    if (ids.yearId) await client.from("financial_years").delete().eq("id", ids.yearId);
    if (ids.routeId) await client.from("volunteer_routes").delete().eq("id", ids.routeId);
    if (ids.volunteerId) await client.from("volunteers").delete().eq("id", ids.volunteerId);
    for (const id of ids.addressIds) await client.from("addresses").delete().eq("id", id);
    if (ids.territoryId)
      await client.from("captain_territories").delete().eq("id", ids.territoryId);
    if (ids.captainId) await client.from("captains").delete().eq("id", ids.captainId);

    // Safety net. Deleting by id alone is not enough: creating an issue ANYWHERE
    // makes a payout cell for every active captain, so another suite's financial
    // year leaves cells pointing at this suite's captains, and the delete above
    // then fails the foreign key silently. That leaked 59 rows before this was
    // added. Sweep by the fixture marker, clearing the references first.
    const { data: strays } = await client.from("captains").select("id").eq("first_name", "IT");
    const strayIds = ((strays ?? []) as { id: string }[]).map((c) => c.id);
    if (strayIds.length > 0) {
      await client.from("captain_payouts").delete().in("captain_id", strayIds);
      await client
        .from("captain_payouts")
        .update({ substitute_captain_id: null })
        .in("substitute_captain_id", strayIds);
      await client.from("captain_territories").delete().in("assigned_captain_id", strayIds);
      await client.from("captains").delete().in("id", strayIds);
    }
  });
});

describe.skipIf(!RUN)("open-issue pay follows whoever carries each route", () => {
  const ids = {
    captainIds: [] as string[],
    territoryIds: [] as string[],
    volunteerIds: [] as string[],
    routeIds: [] as string[],
    yearIds: [] as string[],
    addressIds: [] as string[],
  };
  const uniqueEmail = (label: string) =>
    `it-${label.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.com`;

  async function makeCaptain(label: string) {
    const captain = await S().captains.createCaptainRecord({
      displayName: `IT ${label}`,
      firstName: "IT",
      lastName: label,
      email: uniqueEmail(label),
      phone: "416-555-0102",
      payType: "bundle",
      payRate: 1,
      payCadence: "biweekly",
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    ids.captainIds.push(captain.id);
    ids.territoryIds.push(captain.territory!.id);
    return captain;
  }

  // A volunteer in the territory, carrying a 50-paper route, which is one bundle.
  async function makeCarriedRoute(territoryId: string, street: string) {
    const volunteer = await S().volunteers.createVolunteerRecord({
      displayName: `IT ${street} Vol`,
      firstName: "IT",
      lastName: `${street} Vol`,
      email: uniqueEmail(street.replace(/\W/g, "")),
      phone: "416-555-0103",
      address: { addressLines: [`5 ${street}`] },
      captainTerritoryId: territoryId,
      startDate: "2026-01-01",
      endDate: null,
      note: null,
    });
    ids.volunteerIds.push(volunteer.id);
    ids.addressIds.push(volunteer.address.id);
    const route = await S().routes.createRouteRecord({
      startAddress: { addressLines: [`5 ${street}`] },
      endAddress: { addressLines: [`55 ${street}`] },
      streetName: street,
      side: null,
      assignedVolunteerId: volunteer.id,
      houseCount: 25,
      papers: 50,
      note: null,
    });
    ids.routeIds.push(route.id);
    ids.addressIds.push(route.startAddress.id, route.endAddress.id);
    return { volunteer, route };
  }

  async function makeIssue() {
    const year = await S().years.createYear({
      name: `IT-FOLLOW ${crypto.randomUUID().slice(0, 8)}`,
      startDate: "2026-01-01",
    });
    ids.yearIds.push(year.id);
    const [issue] = await S().issues.createIssuesBatch(year.id, {
      issues: [{ name: "Follow Issue", date: "2026-07-09" }],
    });
    return { year, issue };
  }

  const cell = async (issueId: string, captainId: string) =>
    (await S().payouts.listPayouts(issueId)).find((p) => p.captainId === captainId)!
      .calculatedAmount;

  it("moves the pay when the volunteer changes territory, goes vacant or the route is deleted", async () => {
    const ann = await makeCaptain("FollowAnn");
    const bob = await makeCaptain("FollowBob");
    const { volunteer, route } = await makeCarriedRoute(ann.territory!.id, "Follow Pay Way");
    const { issue } = await makeIssue();
    expect(await cell(issue.id, ann.id)).toBe(1);
    expect(await cell(issue.id, bob.id)).toBe(0);

    await S().volunteers.updateVolunteerRecord(volunteer.id, {
      captainTerritoryId: bob.territory!.id,
    });
    expect(await cell(issue.id, ann.id)).toBe(0);
    expect(await cell(issue.id, bob.id)).toBe(1);

    await S().routes.unassignRouteVolunteer(route.id);
    expect(await cell(issue.id, bob.id)).toBe(0);

    await S().routes.assignRouteVolunteer(route.id, volunteer.id);
    expect(await cell(issue.id, bob.id)).toBe(1);

    await S().routes.softDeleteRoute(route.id);
    expect(await cell(issue.id, bob.id)).toBe(0);
  });

  it("leaves an archived year's cells alone when a rate changes", async () => {
    const cara = await makeCaptain("FollowCara");
    await makeCarriedRoute(cara.territory!.id, "Archived Pay Way");
    const { year, issue } = await makeIssue();
    expect(await cell(issue.id, cara.id)).toBe(1);

    await S().years.archiveYear(year.id);
    await S().captains.updateCaptainRecord(cara.id, { payRate: 2 });
    expect(await cell(issue.id, cara.id)).toBe(1);

    // Un-archiving brings the year's open issues up to the current rate.
    await S().years.unarchiveYear(year.id);
    expect(await cell(issue.id, cara.id)).toBe(2);
  });

  it("takes a retired captain off the drops they carried", async () => {
    const dee = await makeCaptain("FollowDee");
    const drop = await S().routes.createRouteRecord({
      streetName: "Kingston Rd",
      startAddress: { addressLines: ["1801 Follow Drop Rd"] },
      endAddress: { addressLines: ["1801 Follow Drop Rd"] },
      houseCount: 0,
      bundles: [{ papers: 50 }],
      assignedCaptainId: dee.id,
    });
    ids.routeIds.push(drop.id);
    ids.addressIds.push(drop.startAddress.id);

    await S().captains.retireCaptain(dee.id);
    const { data } = await createAdminClient()
      .from("volunteer_routes")
      .select("assigned_captain_id")
      .eq("id", drop.id)
      .single();
    expect(data!.assigned_captain_id).toBeNull();
  });

  afterAll(async () => {
    if (!RUN) return;
    const client = createAdminClient();
    // FK-safe order; each year cascades its issues, payouts and deliveries.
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

// Standing route bundles: the DB trigger that keeps bundles/papers consistent,
// and the service-level reseed rule that decides which of the two wins.
describe.skipIf(!RUN)("route standing bundles", () => {
  const ids = { routeId: "", addressIds: [] as string[] };

  async function makeRoute(): Promise<string> {
    const r = await S().routes.createRouteRecord({
      startAddress: { addressLines: ["1 Bundle Way"] },
      endAddress: { addressLines: ["99 Bundle Way"] },
      streetName: "Bundle Way",
      side: null,
      assignedVolunteerId: null,
      houseCount: 10,
      papers: 130,
      note: null,
    });
    ids.routeId = r.id;
    ids.addressIds.push(r.startAddress.id, r.endAddress.id);
    return r.id;
  }

  it("seeds the standing split from papers on create", async () => {
    const id = await makeRoute();
    const r = await S().routes.getRoute(id);
    expect(r.papers).toBe(130);
    expect(r.bundles).toEqual([{ papers: 50 }, { papers: 50 }, { papers: 25 }, { papers: 5 }]);
  });

  it("reseeds bundles when papers changes alone, and derives papers when bundles are sent", async () => {
    // papers alone → the standing split is regenerated.
    const reseeded = await S().routes.updateRouteRecord(ids.routeId, { papers: 70 });
    expect(reseeded.papers).toBe(70);
    expect(reseeded.bundles).toEqual([{ papers: 50 }, { papers: 20 }]);

    // bundles sent → kept verbatim (irregular split survives) and papers follows.
    const manual = await S().routes.updateRouteRecord(ids.routeId, {
      bundles: [{ papers: 40 }, { papers: 30 }],
    });
    expect(manual.bundles).toEqual([{ papers: 40 }, { papers: 30 }]);
    expect(manual.papers).toBe(70);

    // Both fields in one patch is only reachable when they agree — the schema
    // rejects a mismatch before the service sees it (covered in validation.test.ts).
    const both = await S().routes.updateRouteRecord(ids.routeId, {
      papers: 60,
      bundles: [{ papers: 35 }, { papers: 25 }],
    });
    expect(both.papers).toBe(60);
    expect(both.bundles).toEqual([{ papers: 35 }, { papers: 25 }]);

    // An unrelated edit leaves the custom split alone.
    const renamed = await S().routes.updateRouteRecord(ids.routeId, { streetName: "Bundle Way N" });
    expect(renamed.bundles).toEqual([{ papers: 35 }, { papers: 25 }]);
    expect(renamed.papers).toBe(60);
  });

  // These write through the admin client on purpose: the trigger is the last
  // line of defence for anything that does not go through the service layer.
  it("rejects, at the database, bundles that do not sum to papers", async () => {
    const { error } = await createAdminClient()
      .from("volunteer_routes")
      .update({ papers: 60, bundles: [{ papers: 50 }] })
      .eq("id", ids.routeId);
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/bundles must sum to papers/);
  });

  it("rejects, at the database, a zero or negative bundle", async () => {
    const client = createAdminClient();
    for (const bad of [0, -5]) {
      const { error } = await client
        .from("volunteer_routes")
        .update({ papers: 60, bundles: [{ papers: 60 }, { papers: bad }] })
        .eq("id", ids.routeId);
      expect(error).not.toBeNull();
      expect(error!.message).toMatch(/positive integer/);
    }
  });

  it("rejects, at the database, a fractional bundle", async () => {
    const { error } = await createAdminClient()
      .from("volunteer_routes")
      .update({ papers: 60, bundles: [{ papers: 30.5 }, { papers: 29.5 }] })
      .eq("id", ids.routeId);
    expect(error).not.toBeNull();
    expect(error!.message).toMatch(/positive integer/);
  });

  it("rejects, at the database, bundles that are not an array of objects", async () => {
    const client = createAdminClient();

    const notArray = await client
      .from("volunteer_routes")
      .update({ papers: 60, bundles: { papers: 60 } })
      .eq("id", ids.routeId);
    expect(notArray.error).not.toBeNull();
    expect(notArray.error!.message).toMatch(/JSON array/);

    const notObjects = await client
      .from("volunteer_routes")
      .update({ papers: 60, bundles: [60] })
      .eq("id", ids.routeId);
    expect(notObjects.error).not.toBeNull();
    expect(notObjects.error!.message).toMatch(/positive integer/);
  });

  it("leaves the row untouched after every rejected write", async () => {
    const r = await S().routes.getRoute(ids.routeId);
    expect(r.papers).toBe(60);
    expect(r.bundles).toEqual([{ papers: 35 }, { papers: 25 }]);
  });

  afterAll(async () => {
    if (!RUN) return;
    const client = createAdminClient();
    if (ids.routeId) await client.from("volunteer_routes").delete().eq("id", ids.routeId);
    for (const id of ids.addressIds) await client.from("addresses").delete().eq("id", id);
  });
});
