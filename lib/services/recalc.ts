// The live payout calculation (finance flow §3b/§5): recompute every UNPAID
// cell of an open issue from current pay config + territory membership +
// delivery actuals. Paid cells are never touched (paid locks the cell — even
// across a reopen). Closed issues and issues in an archived year are never
// recalculated, since closing an issue or archiving its year settles it.
import type {
  CaptainPayoutRow,
  CaptainRow,
  CaptainTerritoryRow,
  FinancialYearRow,
  IssueRow,
  RouteDeliveryRow,
  VolunteerRouteRow,
  VolunteerRow,
} from "@/types/db";

import { calculatedAmount } from "./derive";
import { coerceCaptainNumerics, coercePayoutNumerics, db, throwDb } from "./shared";

export async function recalculateIssue(issueId: string): Promise<void> {
  await recalculateIssues([issueId]);
}

/**
 * Recalculate every open issue in an unarchived year, after anything that moves
 * which captain a route's pay rolls up to: a pay config change, a route or
 * volunteer changing hands, a territory changing captain, or a retirement.
 */
export async function recalculateOpenIssues(): Promise<void> {
  const { data, error } = await db().from("issues").select("id").eq("status", "open");
  if (error) throwDb(error);
  await recalculateIssues(((data ?? []) as Pick<IssueRow, "id">[]).map((i) => i.id));
}

async function recalculateIssues(issueIds: string[]): Promise<void> {
  if (issueIds.length === 0) return;
  const client = db();

  const [issuesRes, yearsRes] = await Promise.all([
    client.from("issues").select("id, status, financial_year_id").in("id", issueIds),
    client.from("financial_years").select("id, archived"),
  ]);
  if (issuesRes.error) throwDb(issuesRes.error);
  if (yearsRes.error) throwDb(yearsRes.error);
  const archivedYears = new Set(
    ((yearsRes.data ?? []) as Pick<FinancialYearRow, "id" | "archived">[])
      .filter((y) => y.archived)
      .map((y) => y.id),
  );
  const live = ((issuesRes.data ?? []) as Pick<IssueRow, "id" | "status" | "financial_year_id">[])
    .filter((i) => i.status === "open" && !archivedYears.has(i.financial_year_id))
    .map((i) => i.id);
  if (live.length === 0) return;

  // A deleted route is left out, so its deliveries count toward no captain.
  const [routesRes, volunteersRes, territoriesRes, captainsRes] = await Promise.all([
    client
      .from("volunteer_routes")
      .select("id, assigned_volunteer_id, assigned_captain_id")
      .is("deleted_at", null),
    client.from("volunteers").select("id, captain_territory_id"),
    client.from("captain_territories").select("id, assigned_captain_id"),
    client.from("captains").select("id, pay_type, pay_rate"),
  ]);
  for (const res of [routesRes, volunteersRes, territoriesRes, captainsRes]) {
    if (res.error) throwDb(res.error);
  }

  const routes = (routesRes.data ?? []) as Pick<
    VolunteerRouteRow,
    "id" | "assigned_volunteer_id" | "assigned_captain_id"
  >[];
  const volunteers = (volunteersRes.data ?? []) as Pick<
    VolunteerRow,
    "id" | "captain_territory_id"
  >[];
  const territories = (territoriesRes.data ?? []) as Pick<
    CaptainTerritoryRow,
    "id" | "assigned_captain_id"
  >[];
  const captains = (
    (captainsRes.data ?? []) as Pick<CaptainRow, "id" | "pay_type" | "pay_rate">[]
  ).map(coerceCaptainNumerics);

  // Rollup chain (data model ERD): delivery → route → volunteer → territory → captain.
  // A drop holds no volunteer and names the captain who carries it directly.
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const territoryByVolunteer = new Map(volunteers.map((v) => [v.id, v.captain_territory_id]));
  const captainByTerritory = new Map(territories.map((t) => [t.id, t.assigned_captain_id]));
  const captainOfRoute = (routeId: string): string | null => {
    const route = routeById.get(routeId);
    if (!route) return null;
    const territoryId = route.assigned_volunteer_id
      ? territoryByVolunteer.get(route.assigned_volunteer_id)
      : null;
    return (
      route.assigned_captain_id ??
      (territoryId ? captainByTerritory.get(territoryId) : null) ??
      null
    );
  };

  // Issues are independent, so each is read and written alongside the others,
  // which keeps a save quick with a year's worth of open issues.
  await Promise.all(
    live.map(async (issueId) => {
      const [payoutsRes, deliveriesRes] = await Promise.all([
        client.from("captain_payouts").select("*").eq("issue_id", issueId),
        client.from("route_deliveries").select("*").eq("issue_id", issueId),
      ]);
      if (payoutsRes.error) throwDb(payoutsRes.error);
      if (deliveriesRes.error) throwDb(deliveriesRes.error);
      const payouts = ((payoutsRes.data ?? []) as CaptainPayoutRow[]).map(coercePayoutNumerics);
      const deliveries = (deliveriesRes.data ?? []) as RouteDeliveryRow[];

      const deliveriesByCaptain = new Map<string, RouteDeliveryRow[]>();
      for (const d of deliveries) {
        const captainId = captainOfRoute(d.route_id);
        if (!captainId) continue;
        const list = deliveriesByCaptain.get(captainId) ?? [];
        list.push(d);
        deliveriesByCaptain.set(captainId, list);
      }

      const updates = [];
      for (const payout of payouts) {
        if (payout.paid) continue; // paid locks the cell, even on a reopened issue
        const captain = captains.find((c) => c.id === payout.captain_id);
        if (!captain) continue;
        const rows = (deliveriesByCaptain.get(payout.captain_id) ?? []).map((d) => ({
          paperCount: d.paper_count,
          bundles: d.bundles,
          dropCount: d.drop_count,
          missedCount: d.missed_count,
        }));
        const amount = calculatedAmount(captain.pay_type, captain.pay_rate, rows);
        if (amount !== payout.calculated_amount) {
          // Matching on unpaid as well keeps a cell marked paid since the read above as it was.
          updates.push(
            client
              .from("captain_payouts")
              .update({ calculated_amount: amount })
              .eq("id", payout.id)
              .eq("paid", false),
          );
        }
      }
      for (const { error } of await Promise.all(updates)) if (error) throwDb(error);
    }),
  );
}
