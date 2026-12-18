// Financial years: the yearly tables (finance flow §4a, §4h, §4i).
import type { z } from "zod";

import { conflict, notFound } from "@/lib/api/errors";
import type {
  createFinancialYear,
  updateFinancialYear,
  yearsQuery,
} from "@/lib/validation/finance";
import type { CaptainPayoutRow, CaptainRow, FinancialYearRow, IssueRow, PayType } from "@/types/db";

import { calculationStatus, effectiveAmount } from "./derive";
import { recalculateOpenIssues } from "./recalc";
import { coerceCaptainNumerics, coercePayoutNumerics, db, throwDb } from "./shared";

export interface YearSummary {
  id: string;
  name: string;
  archived: boolean;
  /** The month the year starts; quarter filters are relative to it. */
  startDate: string;
  issueCount: number;
}

export interface YearDetail {
  id: string;
  name: string;
  archived: boolean;
  /** The month the year starts; the header shows the range from it. */
  startDate: string;
  /**
   * Column set: every captain appearing in this year's payout cells. Pay config
   * rides along so the cell popover can show "N bundles x rate" without a
   * request per cell.
   */
  captains: Array<{ id: string; name: string; payType: PayType; payRate: number }>;
  issues: Array<{
    id: string;
    name: string;
    date: string;
    status: "open" | "closed";
    /**
     * Derived, not stored: every cell is either frozen or paid, and there is at
     * least one. One lock per issue, modelled as a bulk freeze over the per-cell
     * state rather than a new column.
     */
    locked: boolean;
    cells: Array<{
      payoutId: string;
      captainId: string;
      /** What the formula says, before any override or freeze. */
      calculatedAmount: number;
      effectiveAmount: number;
      calculationStatus: "calculated" | "frozen" | "overridden";
      /** Shown in the cell popover next to the amount. */
      overrideReason: string | null;
      /** Free-standing note, a different thing from the override reason. */
      comment: string | null;
      /** The captain who covered this issue, if one is recorded. */
      substituteCaptainId: string | null;
      substituteCaptainName: string | null;
      paid: boolean;
      /** When anything stored on the cell last changed, as an ISO timestamp. */
      updatedAt: string;
    }>;
  }>;
}

export async function listYears(filters: z.infer<typeof yearsQuery>): Promise<YearSummary[]> {
  const client = db();
  const [yRes, iRes] = await Promise.all([
    // Newest first, so the screens' "first unarchived year" default matches the
    // overview API's newest-start-date default.
    client.from("financial_years").select("*").order("start_date", { ascending: false }),
    client.from("issues").select("id, financial_year_id"),
  ]);
  if (yRes.error) throwDb(yRes.error);
  if (iRes.error) throwDb(iRes.error);
  const issues = (iRes.data ?? []) as Pick<IssueRow, "id" | "financial_year_id">[];

  let all = ((yRes.data ?? []) as FinancialYearRow[]).map((y) => ({
    id: y.id,
    name: y.name,
    archived: y.archived,
    startDate: y.start_date,
    issueCount: issues.filter((i) => i.financial_year_id === y.id).length,
  }));
  if (filters.archived !== undefined) all = all.filter((y) => y.archived === filters.archived);
  return all;
}

async function fetchYear(id: string): Promise<FinancialYearRow> {
  const { data, error } = await db().from("financial_years").select("*").eq("id", id).maybeSingle();
  if (error) throwDb(error);
  if (!data) throw notFound("Financial year");
  return data as FinancialYearRow;
}

/** The table: issues × captain payout cells (finance flow §1). */
export async function getYearDetail(id: string): Promise<YearDetail> {
  const year = await fetchYear(id);
  const client = db();

  const { data: issueData, error: issueError } = await client
    .from("issues")
    .select("*")
    .eq("financial_year_id", id)
    .order("date", { ascending: false });
  if (issueError) throwDb(issueError);
  const issues = (issueData ?? []) as IssueRow[];

  const issueIds = issues.map((i) => i.id);
  const { data: payoutData, error: payoutError } =
    issueIds.length > 0
      ? await client.from("captain_payouts").select("*").in("issue_id", issueIds)
      : { data: [], error: null };
  if (payoutError) throwDb(payoutError);
  const payouts = ((payoutData ?? []) as CaptainPayoutRow[]).map(coercePayoutNumerics);

  const { data: captainData, error: captainError } = await client
    .from("captains")
    .select("id, display_name, pay_type, pay_rate");
  if (captainError) throwDb(captainError);
  const captains = (
    (captainData ?? []) as Pick<CaptainRow, "id" | "display_name" | "pay_type" | "pay_rate">[]
  ).map(coerceCaptainNumerics);

  const nameOf = (cid: string | null): string | null => {
    if (!cid) return null;
    const c = captains.find((x) => x.id === cid);
    return c ? c.display_name : "Unknown captain";
  };

  // Payouts come back unordered. First-seen Set order would reshuffle columns
  // on refetch and make an edit look like it landed under a different captain.
  const columnCaptainIds = [...new Set(payouts.map((p) => p.captain_id))].sort((a, b) => {
    const nameA = nameOf(a) ?? a;
    const nameB = nameOf(b) ?? b;
    return nameA.localeCompare(nameB) || a.localeCompare(b);
  });

  return {
    id: year.id,
    name: year.name,
    archived: year.archived,
    startDate: year.start_date,
    captains: columnCaptainIds.map((cid) => {
      const c = captains.find((x) => x.id === cid);
      return {
        id: cid,
        name: nameOf(cid) ?? "Unknown captain",
        payType: c?.pay_type ?? "bundle",
        payRate: c?.pay_rate ?? 0,
      };
    }),
    issues: issues.map((i) => {
      const cellsByCaptain = new Map(
        payouts.filter((p) => p.issue_id === i.id).map((p) => [p.captain_id, p]),
      );
      const cells = columnCaptainIds
        .map((cid) => cellsByCaptain.get(cid))
        .filter((p): p is CaptainPayoutRow => p != null);
      return {
        id: i.id,
        name: i.name,
        date: i.date,
        status: i.status,
        // Paid counts as locked: a paid cell already refuses every edit, so an
        // issue whose cells are all paid reads as locked without being frozen.
        locked: cells.length > 0 && cells.every((p) => p.paid || p.frozen_amount !== null),
        cells: cells.map((p) => ({
          payoutId: p.id,
          captainId: p.captain_id,
          calculatedAmount: p.calculated_amount,
          effectiveAmount: effectiveAmount(p),
          calculationStatus: calculationStatus(p),
          overrideReason: p.override_reason,
          comment: p.comment,
          substituteCaptainId: p.substitute_captain_id,
          substituteCaptainName: nameOf(p.substitute_captain_id),
          paid: p.paid,
          updatedAt: p.updated_at,
        })),
      };
    }),
  };
}

export async function createYear(input: z.infer<typeof createFinancialYear>): Promise<YearSummary> {
  const { data, error } = await db()
    .from("financial_years")
    .insert({ name: input.name, start_date: input.startDate })
    .select()
    .single();
  if (error) throwDb(error); // unique name violation → 409
  const y = data as FinancialYearRow;
  return { id: y.id, name: y.name, archived: y.archived, startDate: y.start_date, issueCount: 0 };
}

/** Archive: the table stays fully accessible (finance flow §4i). */
export async function archiveYear(id: string): Promise<YearSummary> {
  const year = await fetchYear(id);
  if (year.archived) throw conflict("Financial year is already archived.");
  const { error } = await db().from("financial_years").update({ archived: true }).eq("id", id);
  if (error) throwDb(error);
  const detail = await fetchYear(id);
  const { data } = await db().from("issues").select("id").eq("financial_year_id", id);
  return {
    id: detail.id,
    name: detail.name,
    archived: detail.archived,
    startDate: detail.start_date,
    issueCount: (data ?? []).length,
  };
}

/** Unarchive: reverses an accidental archive. */
export async function unarchiveYear(id: string): Promise<YearSummary> {
  const year = await fetchYear(id);
  if (!year.archived) throw conflict("Financial year is not archived.");
  const { error } = await db().from("financial_years").update({ archived: false }).eq("id", id);
  if (error) throwDb(error);
  // Archived years skip recalculation, so the year's open issues catch up on
  // whatever changed hands while it was archived.
  await recalculateOpenIssues();
  const detail = await fetchYear(id);
  const { data } = await db().from("issues").select("id").eq("financial_year_id", id);
  return {
    id: detail.id,
    name: detail.name,
    archived: detail.archived,
    startDate: detail.start_date,
    issueCount: (data ?? []).length,
  };
}

/** Read-only CSV export of the year table (finance flow §4h). */
export async function exportYearCsv(id: string): Promise<{ filename: string; csv: string }> {
  const detail = await getYearDetail(id);
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

  const header = ["Issue", "Date", "Status", ...detail.captains.map((c) => esc(c.name))];
  const lines = [header.join(",")];
  for (const issue of detail.issues) {
    const cells = detail.captains.map((c) => {
      const cell = issue.cells.find((x) => x.captainId === c.id);
      if (!cell) return "";
      const paid = cell.paid ? " (paid)" : "";
      const coveredBy = cell.substituteCaptainName
        ? ` (covered by ${cell.substituteCaptainName})`
        : "";
      return esc(`${cell.effectiveAmount.toFixed(2)}${paid}${coveredBy}`);
    });
    lines.push([esc(issue.name), issue.date, issue.status, ...cells].join(","));
  }
  // The name goes in a download header, which takes plain ASCII only, so a year
  // named "2026–2027" with its en dash is cut down to letters, digits and hyphens.
  const slug = detail.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return { filename: `finances-${slug}.csv`, csv: lines.join("\n") + "\n" };
}

/**
 * Rename a year. Only the name is editable: the start date fixes the reporting
 * quarters (finance flow §4a), so changing it after issues exist would silently
 * move every issue into a different quarter on the overview.
 */
export async function updateYearRecord(
  id: string,
  input: z.infer<typeof updateFinancialYear>,
): Promise<YearSummary> {
  await fetchYear(id);
  const { error } = await db().from("financial_years").update({ name: input.name }).eq("id", id);
  if (error) throwDb(error);
  const years = await listYears({});
  const updated = years.find((y) => y.id === id);
  if (!updated) throw notFound("Financial year");
  return updated;
}
