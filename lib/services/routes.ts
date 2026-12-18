// Routes: CRUD (soft delete), assignment actions, and nearest-vacant ranking.
// Lifecycle (assigned/vacant), suspended, and needs-attention are all derived —
// never stored (route flow §3a).
import type { z } from "zod";

import { ServiceError, conflict, notFound } from "@/lib/api/errors";
import { getMapsProvider } from "@/lib/maps";
import type { LatLng } from "@/lib/maps/types";
import type {
  createRoute,
  nearestVacantQuery,
  routesQuery,
  updateRoute,
} from "@/lib/validation/routes";
import type {
  CaptainRow,
  CaptainTerritoryRow,
  DropKind,
  RouteBundle,
  RouteSide,
  VolunteerRouteRow,
  VolunteerRow,
} from "@/types/db";

import {
  createAddress,
  getAddressDetail,
  getAddressDetails,
  type AddressDetail,
} from "./addresses";
import {
  greedySplit,
  pointToward,
  routeEndpointLabel,
  routeLifecycle,
  sameAddressInput,
  volunteerStatus,
  walkingPathDetours,
  type MapPoint,
} from "./derive";
import { recalculateOpenIssues } from "./recalc";
import { db, throwDb, today } from "./shared";

export interface RouteSummary {
  id: string;
  streetName: string;
  side: RouteSide | null;
  /**
   * Point delivery: start and end resolve to the same address row. Authoritative
   * on the server, so Type filters hold when the 30-day coordinate cache is cold
   * and the client has no coordinates to compare.
   */
  isDrop: boolean;
  /** Drops only: what kind of building receives it. Null on a street route. */
  dropKind: DropKind | null;
  /** Drops only: what it is called, printed on the label. */
  dropName: string | null;
  lifecycle: "assigned" | "vacant";
  suspended: boolean; // derived: assigned volunteer is on vacation
  needsAttention: boolean; // derived: assigned volunteer retired or past end date
  houseCount: number;
  houseCountOverride: number | null;
  effectiveHouseCount: number;
  papers: number;
  bundles: RouteBundle[];
  notes: string | null;
  assignedVolunteer: {
    id: string;
    displayName: string;
    firstName: string | null;
    lastName: string | null;
    status: string;
  } | null;
  captain: { id: string; name: string } | null;
  /** Cached start/end coordinates so the map can draw every polyline from one
   * list call (null when the 30-day coordinate cache is empty). */
  start: { latitude: number; longitude: number } | null;
  end: { latitude: number; longitude: number } | null;
  /** House number at each endpoint, so the list and the map hover card can tell
   * two routes on the same street apart ("Queen St E · 1900 → 2100"). Null when
   * the address cache has no formatted address for that endpoint yet. */
  startLabel: string | null;
  endLabel: string | null;
}

export interface RouteDetail extends RouteSummary {
  startAddress: AddressDetail;
  endAddress: AddressDetail;
}

interface Context {
  volunteers: VolunteerRow[];
  territories: CaptainTerritoryRow[];
  captains: Pick<CaptainRow, "id" | "display_name">[];
}

async function fetchContext(): Promise<Context> {
  const client = db();
  const [vRes, tRes, cRes] = await Promise.all([
    client.from("volunteers").select("*"),
    client.from("captain_territories").select("*"),
    client.from("captains").select("id, display_name"),
  ]);
  if (vRes.error) throwDb(vRes.error);
  if (tRes.error) throwDb(tRes.error);
  if (cRes.error) throwDb(cRes.error);
  return {
    volunteers: (vRes.data ?? []) as VolunteerRow[],
    territories: (tRes.data ?? []) as CaptainTerritoryRow[],
    captains: (cRes.data ?? []) as Pick<CaptainRow, "id" | "display_name">[],
  };
}

function coord(detail: AddressDetail | undefined): { latitude: number; longitude: number } | null {
  return detail && detail.latitude !== null && detail.longitude !== null
    ? { latitude: detail.latitude, longitude: detail.longitude }
    : null;
}

function toSummary(
  r: VolunteerRouteRow,
  ctx: Context,
  date: string,
  addresses?: Map<string, AddressDetail>,
): RouteSummary {
  const volunteer = r.assigned_volunteer_id
    ? (ctx.volunteers.find((v) => v.id === r.assigned_volunteer_id) ?? null)
    : null;
  const status = volunteer ? volunteerStatus(volunteer, date) : null;
  const territory = volunteer?.captain_territory_id
    ? (ctx.territories.find((t) => t.id === volunteer.captain_territory_id) ?? null)
    : null;
  const directCaptain = r.assigned_captain_id
    ? (ctx.captains.find((c) => c.id === r.assigned_captain_id) ?? null)
    : null;
  const territoryCaptain =
    territory?.assigned_captain_id && !directCaptain
      ? (ctx.captains.find((c) => c.id === territory.assigned_captain_id) ?? null)
      : null;
  const captain = directCaptain ?? territoryCaptain;
  const isDrop = r.start_address_id === r.end_address_id;

  return {
    id: r.id,
    streetName: r.street_name,
    side: r.side,
    isDrop,
    dropKind: r.drop_kind,
    dropName: r.drop_name,
    lifecycle: routeLifecycle({
      isDrop,
      assignedVolunteerId: r.assigned_volunteer_id,
      assignedCaptainId: r.assigned_captain_id,
    }),
    suspended: status === "on-vacation",
    needsAttention:
      volunteer !== null &&
      (status === "retired" ||
        (volunteer.end_date !== null && volunteer.end_date < date && !volunteer.retired_at)),
    houseCount: r.house_count,
    houseCountOverride: r.house_count_override,
    effectiveHouseCount: r.house_count_override ?? r.house_count,
    papers: r.papers,
    bundles: Array.isArray(r.bundles) ? r.bundles : [],
    notes: r.notes,
    assignedVolunteer: volunteer
      ? {
          id: volunteer.id,
          displayName: volunteer.display_name,
          firstName: volunteer.first_name,
          lastName: volunteer.last_name,
          status: status ?? "active",
        }
      : null,
    captain: captain ? { id: captain.id, name: captain.display_name } : null,
    start: coord(addresses?.get(r.start_address_id)),
    end: coord(addresses?.get(r.end_address_id)),
    startLabel: routeEndpointLabel(
      addresses?.get(r.start_address_id)?.formattedAddress ?? null,
      r.street_name,
    ),
    endLabel: routeEndpointLabel(
      addresses?.get(r.end_address_id)?.formattedAddress ?? null,
      r.street_name,
    ),
  };
}

export async function listRoutes(filters: z.infer<typeof routesQuery>): Promise<RouteSummary[]> {
  const { data, error } = await db()
    .from("volunteer_routes")
    .select("*")
    .is("deleted_at", null)
    .order("street_name");
  if (error) throwDb(error);
  const ctx = await fetchContext();
  const date = today();

  const rows = (data ?? []) as VolunteerRouteRow[];
  const addresses = await getAddressDetails([
    ...new Set(rows.flatMap((r) => [r.start_address_id, r.end_address_id])),
  ]);

  let all = rows.map((r) => toSummary(r, ctx, date, addresses));
  if (filters.vacancy) all = all.filter((r) => r.lifecycle === filters.vacancy);
  if (filters.side) all = all.filter((r) => r.side === filters.side);
  if (filters.needsAttention !== undefined) {
    all = all.filter((r) => r.needsAttention === filters.needsAttention);
  }
  if (filters.territoryId) {
    // Territory is reached via the assigned volunteer (route → volunteer → territory).
    const volunteerIds = new Set(
      ctx.volunteers.filter((v) => v.captain_territory_id === filters.territoryId).map((v) => v.id),
    );
    all = all.filter((r) => r.assignedVolunteer && volunteerIds.has(r.assignedVolunteer.id));
  }
  if (filters.captainId) {
    all = all.filter((r) => r.captain?.id === filters.captainId);
  }
  if (filters.volunteerId) {
    all = all.filter((r) => r.assignedVolunteer?.id === filters.volunteerId);
  }
  if (filters.q) {
    const q = filters.q.toLowerCase();
    all = all.filter((r) => r.streetName.toLowerCase().includes(q));
  }
  return all;
}

export interface RoutePathEntry {
  id: string;
  /** Road-following vertices (lat/lng) for the map to draw. */
  path: { lat: number; lng: number }[];
}

/**
 * The saved line of every street route that has one. A route left out is drawn by
 * the map as a straight line between its corners, and a drop as a pin.
 */
export async function listRoutePaths(): Promise<RoutePathEntry[]> {
  const { data, error } = await db()
    .from("volunteer_routes")
    .select("id, path")
    .is("deleted_at", null)
    .not("path", "is", null);
  if (error) throwDb(error);
  return (data ?? []) as RoutePathEntry[];
}

/** How far inside the street each end is moved before asking for the walk. */
const METRES_INSIDE_STREET = 20;

/**
 * A street route's line along its street, from Google's walking directions. A
 * corner sits where two streets meet, and a walk asked from it can start on the
 * cross street and go around a block, so the walk is asked from points just
 * inside the street and joined to the corners. Null when Google gives no walk that
 * keeps to the street, which the map draws as a straight line.
 */
export async function walkingLine(start: LatLng, end: LatLng): Promise<MapPoint[] | null> {
  const a = { lat: start.latitude, lng: start.longitude };
  const b = { lat: end.latitude, lng: end.longitude };
  const fromInside = pointToward(a, b, METRES_INSIDE_STREET);
  const toInside = pointToward(b, a, METRES_INSIDE_STREET);
  let walk: LatLng[];
  try {
    walk = await getMapsProvider().routePath(
      { latitude: fromInside.lat, longitude: fromInside.lng },
      { latitude: toInside.lat, longitude: toInside.lng },
    );
  } catch (err) {
    if (err instanceof ServiceError) return null;
    throw err;
  }
  if (walk.length < 2) return null;
  const line = [a, ...walk.map((p) => ({ lat: p.latitude, lng: p.longitude })), b];
  return walkingPathDetours(line, a, b) ? null : line;
}

async function fetchRoute(id: string): Promise<VolunteerRouteRow> {
  const { data, error } = await db()
    .from("volunteer_routes")
    .select("*")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Route");
  return data as VolunteerRouteRow;
}

export async function getRoute(id: string): Promise<RouteDetail> {
  const r = await fetchRoute(id);
  const ctx = await fetchContext();
  const addresses = await getAddressDetails([r.start_address_id, r.end_address_id]);
  return {
    ...toSummary(r, ctx, today(), addresses),
    startAddress: await getAddressDetail(r.start_address_id),
    endAddress: await getAddressDetail(r.end_address_id),
  };
}

async function assertAssignableVolunteer(volunteerId: string): Promise<void> {
  const { data, error } = await db()
    .from("volunteers")
    .select("id, retired_at")
    .eq("id", volunteerId)
    .maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Volunteer");
  if ((data as VolunteerRow).retired_at) {
    throw conflict("Cannot assign a retired volunteer to a route.");
  }
}

async function assertAssignableCaptain(captainId: string): Promise<void> {
  const { data, error } = await db()
    .from("captains")
    .select("id, retired_at")
    .eq("id", captainId)
    .maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Captain");
  if ((data as CaptainRow).retired_at) {
    throw conflict("Cannot assign a retired captain to a drop.");
  }
}

export async function createRouteRecord(input: z.infer<typeof createRoute>): Promise<RouteDetail> {
  if (input.assignedVolunteerId) await assertAssignableVolunteer(input.assignedVolunteerId);
  if (input.assignedCaptainId) await assertAssignableCaptain(input.assignedCaptainId);
  // Route endpoints are stored as residential addresses (they're intersections /
  // street points, not commercial drops) — recorded as an interpretation.
  //
  // Identical endpoints share one address row, which is what makes a drop
  // recognisable server-side and saves the duplicate geocode. Addresses are
  // already shareable between route endpoints.
  const sameEndpoint = sameAddressInput(input.startAddress, input.endAddress);
  const start = await createAddress(input.startAddress, "residential");
  const end = sameEndpoint ? start : await createAddress(input.endAddress, "residential");

  const bundles: RouteBundle[] =
    input.bundles !== undefined ? input.bundles : greedySplit(input.papers ?? 0);
  const papers =
    input.bundles !== undefined ? bundles.reduce((s, b) => s + b.papers, 0) : (input.papers ?? 0);
  const path = sameEndpoint ? null : await walkingLine(start.resolved, end.resolved);

  const { data, error } = await db()
    .from("volunteer_routes")
    .insert({
      start_address_id: start.address.id,
      end_address_id: end.address.id,
      path,
      street_name: input.streetName,
      side: input.side ?? null,
      assigned_volunteer_id: input.assignedVolunteerId ?? null,
      assigned_captain_id: input.assignedCaptainId ?? null,
      house_count: input.houseCount ?? 0,
      papers,
      bundles,
      // Confined to drops by a database constraint as well, so a street route
      // cannot pick these up from a caller that sends them by mistake.
      drop_kind: sameEndpoint ? (input.dropKind ?? "commercial") : null,
      drop_name: sameEndpoint ? (input.dropName ?? null) : null,
      notes: input.note ?? null,
    })
    .select()
    .single();
  if (error) throwDb(error);
  return getRoute((data as VolunteerRouteRow).id);
}

export async function updateRouteRecord(
  id: string,
  input: z.infer<typeof updateRoute>,
): Promise<RouteDetail> {
  const existing = await fetchRoute(id);

  const patch: Record<string, unknown> = {};
  if (input.streetName !== undefined) patch.street_name = input.streetName;
  if (input.side !== undefined) patch.side = input.side;
  if (input.houseCount !== undefined) patch.house_count = input.houseCount;
  if (input.houseCountOverride !== undefined) patch.house_count_override = input.houseCountOverride;
  if (input.note !== undefined) patch.notes = input.note;
  if (input.assignedCaptainId !== undefined) {
    if (input.assignedCaptainId) await assertAssignableCaptain(input.assignedCaptainId);
    patch.assigned_captain_id = input.assignedCaptainId;
  }
  // A drop is one address row worn as both endpoints, so moving it has to move
  // both. Editing one end alone would split the row and turn the drop into a
  // zero-length route.
  const wasDrop = existing.start_address_id === existing.end_address_id;
  const movesDrop = wasDrop && (input.startAddress !== undefined || input.endAddress !== undefined);

  if (movesDrop) {
    const moved = await createAddress((input.startAddress ?? input.endAddress)!, "residential");
    patch.start_address_id = moved.address.id;
    patch.end_address_id = moved.address.id;
  } else if (
    input.startAddress !== undefined &&
    input.endAddress !== undefined &&
    sameAddressInput(input.startAddress, input.endAddress)
  ) {
    const shared = await createAddress(input.startAddress, "residential");
    patch.start_address_id = shared.address.id;
    patch.end_address_id = shared.address.id;
  } else {
    if (input.startAddress !== undefined) {
      patch.start_address_id = (await createAddress(input.startAddress, "residential")).address.id;
    }
    if (input.endAddress !== undefined) {
      patch.end_address_id = (await createAddress(input.endAddress, "residential")).address.id;
    }
  }

  // A drop can only ever move, never split: the branch above gives both
  // endpoints the same new row whenever one is touched. So the single
  // transition to handle here is the other direction, a street route whose two
  // endpoints are set to one place and which therefore becomes a drop.
  const startAfter = (patch.start_address_id as string | undefined) ?? existing.start_address_id;
  const endAfter = (patch.end_address_id as string | undefined) ?? existing.end_address_id;
  const isDropAfter = startAfter === endAfter;

  // The line runs between the corners, so it is worked out again when one moves.
  if (patch.start_address_id !== undefined || patch.end_address_id !== undefined) {
    const corners = isDropAfter
      ? new Map<string, AddressDetail>()
      : await getAddressDetails([startAfter, endAfter]);
    const from = coord(corners.get(startAfter));
    const to = coord(corners.get(endAfter));
    patch.path = from && to ? await walkingLine(from, to) : null;
  }

  // Only a drop carries these. Ignoring them on a street route matches what
  // create does with the same input, instead of letting the write reach the
  // database constraint and come back as a Postgres message.
  if (isDropAfter) {
    if (input.dropKind !== undefined) patch.drop_kind = input.dropKind;
    if (input.dropName !== undefined) patch.drop_name = input.dropName;
    if (!wasDrop && patch.drop_kind === undefined) patch.drop_kind = "commercial";
  }

  if (input.bundles !== undefined) {
    patch.bundles = input.bundles;
    patch.papers = input.bundles.reduce((s, b) => s + b.papers, 0);
  } else if (input.papers !== undefined) {
    patch.papers = input.papers;
    // Reseed standing split when only papers changes (delivery-style rule).
    patch.bundles = greedySplit(input.papers);
  }

  const { error } = await db().from("volunteer_routes").update(patch).eq("id", id);
  if (error) throwDb(error);
  if (
    input.assignedCaptainId !== undefined &&
    input.assignedCaptainId !== existing.assigned_captain_id
  ) {
    await recalculateOpenIssues();
  }
  return getRoute(id);
}

/** Soft delete: hidden from all views; the row stays so past deliveries resolve. */
export async function softDeleteRoute(id: string): Promise<void> {
  await fetchRoute(id); // 404s if missing or already deleted
  const { error } = await db()
    .from("volunteer_routes")
    .update({ deleted_at: new Date().toISOString(), assigned_volunteer_id: null })
    .eq("id", id);
  if (error) throwDb(error);
  await recalculateOpenIssues();
}

export async function assignRouteVolunteer(id: string, volunteerId: string): Promise<RouteDetail> {
  const r = await fetchRoute(id);
  if (r.assigned_volunteer_id) {
    throw conflict("Route already has a volunteer — use reassign.");
  }
  await assertAssignableVolunteer(volunteerId);
  const { error } = await db()
    .from("volunteer_routes")
    .update({ assigned_volunteer_id: volunteerId })
    .eq("id", id);
  if (error) throwDb(error);
  await recalculateOpenIssues();
  return getRoute(id);
}

export async function unassignRouteVolunteer(id: string): Promise<RouteDetail> {
  const r = await fetchRoute(id);
  if (!r.assigned_volunteer_id) throw conflict("Route is already vacant.");
  const { error } = await db()
    .from("volunteer_routes")
    .update({ assigned_volunteer_id: null })
    .eq("id", id);
  if (error) throwDb(error);
  await recalculateOpenIssues();
  return getRoute(id);
}

export async function reassignRouteVolunteer(
  id: string,
  volunteerId: string,
): Promise<RouteDetail> {
  const r = await fetchRoute(id);
  if (!r.assigned_volunteer_id) throw conflict("Route is vacant — use assign.");
  if (r.assigned_volunteer_id === volunteerId) {
    throw conflict("Route is already assigned to this volunteer.");
  }
  await assertAssignableVolunteer(volunteerId);
  const { error } = await db()
    .from("volunteer_routes")
    .update({ assigned_volunteer_id: volunteerId })
    .eq("id", id);
  if (error) throwDb(error);
  await recalculateOpenIssues();
  return getRoute(id);
}

export interface NearestVacantEntry {
  route: RouteSummary;
  distanceMeters: number;
  durationSeconds: number;
}

/** Rank vacant routes by travel time from a volunteer's home (or a placeId). */
export async function nearestVacantRoutes(
  query: z.infer<typeof nearestVacantQuery>,
): Promise<NearestVacantEntry[]> {
  const provider = getMapsProvider();

  // Origin coordinates.
  let origin: { latitude: number; longitude: number };
  if (query.volunteerId) {
    const { data, error } = await db()
      .from("volunteers")
      .select("address_id")
      .eq("id", query.volunteerId)
      .maybeSingle();
    if (error) throwDb(error);
    if (!data) throw notFound("Volunteer");
    const home = await getAddressDetail((data as VolunteerRow).address_id);
    if (home.latitude !== null && home.longitude !== null) {
      origin = { latitude: home.latitude, longitude: home.longitude };
    } else {
      const refreshed = await provider.geocodePlaceId(home.placeId);
      origin = { latitude: refreshed.latitude, longitude: refreshed.longitude };
    }
  } else {
    const resolved = await provider.geocodePlaceId(query.placeId!);
    origin = { latitude: resolved.latitude, longitude: resolved.longitude };
  }

  // Vacant routes — list summaries already carry start coordinates.
  const vacant = (await listRoutes({ vacancy: "vacant" })).slice(0, 100);
  const destinations: Array<{ route: RouteSummary; latitude: number; longitude: number }> = [];
  for (const route of vacant) {
    if (route.start) {
      destinations.push({
        route,
        latitude: route.start.latitude,
        longitude: route.start.longitude,
      });
    }
  }
  if (destinations.length === 0) return [];

  const matrix = await provider.routeMatrix(
    origin,
    destinations.map((d) => ({ latitude: d.latitude, longitude: d.longitude })),
  );

  return matrix
    .map((entry) => ({
      route: destinations[entry.destinationIndex].route,
      distanceMeters: entry.distanceMeters,
      durationSeconds: entry.durationSeconds,
    }))
    .sort((a, b) => a.durationSeconds - b.durationSeconds)
    .slice(0, query.limit);
}
