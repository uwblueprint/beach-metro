"use client";

import * as React from "react";
import { ChevronDown, Filter, MoreHorizontal, Plus, Trash2 } from "lucide-react";

import { PaymentCell } from "@/components/payment-cell";
import { ArchiveBanner } from "@/components/archive-banner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DatePicker } from "@/components/ui/date-picker";
import { PageBreadcrumb } from "@/components/ui/page-breadcrumb";
import { useOriginalLook, useTweak } from "@/components/dev-look-toggle";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import {
  useAddIssue,
  useArchiveYear,
  useClearOverride,
  useCreateYear,
  useDeleteIssue,
  useMarkPaid,
  useOverridePayout,
  useRenameIssue,
  useRenameYear,
  useSetCellComment,
  useSetSubstitute,
  useToggleIssueLock,
  useUnarchiveYear,
  useYearDetail,
  useYears,
  yearCsvUrl,
  type GridIssue,
} from "@/features/finances/api";

import {
  DEFAULT_FINANCES_FILTERS,
  NO_SUBSTITUTE,
  filterFinancesCaptains,
  filterFinancesIssues,
  formatChangedDate,
  formatCurrency,
  yearDateRange,
  type CellKey,
  type CellOverride,
  type FinancesFilterState,
  type IssueFilterValue,
  type PaymentFilterValue,
} from "./data";

/** Fixed column widths — table-layout:fixed; checking cells must not resize columns */
const ISSUE_COLUMN_WIDTH = 232;
const CAPTAIN_COLUMN_WIDTH = 133;

function OpenLockIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="size-3"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </svg>
  );
}

function ClosedLockIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className="size-3"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function IssueLockButton({ locked, onToggle }: { locked: boolean; onToggle: () => void }) {
  const ignoreClickRef = React.useRef(false);

  return (
    <button
      type="button"
      aria-label={locked ? "Unlock issue" : "Lock issue"}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (ignoreClickRef.current) return;
        ignoreClickRef.current = true;
        onToggle();
      }}
      onPointerLeave={() => {
        ignoreClickRef.current = false;
      }}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-[4px] p-2 text-muted-foreground transition-[background-color,color] duration-100 hover:bg-bg-secondary hover:text-primary [&_svg]:pointer-events-none",
        locked ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
      )}
    >
      <span aria-hidden className="relative block size-3">
        <span className={cn("absolute inset-0", locked ? "opacity-100" : "opacity-0")}>
          <ClosedLockIcon />
        </span>
        <span className={cn("absolute inset-0", locked ? "opacity-0" : "opacity-100")}>
          <OpenLockIcon />
        </span>
      </span>
    </button>
  );
}

function IssueDeleteButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Delete issue"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
      className="flex shrink-0 items-center justify-center rounded-[4px] p-2 text-muted-foreground opacity-0 transition-[background-color,color,opacity] duration-100 hover:bg-bg-secondary hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 [&_svg]:pointer-events-none"
    >
      <Trash2 className="size-3" strokeWidth={2} />
    </button>
  );
}

function IssueRowMenu({
  locked,
  canFreeze,
  canDelete,
  deleteDisabledReason,
  onToggleLock,
  onDelete,
}: {
  locked: boolean;
  canFreeze: boolean;
  canDelete: boolean;
  deleteDisabledReason?: string;
  onToggleLock: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label="Issue actions"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            className="flex size-7 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground transition-[background-color,color] duration-100 hover:bg-bg-secondary hover:text-primary data-popup-open:bg-bg-secondary [&_svg]:pointer-events-none"
          />
        }
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="bottom"
        sideOffset={4}
        collisionPadding={8}
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "end" }}
      >
        {canFreeze ? (
          <DropdownMenuItem onClick={onToggleLock}>
            {locked ? "Unfreeze" : "Freeze"}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          variant="destructive"
          disabled={!canDelete}
          title={canDelete ? undefined : deleteDisabledReason}
          onClick={onDelete}
        >
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type FilterSegmentOption<T extends string> = {
  value: T;
  label: string;
};

function FilterSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-primary">{label}</p>
      {children}
    </div>
  );
}

function FilterSegmentGroup<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (value: T) => void;
  options: FilterSegmentOption<T>[];
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const buttonRefs = React.useRef<Partial<Record<string, HTMLButtonElement>>>({});
  const [indicator, setIndicator] = React.useState({ left: 0, width: 0 });

  const updateIndicator = React.useCallback(() => {
    const container = containerRef.current;
    const button = buttonRefs.current[value];
    if (!container || !button) return;

    const containerRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();

    setIndicator({
      left: buttonRect.left - containerRect.left,
      width: buttonRect.width,
    });
  }, [value]);

  React.useLayoutEffect(() => {
    updateIndicator();
  }, [updateIndicator, options]);

  React.useEffect(() => {
    window.addEventListener("resize", updateIndicator);
    return () => window.removeEventListener("resize", updateIndicator);
  }, [updateIndicator]);

  return (
    <div ref={containerRef} className="relative flex rounded-full bg-bg-tertiary p-1">
      <div
        aria-hidden
        className="absolute top-1 bottom-1 rounded-full bg-bg transition-[left,width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
        style={{ left: indicator.left, width: indicator.width }}
      />
      {options.map((option) => {
        const isSelected = value === option.value;

        return (
          <button
            key={option.value}
            ref={(element) => {
              if (element) buttonRefs.current[option.value] = element;
              else delete buttonRefs.current[option.value];
            }}
            type="button"
            onClick={() => onChange(option.value)}
            className={cn(
              "relative z-10 flex-1 rounded-full px-2 py-1 text-sm transition-colors",
              isSelected ? "font-medium text-primary" : "text-muted-foreground hover:text-primary",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export default function FinancesPage() {
  const original = useOriginalLook();
  const tableCell = useTweak("border-[0.5px] border-hairline", "border-[0.5px] border-border");
  const tableHead = useTweak(
    "sticky top-0 z-10 border-x-[0.5px] border-b-[0.5px] border-hairline bg-bg",
    "border-[0.5px] border-border",
  );
  const rowHeight = useTweak("h-10", "h-12");
  const headerType = useTweak("text-md", "text-sm");
  const issuePad = useTweak("pl-6 pr-4", "px-4");
  const [selectedYearId, setSelectedYearId] = React.useState<string | null>(null);
  const [draftIssue, setDraftIssue] = React.useState<{ label: string } | null>(null);
  const [editingCell, setEditingCell] = React.useState<CellKey | null>(null);
  const [editValue, setEditValue] = React.useState("");
  const [confirmDialog, setConfirmDialog] = React.useState<{
    key: CellKey;
    value: string;
    originalValue: number;
  } | null>(null);
  const [overrideNote, setOverrideNote] = React.useState("");
  const [flashTriggers, setFlashTriggers] = React.useState<Partial<Record<CellKey, number>>>({});
  const [filters, setFilters] = React.useState<FinancesFilterState>(DEFAULT_FINANCES_FILTERS);
  const [draftFilters, setDraftFilters] =
    React.useState<FinancesFilterState>(DEFAULT_FINANCES_FILTERS);
  const [filtersOpen, setFiltersOpen] = React.useState(false);
  const [createTableOpen, setCreateTableOpen] = React.useState(false);
  const [newTableName, setNewTableName] = React.useState("");
  const [showArchiveBanner, setShowArchiveBanner] = React.useState(false);
  const [isEditingTableTitle, setIsEditingTableTitle] = React.useState(false);
  const [tableTitleEditValue, setTableTitleEditValue] = React.useState("");
  const [editingIssueId, setEditingIssueId] = React.useState<string | null>(null);
  const [issueNameEditValue, setIssueNameEditValue] = React.useState("");
  const [deleteIssueTarget, setDeleteIssueTarget] = React.useState<{
    id: string;
    name: string;
  } | null>(null);

  const { data: years, isError: yearsFailed, error: yearsError } = useYears();
  // Default to the newest non-archived year, matching what the overview picks.
  const defaultYear = years?.find((y) => !y.archived) ?? years?.[0];
  const activeYearId = selectedYearId ?? defaultYear?.id ?? null;

  const { data: year, isPending, isError, error } = useYearDetail(activeYearId);

  const createYear = useCreateYear();
  const renameYear = useRenameYear();
  const archiveYear = useArchiveYear();
  const unarchiveYear = useUnarchiveYear();
  const addIssue = useAddIssue(activeYearId);
  const renameIssue = useRenameIssue(activeYearId);
  const deleteIssue = useDeleteIssue(activeYearId);
  const toggleLock = useToggleIssueLock(activeYearId);
  const overridePayout = useOverridePayout(activeYearId);
  const clearOverride = useClearOverride(activeYearId);
  const markPaid = useMarkPaid(activeYearId);
  const setSubstitute = useSetSubstitute(activeYearId);
  const setCellComment = useSetCellComment(activeYearId);

  const tableOptions = (years ?? []).map((y) => ({
    id: y.id,
    label: y.archived ? `${y.name} (archived)` : y.name,
    archived: y.archived,
  }));
  const selectedTable = tableOptions.find((o) => o.id === activeYearId) ?? tableOptions[0];
  const tableDisplayLabel = year?.name ?? selectedTable?.label ?? "";
  const isArchivedYear = year?.archived ?? false;
  const archivedYearDateRange = isArchivedYear && year ? yearDateRange(year.startDate) : null;

  // Memoised so the `?? []` fallbacks do not produce a new array identity on every
  // render, which would make every downstream memo recompute for nothing.
  const allIssues = React.useMemo<GridIssue[]>(() => year?.issues ?? [], [year]);

  // Captains are sorted alphabetically server-side, so column order is stable.
  const allCaptains = React.useMemo(() => year?.captains ?? [], [year]);

  const visibleCaptains = React.useMemo(
    () => filterFinancesCaptains(allCaptains, filters),
    [allCaptains, filters],
  );
  const visibleCaptainIds = React.useMemo(
    () => visibleCaptains.map((c) => c.id),
    [visibleCaptains],
  );
  const visibleIssues = React.useMemo(
    () => filterFinancesIssues(allIssues, filters, visibleCaptainIds),
    [allIssues, filters, visibleCaptainIds],
  );
  const isEmptyTable = allIssues.length === 0 && !draftIssue;

  /** Every cell keyed by payout id, so lookups do not walk the grid each render. */
  const cellsByPayoutId = React.useMemo(() => {
    const map = new Map<string, GridIssue["cells"][number]>();
    for (const issue of allIssues) for (const cell of issue.cells) map.set(cell.payoutId, cell);
    return map;
  }, [allIssues]);

  /**
   * Who can be picked as a substitute: every other captain, plus "None".
   * The column owner is excluded per cell at render time — covering yourself is
   * the same as nobody covering. One person may cover several captains, so this
   * is not capped. How the grid should show that is still open with design.
   */
  const otherCaptainNames = React.useMemo(() => allCaptains.map((c) => c.name), [allCaptains]);

  function handleFiltersOpenChange(open: boolean) {
    if (open) setDraftFilters(filters);
    setFiltersOpen(open);
  }

  function updateDraftFilters(patch: Partial<FinancesFilterState>) {
    setDraftFilters((prev) => ({ ...prev, ...patch }));
  }

  function toggleDraftCaptainFilter(captainId: string, checked: boolean) {
    setDraftFilters((prev) => ({
      ...prev,
      captains: checked
        ? [...prev.captains, captainId]
        : prev.captains.filter((id) => id !== captainId),
    }));
  }

  function clearDraftFilters() {
    setDraftFilters(DEFAULT_FINANCES_FILTERS);
  }

  const dateRangeInvalid =
    draftFilters.startDate !== "" &&
    draftFilters.endDate !== "" &&
    draftFilters.startDate > draftFilters.endDate;

  function applyFilters() {
    if (dateRangeInvalid) return;
    setFilters(draftFilters);
    setFiltersOpen(false);
  }

  function handleSelectTable(tableId: string) {
    setSelectedYearId(tableId);
    setEditingCell(null);
    setDraftIssue(null);
    const next = tableOptions.find((o) => o.id === tableId);
    setShowArchiveBanner(next?.archived ?? false);
  }

  function handleArchiveTable() {
    if (!activeYearId || isArchivedYear) return;
    archiveYear.mutate(activeYearId, { onSuccess: () => setShowArchiveBanner(true) });
  }

  function openCreateTableDialog() {
    setNewTableName("");
    setCreateTableOpen(true);
  }

  function closeCreateTableDialog() {
    setCreateTableOpen(false);
    setNewTableName("");
  }

  function handleCreateTable() {
    const name = newTableName.trim();
    if (!name) return;
    // The start date sets the reporting quarters. There is no field for it in the
    // design, so a new table starts on the first of the current month, which is
    // the least surprising default for "I am starting a year now".
    const now = new Date();
    const startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
    createYear.mutate(
      { name, startDate },
      {
        onSuccess: (created) => {
          setSelectedYearId(created.id);
          setShowArchiveBanner(false);
          closeCreateTableDialog();
        },
      },
    );
  }

  function startTableTitleEdit() {
    if (isArchivedYear || !year) return;
    setTableTitleEditValue(year.name);
    setIsEditingTableTitle(true);
  }

  function cancelTableTitleEdit() {
    setIsEditingTableTitle(false);
    setTableTitleEditValue("");
  }

  function commitTableTitleEdit() {
    const name = tableTitleEditValue.trim();
    if (!activeYearId || !name || name === year?.name) return cancelTableTitleEdit();
    renameYear.mutate({ yearId: activeYearId, name }, { onSettled: cancelTableTitleEdit });
  }

  function handleTableTitleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitTableTitleEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelTableTitleEdit();
    }
  }

  function startIssueNameEdit(issue: GridIssue) {
    if (isArchivedYear) return;
    setIssueNameEditValue(issue.name);
    setEditingIssueId(issue.id);
  }

  function cancelIssueNameEdit() {
    setEditingIssueId(null);
    setIssueNameEditValue("");
  }

  function commitIssueNameEdit(issueId: string, originalName: string) {
    const name = issueNameEditValue.trim();
    if (!name || name === originalName) return cancelIssueNameEdit();
    renameIssue.mutate({ issueId, name }, { onSettled: cancelIssueNameEdit });
  }

  function handleIssueNameKeyDown(
    event: React.KeyboardEvent<HTMLInputElement>,
    issueId: string,
    originalName: string,
  ) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitIssueNameEdit(issueId, originalName);
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelIssueNameEdit();
    }
  }

  function handleCommentChange(key: CellKey, comment: string | null) {
    setCellComment.mutate({ payoutId: key, comment: comment?.trim() || null });
  }

  /**
   * The picker offers every other captain plus "None". Choosing "None" (or the
   * column's own captain, if it were still listed) clears the substitute.
   */
  function handleSubstituteChange(key: CellKey, columnCaptainId: string, nextName: string) {
    const target = allCaptains.find((c) => c.name === nextName);
    const substituteCaptainId =
      nextName === NO_SUBSTITUTE || !target || target.id === columnCaptainId ? null : target.id;
    setSubstitute.mutate({
      payoutId: key,
      substituteCaptainId,
      substituteCaptainName: substituteCaptainId ? (target?.name ?? null) : null,
    });
  }

  /** Allowed any time the issue is open. One way: paid is final, there is no untick. */
  function handleMarkPaid(key: CellKey) {
    if (isArchivedYear) return;
    markPaid.mutate(key);
  }

  function handleDoubleClick(key: CellKey) {
    if (isArchivedYear) return;
    const cell = cellsByPayoutId.get(key);
    if (!cell || cell.paid) return;
    setEditingCell(key);
    setEditValue(String(cell.effectiveAmount));
  }

  function handleEditSubmit(key: CellKey) {
    const cell = cellsByPayoutId.get(key);
    if (!cell) return setEditingCell(null);

    const parsed = parseFloat(editValue);
    if (Number.isNaN(parsed) || parsed < 0) return setEditingCell(null);

    // Typing the calculated value back into an overridden cell means "no override",
    // so the override is cleared and the cell follows the calculation again.
    if (cell.calculationStatus === "overridden" && parsed === cell.calculatedAmount) {
      setEditingCell(null);
      clearOverride.mutate(key, {
        onSuccess: () => setFlashTriggers((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 })),
      });
      return;
    }
    if (parsed === cell.effectiveAmount) return setEditingCell(null);

    setEditingCell(null);
    setOverrideNote("");
    setConfirmDialog({ key, value: String(parsed), originalValue: cell.effectiveAmount });
  }

  function closeConfirmDialog() {
    setConfirmDialog(null);
    setOverrideNote("");
  }

  function confirmEdit() {
    if (!confirmDialog) return;
    const note = overrideNote.trim();
    if (!note) return;

    const { key, value } = confirmDialog;
    overridePayout.mutate(
      { payoutId: key, amount: parseFloat(value), reason: note },
      {
        onSuccess: () => {
          setFlashTriggers((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
        },
      },
    );
    closeConfirmDialog();
  }

  function handleAddIssue() {
    if (isArchivedYear || draftIssue) return;
    setDraftIssue({ label: "" });
  }

  function closeDeleteIssueDialog() {
    setDeleteIssueTarget(null);
  }

  function confirmDeleteIssue() {
    if (!deleteIssueTarget) return;
    const { id } = deleteIssueTarget;
    deleteIssue.mutate(id, { onSettled: closeDeleteIssueDialog });
  }

  function commitDraftIssue() {
    const label = draftIssue?.label.trim();
    setDraftIssue(null);
    if (!label || !activeYearId) return;
    // No date field in the design, so a new issue is dated today in Toronto. Its
    // position in the year (and so its reporting quarter) follows from that.
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Toronto",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    addIssue.mutate({ name: label, date: today });
  }

  function handleDraftKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitDraftIssue();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraftIssue(null);
    }
  }

  function handleDraftBlur() {
    commitDraftIssue();
  }

  /** One lock per issue ("these numbers are settled"), a bulk freeze over its cells. */
  const lockInFlightRef = React.useRef(false);
  function toggleIssueLock(issueId: string, locked: boolean) {
    if (isArchivedYear || lockInFlightRef.current) return;
    lockInFlightRef.current = true;
    if (editingCell && cellsByPayoutId.get(editingCell)?.payoutId) setEditingCell(null);
    toggleLock.mutate(
      { issueId, locked },
      {
        onSettled: () => {
          lockInFlightRef.current = false;
        },
      },
    );
  }

  function handleExportCsv() {
    if (activeYearId) window.location.href = yearCsvUrl(activeYearId);
  }

  if (isError || yearsFailed) {
    return (
      <div className="page-container">
        <div className="page">
          <div className="flex h-full min-h-0 flex-col">
            <div className="page-header-container">
              <h1 className="text-md text-primary">Finances</h1>
            </div>
            <p className="p-6 text-md text-secondary">
              {(error ?? yearsError) instanceof Error
                ? (error ?? yearsError)!.message
                : "Could not load this finance table."}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (isPending || !year) {
    return (
      <div className="page-container">
        <div className="page">
          <div className="flex h-full min-h-0 flex-col">
            <div className="page-header-container">
              <h1 className="text-md text-primary">Finances</h1>
            </div>
            <p className="p-6 text-md text-secondary">Loading finance table…</p>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="page-container">
      <div className="page">
        <div className="flex h-full min-h-0 flex-col">
          {original ? (
            <PageBreadcrumb
              className="pr-[18px]"
              root="Finances"
              current={
                <div
                  className={cn(
                    "inline-flex min-w-0 items-center",
                    original ? "gap-1" : isEditingTableTitle ? "gap-1" : "-ml-1.5",
                  )}
                >
                  {isEditingTableTitle ? (
                    <span className="inline-grid items-center [&>*]:col-start-1 [&>*]:row-start-1">
                      <span
                        aria-hidden
                        className="invisible whitespace-pre px-0 text-md font-medium"
                      >
                        {tableTitleEditValue || tableDisplayLabel}
                      </span>
                      <input
                        autoFocus
                        value={tableTitleEditValue}
                        onChange={(event) => setTableTitleEditValue(event.target.value)}
                        onKeyDown={handleTableTitleKeyDown}
                        onBlur={cancelTableTitleEdit}
                        onFocus={(event) => event.target.select()}
                        aria-label="Table name"
                        className="w-full min-w-0 border-0 bg-transparent p-0 text-md font-medium text-primary outline outline-2 outline-active -outline-offset-2"
                      />
                    </span>
                  ) : null}
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          aria-label="Switch table"
                          className={
                            original
                              ? "-ml-1 gap-1 px-1.5 font-medium"
                              : "h-auto gap-1 px-1.5 font-medium text-md text-secondary"
                          }
                          onDoubleClick={!isEditingTableTitle ? startTableTitleEdit : undefined}
                        />
                      }
                    >
                      {!isEditingTableTitle && (
                        <span className="text-md text-tertiary">{tableDisplayLabel}</span>
                      )}
                      <ChevronDown className="size-3.5 text-muted-foreground" strokeWidth={2} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      side="bottom"
                      sideOffset={4}
                      className="min-w-56"
                    >
                      <DropdownMenuRadioGroup
                        value={activeYearId ?? ""}
                        onValueChange={handleSelectTable}
                      >
                        {tableOptions.map((option) => {
                          const isSelected = option.id === activeYearId;

                          return (
                            <DropdownMenuRadioItem
                              key={option.id}
                              value={option.id}
                              className={cn(
                                "data-checked:font-medium",
                                option.archived && !isSelected && "text-muted-foreground",
                              )}
                            >
                              {option.label}
                            </DropdownMenuRadioItem>
                          );
                        })}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              }
              actions={
                <>
                  <Button variant="default" size="sm" onClick={handleExportCsv}>
                    Export as CSV
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="text"
                          size="icon"
                          aria-label="More actions"
                          className="text-secondary data-popup-open:bg-bg-tertiary"
                        />
                      }
                    >
                      <MoreHorizontal className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {!isArchivedYear && (
                        <DropdownMenuItem onClick={handleArchiveTable}>
                          Archive table
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onClick={openCreateTableDialog}>
                        Create new table
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              }
            />
          ) : (
            <div className="page-header-container">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="shrink-0 text-md text-primary">Finances</h1>
                <div
                  className={cn(
                    "inline-flex min-w-0 items-center",
                    original ? "gap-1" : isEditingTableTitle ? "gap-1" : "-ml-1.5",
                  )}
                >
                  {isEditingTableTitle ? (
                    <span className="inline-grid items-center [&>*]:col-start-1 [&>*]:row-start-1">
                      <span
                        aria-hidden
                        className="invisible whitespace-pre px-0 text-md font-medium"
                      >
                        {tableTitleEditValue || tableDisplayLabel}
                      </span>
                      <input
                        autoFocus
                        value={tableTitleEditValue}
                        onChange={(event) => setTableTitleEditValue(event.target.value)}
                        onKeyDown={handleTableTitleKeyDown}
                        onBlur={cancelTableTitleEdit}
                        onFocus={(event) => event.target.select()}
                        aria-label="Table name"
                        className="w-full min-w-0 border-0 bg-transparent p-0 text-md font-medium text-primary outline outline-2 outline-active -outline-offset-2"
                      />
                    </span>
                  ) : null}
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          aria-label="Switch table"
                          className={
                            original
                              ? "-ml-1 gap-1 px-1.5 font-medium"
                              : "h-auto gap-1 px-1.5 font-medium text-md text-secondary"
                          }
                          onDoubleClick={!isEditingTableTitle ? startTableTitleEdit : undefined}
                        />
                      }
                    >
                      {!isEditingTableTitle && (
                        <span className={cn("text-md", !original && "text-secondary")}>
                          {tableDisplayLabel}
                        </span>
                      )}
                      <ChevronDown
                        className={cn(
                          "size-3.5",
                          original ? "text-muted-foreground" : "text-secondary",
                        )}
                        strokeWidth={2}
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      side="bottom"
                      sideOffset={4}
                      className="min-w-56"
                    >
                      <DropdownMenuRadioGroup
                        value={activeYearId ?? ""}
                        onValueChange={handleSelectTable}
                      >
                        {tableOptions.map((option) => {
                          const isSelected = option.id === activeYearId;

                          return (
                            <DropdownMenuRadioItem
                              key={option.id}
                              value={option.id}
                              className={cn(
                                "data-checked:font-medium",
                                option.archived && !isSelected && "text-muted-foreground",
                              )}
                            >
                              {option.label}
                            </DropdownMenuRadioItem>
                          );
                        })}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Popover open={filtersOpen} onOpenChange={handleFiltersOpenChange}>
                  <PopoverTrigger
                    render={
                      <Button
                        type="button"
                        variant="text"
                        size="icon"
                        aria-label="Filter"
                        className="text-secondary data-popup-open:bg-bg-tertiary"
                      >
                        <Filter className="size-4" strokeWidth={1.5} />
                      </Button>
                    }
                  />
                  <PopoverContent
                    align="end"
                    side="bottom"
                    sideOffset={4}
                    className="w-[280px] gap-2.5 rounded-lg bg-bg p-3 text-md text-primary"
                  >
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-medium text-primary">Filters</p>

                      <FilterSection label="Issue">
                        <FilterSegmentGroup<IssueFilterValue>
                          value={draftFilters.issue}
                          onChange={(issue) => updateDraftFilters({ issue })}
                          options={[
                            { value: "all", label: "All" },
                            { value: "open", label: "Open" },
                            { value: "closed", label: "Closed" },
                          ]}
                        />
                      </FilterSection>

                      <FilterSection label="Payment">
                        <FilterSegmentGroup<PaymentFilterValue>
                          value={draftFilters.payment}
                          onChange={(payment) => updateDraftFilters({ payment })}
                          options={[
                            { value: "all", label: "All" },
                            { value: "paid", label: "Paid" },
                            { value: "unpaid", label: "Unpaid" },
                          ]}
                        />
                      </FilterSection>

                      <FilterSection label="Date">
                        <div className="flex items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <DatePicker
                              label="Start Date"
                              value={draftFilters.startDate}
                              onChange={(startDate) => updateDraftFilters({ startDate })}
                              max={draftFilters.endDate}
                            />
                          </div>
                          <span aria-hidden className="shrink-0 text-sm text-muted-foreground">
                            →
                          </span>
                          <div className="min-w-0 flex-1">
                            <DatePicker
                              label="End Date"
                              value={draftFilters.endDate}
                              onChange={(endDate) => updateDraftFilters({ endDate })}
                              min={draftFilters.startDate}
                            />
                          </div>
                        </div>
                        {dateRangeInvalid ? (
                          <p className="text-sm text-destructive">
                            Start date must be on or before the end date.
                          </p>
                        ) : null}
                      </FilterSection>

                      <div className="border-t border-hairline" />

                      <FilterSection label="Captain">
                        <div className="flex flex-col gap-2">
                          {allCaptains.map((captain) => {
                            const checked = draftFilters.captains.includes(captain.id);

                            return (
                              <label
                                key={captain.id}
                                className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground"
                              >
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(nextChecked) =>
                                    toggleDraftCaptainFilter(captain.id, nextChecked)
                                  }
                                  className={
                                    original
                                      ? "border-border bg-bg data-checked:border-primary data-checked:bg-primary data-checked:text-bg"
                                      : undefined
                                  }
                                />
                                {captain.name}
                              </label>
                            );
                          })}
                        </div>
                      </FilterSection>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-hairline pt-2.5">
                      <Button type="button" variant="text" size="sm" onClick={clearDraftFilters}>
                        Clear all
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={dateRangeInvalid}
                        onClick={applyFilters}
                      >
                        Apply
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>

                <Button variant="default" size="sm" onClick={handleExportCsv}>
                  Export as CSV
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="text"
                        size="icon"
                        aria-label="More actions"
                        className="text-secondary data-popup-open:bg-bg-tertiary"
                      />
                    }
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {!isArchivedYear && (
                      <DropdownMenuItem onClick={handleArchiveTable}>
                        Archive table
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={openCreateTableDialog}>
                      Create new table
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          )}

          <div
            className={
              original
                ? "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6"
                : "flex min-h-0 flex-1 flex-col overflow-hidden"
            }
          >
            {showArchiveBanner && archivedYearDateRange && (
              <div className={cn(!original && "shrink-0 px-4 pt-4")}>
                <ArchiveBanner
                  dateRange={archivedYearDateRange}
                  onDismiss={() => setShowArchiveBanner(false)}
                  onUnarchive={
                    activeYearId
                      ? () =>
                          unarchiveYear.mutate(activeYearId, {
                            onSuccess: () => setShowArchiveBanner(false),
                          })
                      : undefined
                  }
                />
              </div>
            )}

            {original ? (
              <div className="flex justify-end">
                <Popover open={filtersOpen} onOpenChange={handleFiltersOpenChange}>
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        aria-label="Filter"
                        className={cn(
                          "flex size-7 shrink-0 items-center justify-center rounded-[8px] border-[0.5px] border-border bg-bg text-muted-foreground transition-[background-color,color,border-color] duration-300 ease-out",
                          "hover:border-transparent hover:bg-bg-secondary hover:text-primary",
                          "data-popup-open:border-transparent data-popup-open:bg-bg-tertiary data-popup-open:text-primary data-popup-open:hover:bg-bg-tertiary",
                        )}
                      >
                        <Filter className="size-4" strokeWidth={1.5} />
                      </button>
                    }
                  />
                  <PopoverContent
                    align="end"
                    side="bottom"
                    sideOffset={4}
                    className="w-[280px] gap-2.5 rounded-lg bg-bg p-3 text-md text-primary"
                  >
                    <div className="flex flex-col gap-2">
                      <p className="text-sm font-medium text-primary">Filters</p>

                      <FilterSection label="Issue">
                        <FilterSegmentGroup<IssueFilterValue>
                          value={draftFilters.issue}
                          onChange={(issue) => updateDraftFilters({ issue })}
                          options={[
                            { value: "all", label: "All" },
                            { value: "open", label: "Open" },
                            { value: "closed", label: "Closed" },
                          ]}
                        />
                      </FilterSection>

                      <FilterSection label="Payment">
                        <FilterSegmentGroup<PaymentFilterValue>
                          value={draftFilters.payment}
                          onChange={(payment) => updateDraftFilters({ payment })}
                          options={[
                            { value: "all", label: "All" },
                            { value: "paid", label: "Paid" },
                            { value: "unpaid", label: "Unpaid" },
                          ]}
                        />
                      </FilterSection>

                      <FilterSection label="Date">
                        <div className="flex items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <DatePicker
                              label="Start Date"
                              value={draftFilters.startDate}
                              onChange={(startDate) => updateDraftFilters({ startDate })}
                              max={draftFilters.endDate}
                            />
                          </div>
                          <span aria-hidden className="shrink-0 text-sm text-muted-foreground">
                            →
                          </span>
                          <div className="min-w-0 flex-1">
                            <DatePicker
                              label="End Date"
                              value={draftFilters.endDate}
                              onChange={(endDate) => updateDraftFilters({ endDate })}
                              min={draftFilters.startDate}
                            />
                          </div>
                        </div>
                        {dateRangeInvalid ? (
                          <p className="text-sm text-destructive">
                            Start date must be on or before the end date.
                          </p>
                        ) : null}
                      </FilterSection>

                      <div className="border-t border-hairline" />

                      <FilterSection label="Captain">
                        <div className="flex flex-col gap-2">
                          {allCaptains.map((captain) => {
                            const checked = draftFilters.captains.includes(captain.id);

                            return (
                              <label
                                key={captain.id}
                                className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground"
                              >
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(nextChecked) =>
                                    toggleDraftCaptainFilter(captain.id, nextChecked)
                                  }
                                  className={
                                    original
                                      ? "border-border bg-bg data-checked:border-primary data-checked:bg-primary data-checked:text-bg"
                                      : undefined
                                  }
                                />
                                {captain.name}
                              </label>
                            );
                          })}
                        </div>
                      </FilterSection>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-hairline pt-2.5">
                      <Button type="button" variant="text" size="sm" onClick={clearDraftFilters}>
                        Clear all
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={dateRangeInvalid}
                        onClick={applyFilters}
                      >
                        Apply
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            ) : null}

            <div className={original ? "overflow-hidden bg-bg" : "min-h-0 flex-1 overflow-hidden"}>
              <Table
                containerClassName={original ? undefined : "h-full overflow-auto"}
                className="w-full table-fixed border-collapse"
              >
                <colgroup>
                  <col style={{ width: ISSUE_COLUMN_WIDTH }} />
                  {visibleCaptains.map((captain) => (
                    <col key={captain.id} style={{ width: CAPTAIN_COLUMN_WIDTH }} />
                  ))}
                </colgroup>
                <TableHeader className="[&_tr]:border-0">
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead
                      className={cn(
                        "h-10 font-medium text-muted-foreground",
                        headerType,
                        issuePad,
                        tableHead,
                      )}
                      style={{ width: ISSUE_COLUMN_WIDTH, minWidth: ISSUE_COLUMN_WIDTH }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span>Issue</span>
                        {!isEmptyTable && !isArchivedYear && (
                          <Button
                            type="button"
                            variant="text"
                            size="icon-xs"
                            aria-label="Add issue"
                            disabled={!!draftIssue}
                            onClick={handleAddIssue}
                            className="size-6 shrink-0 text-muted-foreground hover:text-primary"
                          >
                            <Plus className="size-3.5" strokeWidth={1.5} />
                          </Button>
                        )}
                      </div>
                    </TableHead>
                    {visibleCaptains.map((captain) => (
                      <TableHead
                        key={captain.id}
                        className={cn(
                          cn("h-10 px-4 font-medium text-muted-foreground", headerType),
                          tableHead,
                        )}
                        style={{ width: CAPTAIN_COLUMN_WIDTH, minWidth: CAPTAIN_COLUMN_WIDTH }}
                      >
                        {captain.name}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody className="[&_tr:last-child]:border-0">
                  {isEmptyTable && !isArchivedYear && (
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableCell
                        className={cn(rowHeight, issuePad, tableCell)}
                        style={{ width: ISSUE_COLUMN_WIDTH, minWidth: ISSUE_COLUMN_WIDTH }}
                      >
                        <Button type="button" variant="outline" size="sm" onClick={handleAddIssue}>
                          Add Issue
                        </Button>
                      </TableCell>
                      {visibleCaptains.map((captain) => (
                        <TableCell
                          key={`empty-${captain.id}`}
                          className={cn(rowHeight, tableCell)}
                          style={{ width: CAPTAIN_COLUMN_WIDTH, minWidth: CAPTAIN_COLUMN_WIDTH }}
                        />
                      ))}
                    </TableRow>
                  )}
                  {draftIssue && (
                    <TableRow className="border-0 hover:bg-transparent">
                      <TableCell
                        className={cn(
                          cn(
                            "relative z-10 outline outline-2 outline-active -outline-offset-2",
                            rowHeight,
                            issuePad,
                          ),
                          tableCell,
                        )}
                        style={{ width: ISSUE_COLUMN_WIDTH, minWidth: ISSUE_COLUMN_WIDTH }}
                      >
                        <input
                          autoFocus
                          placeholder="Issue Name"
                          value={draftIssue.label}
                          onChange={(e) => setDraftIssue({ label: e.target.value })}
                          onKeyDown={handleDraftKeyDown}
                          onBlur={handleDraftBlur}
                          aria-label="Issue name"
                          className="w-full border-0 bg-transparent p-0 text-md text-primary outline-none placeholder:text-quaternary"
                        />
                      </TableCell>
                      {visibleCaptains.map((captain) => (
                        <TableCell
                          key={`draft-${captain.id}`}
                          className={cn(rowHeight, tableCell)}
                          style={{ width: CAPTAIN_COLUMN_WIDTH, minWidth: CAPTAIN_COLUMN_WIDTH }}
                        />
                      ))}
                    </TableRow>
                  )}
                  {visibleIssues.map((issue) => {
                    const isIssueLocked = issue.locked;
                    const isFrozen = issue.cells.some(
                      (cell) => cell.calculationStatus === "frozen",
                    );
                    const isIssueClosed = issue.status === "closed";
                    const hasPaidCell = issue.cells.some((cell) => cell.paid);
                    const canDeleteIssue = !isArchivedYear && !isIssueClosed && !hasPaidCell;

                    return (
                      <TableRow
                        key={issue.id}
                        className="group border-0 hover:bg-transparent has-aria-expanded:bg-transparent"
                      >
                        <TableCell
                          className={cn(
                            cn(rowHeight, "py-2 text-md text-primary", issuePad),
                            tableCell,
                          )}
                          style={{ width: ISSUE_COLUMN_WIDTH, minWidth: ISSUE_COLUMN_WIDTH }}
                        >
                          <div className="flex h-full w-full items-center justify-between gap-2">
                            {editingIssueId === issue.id ? (
                              <input
                                autoFocus
                                type="text"
                                value={issueNameEditValue}
                                onChange={(e) => setIssueNameEditValue(e.target.value)}
                                onKeyDown={(e) => handleIssueNameKeyDown(e, issue.id, issue.name)}
                                onBlur={() => commitIssueNameEdit(issue.id, issue.name)}
                                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-md text-primary outline-none"
                              />
                            ) : (
                              <span
                                className={cn(
                                  "min-w-0 whitespace-nowrap",
                                  !isArchivedYear && "cursor-text",
                                )}
                                onDoubleClick={
                                  !isArchivedYear ? () => startIssueNameEdit(issue) : undefined
                                }
                              >
                                {issue.name}
                              </span>
                            )}
                            <div className="ml-auto flex shrink-0 items-center">
                              {!original && isFrozen && (
                                <span
                                  className="flex size-7 items-center justify-center text-secondary"
                                  title="Frozen"
                                  aria-label="Frozen"
                                >
                                  <ClosedLockIcon />
                                </span>
                              )}
                              {!isArchivedYear &&
                                (original ? (
                                  !isIssueClosed ? (
                                    <div className="flex shrink-0 items-center">
                                      {canDeleteIssue && (
                                        <IssueDeleteButton
                                          onClick={() =>
                                            setDeleteIssueTarget({
                                              id: issue.id,
                                              name: issue.name,
                                            })
                                          }
                                        />
                                      )}
                                      <IssueLockButton
                                        locked={isIssueLocked}
                                        onToggle={() => toggleIssueLock(issue.id, isIssueLocked)}
                                      />
                                    </div>
                                  ) : null
                                ) : (
                                  <IssueRowMenu
                                    locked={isFrozen}
                                    canFreeze={!isIssueClosed}
                                    canDelete={canDeleteIssue}
                                    deleteDisabledReason={
                                      isIssueClosed
                                        ? "Closed issues cannot be deleted."
                                        : "Issues with a paid cell cannot be deleted."
                                    }
                                    onToggleLock={() => toggleIssueLock(issue.id, isFrozen)}
                                    onDelete={() =>
                                      setDeleteIssueTarget({
                                        id: issue.id,
                                        name: issue.name,
                                      })
                                    }
                                  />
                                ))}
                            </div>
                          </div>
                        </TableCell>
                        {visibleCaptains.map((captain) => {
                          const cell = issue.cells.find((c) => c.captainId === captain.id);
                          const cellKey = cell?.payoutId ?? `${issue.id}-${captain.id}`;
                          if (!cell) {
                            return (
                              <TableCell
                                key={cellKey}
                                className={cn(rowHeight, "px-4", tableCell)}
                                style={{
                                  width: CAPTAIN_COLUMN_WIDTH,
                                  minWidth: CAPTAIN_COLUMN_WIDTH,
                                }}
                              >
                                <span className="text-md text-muted-foreground">—</span>
                              </TableCell>
                            );
                          }

                          const key: CellKey = cell.payoutId;
                          const isEditing = editingCell === key;
                          const overridden = cell.calculationStatus === "overridden";
                          const override: CellOverride | undefined = overridden
                            ? {
                                amount: cell.effectiveAmount,
                                originalValue: cell.calculatedAmount,
                                note: cell.overrideReason ?? "",
                              }
                            : undefined;
                          // Quantity implied by the formula, so the popover can show
                          // "N x rate" without a request per cell.
                          const quantity =
                            captain.payRate > 0
                              ? Math.round(cell.calculatedAmount / captain.payRate)
                              : 0;

                          return (
                            <TableCell
                              key={cellKey}
                              className={cn("p-0", tableCell)}
                              style={{
                                width: CAPTAIN_COLUMN_WIDTH,
                                minWidth: CAPTAIN_COLUMN_WIDTH,
                              }}
                            >
                              <PaymentCell
                                key={cell.payoutId}
                                value={cell.effectiveAmount}
                                paid={cell.paid}
                                substituteCaptain={cell.substituteCaptainName ?? NO_SUBSTITUTE}
                                substituteOptions={[
                                  NO_SUBSTITUTE,
                                  ...otherCaptainNames.filter((name) => name !== captain.name),
                                ]}
                                onSubstituteChange={(nextName) =>
                                  handleSubstituteChange(key, captain.id, nextName)
                                }
                                paymentDetail={{
                                  captainName: captain.name,
                                  issueLabel: issue.name,
                                  lastModified: formatChangedDate(cell.updatedAt),
                                  territory: `${captain.name}'s territory`,
                                  bundleCount: quantity,
                                  ratePerBundle: captain.payRate,
                                  calculatedAmount: cell.calculatedAmount,
                                }}
                                comment={cell.comment ?? undefined}
                                onCommentChange={(nextComment) =>
                                  handleCommentChange(key, nextComment)
                                }
                                overridden={overridden}
                                override={override}
                                flashTrigger={flashTriggers[key] ?? 0}
                                onMarkPaid={() => handleMarkPaid(key)}
                                isEditing={isEditing}
                                editValue={editValue}
                                onEditValueChange={setEditValue}
                                onEditSubmit={() => handleEditSubmit(key)}
                                onEditCancel={() => setEditingCell(null)}
                                onDoubleClick={() => handleDoubleClick(key)}
                                readOnly={isArchivedYear}
                                issueClosed={isIssueClosed}
                                isLocked={isIssueLocked}
                              />
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <Dialog
              open={createTableOpen}
              onOpenChange={(open) => !open && closeCreateTableDialog()}
            >
              <DialogContent className="gap-6 border-hairline p-5">
                <div className="flex flex-col gap-4">
                  <DialogTitle className="text-md font-normal text-primary">
                    New Finance Table
                  </DialogTitle>

                  <Input
                    placeholder="2027 Payments"
                    value={newTableName}
                    onChange={(e) => setNewTableName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleCreateTable();
                      }
                    }}
                    aria-label="Finance table name"
                    className="h-auto rounded-lg border-hairline bg-bg px-3 py-2 text-md"
                  />
                </div>

                <DialogFooter className="mt-0 justify-end gap-2 border-t-0 p-0">
                  <Button type="button" variant="default" onClick={closeCreateTableDialog}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={!newTableName.trim()}
                    onClick={handleCreateTable}
                  >
                    Create Table
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={!!confirmDialog} onOpenChange={(open) => !open && closeConfirmDialog()}>
              <DialogContent className="gap-0 overflow-hidden p-0">
                <DialogHeader className="border-b border-border px-6 py-4">
                  <DialogTitle className="text-md font-medium leading-snug">
                    Leave a note to override{" "}
                    {confirmDialog
                      ? `${formatCurrency(confirmDialog.originalValue)} to ${formatCurrency(parseFloat(confirmDialog.value))}`
                      : ""}
                  </DialogTitle>
                </DialogHeader>

                <div className="flex flex-col gap-3 px-6 py-4">
                  <DialogDescription className="text-md text-primary">
                    This will replace the calculated value with a manual entry.
                  </DialogDescription>
                  <Textarea
                    placeholder="Enter a description..."
                    value={overrideNote}
                    onChange={(e) => setOverrideNote(e.target.value)}
                    aria-label="Override note"
                  />
                </div>

                <DialogFooter className="mt-0 gap-2 border-t border-border px-6 py-4">
                  <Button type="button" variant="default" onClick={closeConfirmDialog}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    disabled={!overrideNote.trim()}
                    onClick={confirmEdit}
                  >
                    Override
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog
              open={!!deleteIssueTarget}
              onOpenChange={(open) => !open && closeDeleteIssueDialog()}
            >
              <DialogContent className="gap-0 overflow-hidden p-0">
                <DialogHeader className="border-b border-border px-6 py-4">
                  <DialogTitle className="text-md font-medium leading-snug">
                    Delete {deleteIssueTarget?.name ?? "issue"}?
                  </DialogTitle>
                </DialogHeader>

                <div className="flex flex-col gap-3 px-6 py-4">
                  <DialogDescription className="text-md text-primary">
                    This removes the issue and its payment cells. You can&apos;t undo this.
                  </DialogDescription>
                </div>

                <DialogFooter className="mt-0 gap-2 border-t border-border px-6 py-4">
                  <Button type="button" variant="default" onClick={closeDeleteIssueDialog}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    disabled={deleteIssue.isPending}
                    onClick={confirmDeleteIssue}
                  >
                    Delete
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </div>
    </div>
  );
}
