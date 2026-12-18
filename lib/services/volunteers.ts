// Volunteers: CRUD + vacation/retire actions (people flow §4a–4f).
import type { z } from "zod";

import { conflict, notFound } from "@/lib/api/errors";
import type {
  createVolunteer,
  retireMember,
  setVacation,
  updateVolunteer,
  volunteersQuery,
} from "@/lib/validation/people";
import type { CaptainRow, CaptainTerritoryRow, VolunteerRouteRow, VolunteerRow } from "@/types/db";

import {
  createAddress,
  getAddressDetail,
  getAddressDetails,
  type AddressDetail,
} from "./addresses";
import {
  greedySplit,
  recomposedDisplayName,
  routeLabel,
  volunteerNeedsAttention,
  volunteerStatus,
  type VolunteerStatus,
} from "./derive";
import { createNoteRecord } from "./notes";
import { recalculateOpenIssues } from "./recalc";
import { db, throwDb, today } from "./shared";

type RouteLite = Pick<
  VolunteerRouteRow,
  "id" | "street_name" | "assigned_volunteer_id" | "papers" | "start_address_id" | "end_address_id"
>;

/** What the members table and the side panel both render for one carried route. */
export interface CarriedRoute {
  id: string;
  streetName: string;
  /** "Queen St E · 2038 → 2190", or just the street when endpoints aren't geocoded. */
  label: string;
  papers: number;
  /** Derived from papers via the greedy split; never stored. */
  bundleCount: number;
}

export interface VolunteerSummary {
  id: string;
  /** Authoritative name; what lists and labels show. */
  displayName: string;
  /** Null when the recipient is not one person. */
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  status: VolunteerStatus;
  needsAttention: boolean;
  territory: { id: string; captainId: string | null; captainName: string | null } | null;
  routesCarried: CarriedRoute[];
  /** Cached home coordinates for the map (null when the coordinate cache is empty). */
  home: { latitude: number; longitude: number } | null;
  startDate: string | null;
  endDate: string | null;
  vacationStart: string | null;
  vacationEnd: string | null;
  retiredAt: string | null;
}

export interface VolunteerDetail extends VolunteerSummary {
  address: AddressDetail;
}

interface Context {
  routes: RouteLite[];
  territories: CaptainTerritoryRow[];
  captains: Pick<CaptainRow, "id" | "display_name">[];
  /** Endpoint addresses for every route, so route labels need no extra round trip. */
  addresses: Map<string, AddressDetail>;
}

async function fetchContext(): Promise<Context> {
  const client = db();
  const [routesRes, territoriesRes, captainsRes] = await Promise.all([
    client
      .from("volunteer_routes")
      .select("id, street_name, assigned_volunteer_id, papers, start_address_id, end_address_id")
      .is("deleted_at", null),
    client.from("captain_territories").select("*"),
    client.from("captains").select("id, display_name"),
  ]);
  if (routesRes.error) throwDb(routesRes.error);
  if (territoriesRes.error) throwDb(territoriesRes.error);
  if (captainsRes.error) throwDb(captainsRes.error);

  const routes = (routesRes.data ?? []) as RouteLite[];
  const addressIds = [
    ...new Set(routes.flatMap((r) => [r.start_address_id, r.end_address_id])),
  ].filter(Boolean);

  return {
    routes,
    territories: (territoriesRes.data ?? []) as CaptainTerritoryRow[],
    captains: (captainsRes.data ?? []) as Pick<CaptainRow, "id" | "display_name">[],
    addresses: await getAddressDetails(addressIds),
  };
}

function toCarriedRoute(r: RouteLite, addresses: Map<string, AddressDetail>): CarriedRoute {
  return {
    id: r.id,
    streetName: r.street_name,
    label: routeLabel(
      r.street_name,
      addresses.get(r.start_address_id)?.formattedAddress ?? null,
      addresses.get(r.end_address_id)?.formattedAddress ?? null,
    ),
    papers: r.papers,
    bundleCount: greedySplit(r.papers).length,
  };
}

function toSummary(
  v: VolunteerRow,
  ctx: Context,
  date: string,
  addresses?: Map<string, AddressDetail>,
): VolunteerSummary {
  const homeDetail = addresses?.get(v.address_id);
  const territory = v.captain_territory_id
    ? (ctx.territories.find((t) => t.id === v.captain_territory_id) ?? null)
    : null;
  const captain = territory?.assigned_captain_id
    ? (ctx.captains.find((c) => c.id === territory.assigned_captain_id) ?? null)
    : null;
  return {
    id: v.id,
    displayName: v.display_name,
    firstName: v.first_name,
    lastName: v.last_name,
    email: v.email,
    phone: v.phone,
    status: volunteerStatus(v, date),
    needsAttention: volunteerNeedsAttention(v, date),
    territory: territory
      ? {
          id: territory.id,
          captainId: captain?.id ?? null,
          captainName: captain ? captain.display_name : null,
        }
      : null,
    routesCarried: ctx.routes
      .filter((r) => r.assigned_volunteer_id === v.id)
      .map((r) => toCarriedRoute(r, ctx.addresses)),
    home:
      homeDetail && homeDetail.latitude !== null && homeDetail.longitude !== null
        ? { latitude: homeDetail.latitude, longitude: homeDetail.longitude }
        : null,
    startDate: v.start_date,
    endDate: v.end_date,
    vacationStart: v.vacation_start,
    vacationEnd: v.vacation_end,
    retiredAt: v.retired_at,
  };
}

export async function listVolunteers(
  filters: z.infer<typeof volunteersQuery>,
): Promise<VolunteerSummary[]> {
  const { data, error } = await db().from("volunteers").select("*").order("display_name");
  if (error) throwDb(error);
  const ctx = await fetchContext();
  const date = today();

  const rows = (data ?? []) as VolunteerRow[];
  const addresses = await getAddressDetails(rows.map((v) => v.address_id));
  let all = rows.map((v) => toSummary(v, ctx, date, addresses));
  if (filters.status) all = all.filter((v) => v.status === filters.status);
  if (filters.territoryId) all = all.filter((v) => v.territory?.id === filters.territoryId);
  if (filters.hasRoute !== undefined) {
    all = all.filter((v) => v.routesCarried.length > 0 === filters.hasRoute);
  }
  if (filters.needsAttention !== undefined) {
    all = all.filter((v) => v.needsAttention === filters.needsAttention);
  }
  if (filters.q) {
    const q = filters.q.toLowerCase();
    // displayName, not first + last: those are null for a church or a household,
    // and displayName is what the list actually shows.
    all = all.filter((v) =>
      [v.displayName, v.email].filter(Boolean).join(" ").toLowerCase().includes(q),
    );
  }
  return all;
}

async function fetchVolunteer(id: string): Promise<VolunteerRow> {
  const { data, error } = await db().from("volunteers").select("*").eq("id", id).maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Volunteer");
  return data as VolunteerRow;
}

export async function getVolunteer(id: string): Promise<VolunteerDetail> {
  const v = await fetchVolunteer(id);
  const ctx = await fetchContext();
  return { ...toSummary(v, ctx, today()), address: await getAddressDetail(v.address_id) };
}

async function assertTerritoryExists(territoryId: string): Promise<void> {
  const { data, error } = await db()
    .from("captain_territories")
    .select("id")
    .eq("id", territoryId)
    .maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Territory");
}

export async function createVolunteerRecord(
  input: z.infer<typeof createVolunteer>,
): Promise<VolunteerDetail> {
  if (input.captainTerritoryId) await assertTerritoryExists(input.captainTerritoryId);
  const { address } = await createAddress(input.address, "residential");

  const { data, error } = await db()
    .from("volunteers")
    .insert({
      display_name: input.displayName,
      first_name: input.firstName ?? null,
      last_name: input.lastName ?? null,
      email: input.email,
      phone: input.phone,
      address_id: address.id,
      captain_territory_id: input.captainTerritoryId ?? null,
      start_date: input.startDate,
      end_date: input.endDate ?? null,
    })
    .select()
    .single();
  if (error) throwDb(error);
  const volunteer = data as VolunteerRow;
  // A note supplied at creation becomes the person's first note. Editing notes
  // afterwards goes through /api/notes, not through PATCH on the volunteer.
  if (input.note) await createNoteRecord("volunteer", volunteer.id, { text: input.note });
  return getVolunteer(volunteer.id);
}

export async function updateVolunteerRecord(
  id: string,
  input: z.infer<typeof updateVolunteer>,
): Promise<VolunteerDetail> {
  const current = await fetchVolunteer(id);
  if (input.captainTerritoryId) await assertTerritoryExists(input.captainTerritoryId);

  const patch: Record<string, unknown> = {};
  if (input.displayName !== undefined) patch.display_name = input.displayName;
  const renamed = recomposedDisplayName(current, input);
  if (renamed !== null) patch.display_name = renamed;
  if (input.firstName !== undefined) patch.first_name = input.firstName;
  if (input.lastName !== undefined) patch.last_name = input.lastName;
  if (input.email !== undefined) patch.email = input.email;
  if (input.phone !== undefined) patch.phone = input.phone;
  if (input.captainTerritoryId !== undefined) patch.captain_territory_id = input.captainTerritoryId;
  if (input.startDate !== undefined) patch.start_date = input.startDate;
  if (input.endDate !== undefined) patch.end_date = input.endDate;
  if (input.address !== undefined) {
    const { address } = await createAddress(input.address, "residential");
    patch.address_id = address.id;
  }

  const { error } = await db().from("volunteers").update(patch).eq("id", id);
  if (error) throwDb(error);
  if (
    input.captainTerritoryId !== undefined &&
    input.captainTerritoryId !== current.captain_territory_id
  ) {
    await recalculateOpenIssues();
  }
  return getVolunteer(id);
}

export async function setVolunteerVacation(
  id: string,
  input: z.infer<typeof setVacation>,
): Promise<VolunteerDetail> {
  await fetchVolunteer(id);
  const window =
    "clear" in input
      ? { vacation_start: null, vacation_end: null }
      : { vacation_start: input.vacationStart, vacation_end: input.vacationEnd };
  const { error } = await db().from("volunteers").update(window).eq("id", id);
  if (error) throwDb(error);
  return getVolunteer(id);
}

/**
 * Undo a retirement. Clears `retired_at` and nothing else.
 *
 * Deliberately does NOT re-attach the routes retirement detached: those routes
 * are vacant now and may already have been reassigned to someone else, so
 * silently pulling them back would overwrite a real assignment. Whoever
 * reactivates picks the routes up again by hand.
 *
 * `end_date` is left alone too. If it has already passed the volunteer comes
 * back flagged "needs attention", which is the correct prompt to set a new one
 * rather than something to paper over here.
 */
export async function reactivateVolunteer(id: string): Promise<VolunteerDetail> {
  const v = await fetchVolunteer(id);
  if (!v.retired_at) throw conflict("Volunteer is not retired.");

  const { error } = await db().from("volunteers").update({ retired_at: null }).eq("id", id);
  if (error) throwDb(error);

  return getVolunteer(id);
}

/** Soft retire; detaches carried routes, which become Vacant (people flow §4f). */
export async function retireVolunteer(
  id: string,
  input: z.infer<typeof retireMember> = {},
): Promise<VolunteerDetail> {
  const v = await fetchVolunteer(id);
  if (v.retired_at) throw conflict("Volunteer is already retired.");

  const client = db();
  const { error: retireError } = await client
    .from("volunteers")
    .update({ retired_at: today() })
    .eq("id", id);
  if (retireError) throwDb(retireError);

  const { error: detachError } = await client
    .from("volunteer_routes")
    .update({ assigned_volunteer_id: null })
    .eq("assigned_volunteer_id", id)
    .is("deleted_at", null);
  if (detachError) throwDb(detachError);

  // The note goes in before the slower recalculation, so a recalculation that
  // fails can't lose it from a retirement that has already landed.
  if (input.note) await createNoteRecord("volunteer", id, { text: input.note });
  await recalculateOpenIssues();

  return getVolunteer(id);
}

/** Hard-delete a volunteer. Detaches their routes first so they become vacant. */
export async function deleteVolunteer(id: string): Promise<void> {
  await fetchVolunteer(id);

  const client = db();
  const { error: detachError } = await client
    .from("volunteer_routes")
    .update({ assigned_volunteer_id: null })
    .eq("assigned_volunteer_id", id)
    .is("deleted_at", null);
  if (detachError) throwDb(detachError);

  const { error } = await client.from("volunteers").delete().eq("id", id);
  if (error) throwDb(error);
  await recalculateOpenIssues();
}
