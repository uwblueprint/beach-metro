// Captains: CRUD + retire (people flow §4g–4k). Creating a captain also creates
// their 1:1 empty territory; retiring leaves the territory captain-less.
import type { z } from "zod";

import { conflict, notFound } from "@/lib/api/errors";
import type {
  captainsQuery,
  createCaptain,
  retireMember,
  updateCaptain,
} from "@/lib/validation/people";
import type { CaptainRow, CaptainTerritoryRow, PayCadence, PayType } from "@/types/db";

import { recomposedDisplayName } from "./derive";
import { createNoteRecord } from "./notes";
import { recalculateOpenIssues } from "./recalc";
import { coerceCaptainNumerics, db, throwDb, today } from "./shared";

export interface CaptainSummary {
  id: string;
  /** Territory code printed on the label chip; null until assigned. */
  rtNumber: string | null;
  /** Authoritative name; what lists and labels show. */
  displayName: string;
  /** Null when the recipient is not one person. */
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  status: "active" | "retired";
  payType: PayType;
  payRate: number;
  payCadence: PayCadence;
  startDate: string | null;
  endDate: string | null;
  retiredAt: string | null;
  territory: { id: string; color: string | null } | null;
}

function toSummary(c: CaptainRow, territories: CaptainTerritoryRow[]): CaptainSummary {
  const territory = territories.find((t) => t.assigned_captain_id === c.id) ?? null;
  return {
    id: c.id,
    rtNumber: c.rt_number,
    displayName: c.display_name,
    firstName: c.first_name,
    lastName: c.last_name,
    email: c.email,
    phone: c.phone,
    status: c.retired_at ? "retired" : "active",
    payType: c.pay_type,
    payRate: c.pay_rate,
    payCadence: c.pay_cadence,
    startDate: c.start_date,
    endDate: c.end_date,
    retiredAt: c.retired_at,
    territory: territory ? { id: territory.id, color: territory.color } : null,
  };
}

async function fetchTerritories(): Promise<CaptainTerritoryRow[]> {
  const { data, error } = await db().from("captain_territories").select("*");
  if (error) throwDb(error);
  return (data ?? []) as CaptainTerritoryRow[];
}

export async function listCaptains(
  filters: z.infer<typeof captainsQuery>,
): Promise<CaptainSummary[]> {
  const { data, error } = await db().from("captains").select("*").order("display_name");
  if (error) throwDb(error);
  const territories = await fetchTerritories();

  let all = ((data ?? []) as CaptainRow[]).map((c) =>
    toSummary(coerceCaptainNumerics(c), territories),
  );
  if (filters.status) all = all.filter((c) => c.status === filters.status);
  if (filters.q) {
    const q = filters.q.toLowerCase();
    // displayName, not first + last: those are null for a non-person captain,
    // and displayName is what the list actually shows.
    all = all.filter((c) =>
      [c.displayName, c.email].filter(Boolean).join(" ").toLowerCase().includes(q),
    );
  }
  return all;
}

async function fetchCaptain(id: string): Promise<CaptainRow> {
  const { data, error } = await db().from("captains").select("*").eq("id", id).maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Captain");
  return coerceCaptainNumerics(data as CaptainRow);
}

export async function getCaptain(id: string): Promise<CaptainSummary> {
  const c = await fetchCaptain(id);
  return toSummary(c, await fetchTerritories());
}

/** Create the captain AND their empty 1:1 territory (people flow §4g). */
export async function createCaptainRecord(
  input: z.infer<typeof createCaptain>,
): Promise<CaptainSummary> {
  const client = db();
  const { data, error } = await client
    .from("captains")
    .insert({
      display_name: input.displayName,
      rt_number: input.rtNumber ?? null,
      first_name: input.firstName ?? null,
      last_name: input.lastName ?? null,
      email: input.email,
      phone: input.phone,
      pay_type: input.payType,
      pay_rate: input.payRate,
      pay_cadence: input.payCadence,
      start_date: input.startDate,
      end_date: input.endDate ?? null,
    })
    .select()
    .single();
  if (error) throwDb(error);
  const captain = data as CaptainRow;

  const { error: territoryError } = await client
    .from("captain_territories")
    .insert({ assigned_captain_id: captain.id });
  if (territoryError) {
    // No cross-statement transaction over PostgREST — undo the captain insert.
    await client.from("captains").delete().eq("id", captain.id);
    throwDb(territoryError);
  }

  // A note supplied at creation becomes the captain's first note; later edits go
  // through /api/notes rather than PATCH on the captain.
  if (input.note) await createNoteRecord("captain", captain.id, { text: input.note });

  return getCaptain(captain.id);
}

export async function updateCaptainRecord(
  id: string,
  input: z.infer<typeof updateCaptain>,
): Promise<CaptainSummary> {
  const current = await fetchCaptain(id);

  const patch: Record<string, unknown> = {};
  if (input.displayName !== undefined) patch.display_name = input.displayName;
  const renamed = recomposedDisplayName(current, input);
  if (renamed !== null) patch.display_name = renamed;
  if (input.rtNumber !== undefined) patch.rt_number = input.rtNumber;
  if (input.firstName !== undefined) patch.first_name = input.firstName;
  if (input.lastName !== undefined) patch.last_name = input.lastName;
  if (input.email !== undefined) patch.email = input.email;
  if (input.phone !== undefined) patch.phone = input.phone;
  if (input.payType !== undefined) patch.pay_type = input.payType;
  if (input.payRate !== undefined) patch.pay_rate = input.payRate;
  if (input.payCadence !== undefined) patch.pay_cadence = input.payCadence;
  if (input.startDate !== undefined) patch.start_date = input.startDate;
  if (input.endDate !== undefined) patch.end_date = input.endDate;

  const { error } = await db().from("captains").update(patch).eq("id", id);
  if (error) throwDb(error);

  // Pay config feeds the live calculation: rate/type changes ripple into every
  // open issue's unpaid cells immediately (cadence is informational only).
  if (input.payType !== undefined || input.payRate !== undefined) {
    await recalculateOpenIssues();
  }
  return getCaptain(id);
}

/**
 * Hard-delete a captain and their 1:1 territory.
 *
 * Refuses when the captain carries finance history: `captain_payouts.captain_id`
 * and `.substitute_captain_id` both reference `captains(id)` with no ON DELETE
 * clause, so Postgres would raise a foreign-key violation that surfaces as a
 * misleading "A referenced record does not exist." Check first and say the real
 * reason, because the caller has already confirmed an irreversible action.
 *
 * Deleting the territory sets `captain_territory_id` to NULL on every volunteer
 * in it (ON DELETE SET NULL) — see the confirmation copy in members-table.tsx.
 */
export async function deleteCaptain(id: string): Promise<void> {
  await fetchCaptain(id);

  const client = db();

  // Pre-flight the blocking references so the common case fails before any write.
  const [ownPayouts, substitutePayouts] = await Promise.all([
    client.from("captain_payouts").select("id").eq("captain_id", id).limit(1),
    client.from("captain_payouts").select("id").eq("substitute_captain_id", id).limit(1),
  ]);
  if (ownPayouts.error) throwDb(ownPayouts.error);
  if (substitutePayouts.error) throwDb(substitutePayouts.error);
  if ((ownPayouts.data ?? []).length > 0 || (substitutePayouts.data ?? []).length > 0) {
    throw conflict("This captain has payout history and cannot be deleted. Retire them instead.");
  }

  // Find the territory owned by this captain so we can remove it after unlinking.
  const { data: territoryData, error: territoryFetchError } = await client
    .from("captain_territories")
    .select("id")
    .eq("assigned_captain_id", id)
    .maybeSingle();
  if (territoryFetchError) throwDb(territoryFetchError);

  const { error } = await client.from("captains").delete().eq("id", id);
  if (error) throwDb(error);

  // No transaction is available through the REST client, so these two deletes
  // can't be atomic. Captain first is the safer half-state: the FK already sets
  // assigned_captain_id to NULL, and a captain-less territory is a state the
  // product supports and can reassign out of (§4k, same as retiring a captain).
  // A captain with no territory would not be.
  if (territoryData) {
    const { error: delTerritoryError } = await client
      .from("captain_territories")
      .delete()
      .eq("id", (territoryData as { id: string }).id);
    if (delTerritoryError) throwDb(delTerritoryError);
  }
}

/**
 * Undo a retirement. Clears `retired_at` and nothing else.
 *
 * Deliberately does NOT reclaim the territory retirement detached. A territory
 * holds at most one captain, so it may already have been handed to someone
 * else; taking it back here would silently displace them. Reassign by hand.
 *
 * No recalculation follows: the captain comes back with no territory, so there
 * is nothing for the open-issue cells to roll up from and every amount they
 * would touch is already zero.
 */
export async function reactivateCaptain(id: string): Promise<CaptainSummary> {
  const c = await fetchCaptain(id);
  if (!c.retired_at) throw conflict("Captain is not retired.");

  const { error } = await db().from("captains").update({ retired_at: null }).eq("id", id);
  if (error) throwDb(error);

  return getCaptain(id);
}

/** Soft retire; the territory becomes captain-less and awaits reassignment (§4k). */
export async function retireCaptain(
  id: string,
  input: z.infer<typeof retireMember> = {},
): Promise<CaptainSummary> {
  const c = await fetchCaptain(id);
  if (c.retired_at) throw conflict("Captain is already retired.");

  const client = db();
  const { error: retireError } = await client
    .from("captains")
    .update({ retired_at: today() })
    .eq("id", id);
  if (retireError) throwDb(retireError);

  const { error: territoryError } = await client
    .from("captain_territories")
    .update({ assigned_captain_id: null })
    .eq("assigned_captain_id", id);
  if (territoryError) throwDb(territoryError);

  // The drops this captain carried go back to having no captain, as a retired
  // volunteer's routes go vacant, so the office sees they need someone.
  const { error: dropsError } = await client
    .from("volunteer_routes")
    .update({ assigned_captain_id: null })
    .eq("assigned_captain_id", id)
    .is("deleted_at", null);
  if (dropsError) throwDb(dropsError);

  // The note goes in before the slower recalculation, so a recalculation that
  // fails can't lose it from a retirement that has already landed.
  if (input.note) await createNoteRecord("captain", id, { text: input.note });

  // Territory and drops are now detached, so open-issue cells no longer roll up
  // to this captain — recompute them to zero (unpaid cells only; paid stay frozen).
  await recalculateOpenIssues();

  return getCaptain(id);
}
