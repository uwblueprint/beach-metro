"use client";

import { Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

/**
 * Papers field: regular input padding, pulled left by that same padding so the value
 * lines up with the Papers header.
 */
const papersFieldClassName = cn(
  "-ml-3 flex h-8 w-[calc(100%+0.75rem)] items-center rounded-[4px] bg-transparent px-3 py-1 text-md tabular-nums",
  "outline outline-1 -outline-offset-1",
);

interface BundlePapersTableProps {
  /** Papers per bundle row. Use `0` for an empty/draft cell. */
  value: number[];
  onChange: (next: number[]) => void;
  /** Checked ⇒ this bundle gets a printed label. Controlled when `onLabelledChange` is set. */
  labelled?: boolean[];
  onLabelledChange?: (next: boolean[]) => void;
  /** Greys out the label ticks, for rows that aren't the bundles going out this issue. */
  labelsDisabled?: boolean;
  /** When true, the last row's papers cell starts in the active editing state. */
  startEditingLast?: boolean;
  /** Called when every row is either filled or removed — no empty error cells remain. */
  onValidityChange?: (valid: boolean) => void;
  className?: string;
}

function resizeFlags(prev: boolean[], length: number): boolean[] {
  if (prev.length === length) return prev;
  if (length > prev.length) {
    return [...prev, ...Array.from({ length: length - prev.length }, () => false)];
  }
  return prev.slice(0, length);
}

function shiftInvalidAfterRemove(prev: Set<number>, removedIndex: number): Set<number> {
  const next = new Set<number>();
  for (const i of prev) {
    if (i === removedIndex) continue;
    next.add(i > removedIndex ? i - 1 : i);
  }
  return next;
}

function parsePapersDraft(draft: string): number {
  const parsed = draft.trim() === "" ? 0 : Number.parseInt(draft, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function BundlePapersTable({
  value,
  onChange,
  labelled: labelledProp,
  onLabelledChange,
  labelsDisabled = false,
  startEditingLast = false,
  onValidityChange,
  className,
}: BundlePapersTableProps) {
  const [editingIndex, setEditingIndex] = useState<number | null>(
    startEditingLast && value.length > 0 ? value.length - 1 : null,
  );
  const [draft, setDraft] = useState(() => {
    if (startEditingLast && value.length > 0) {
      const papers = value[value.length - 1];
      return papers ? String(papers) : "";
    }
    return "";
  });
  /** Row indices left empty after blur — shown with a destructive border until filled or removed. */
  const [invalidRows, setInvalidRows] = useState<Set<number>>(() => new Set());
  const [internalLabelled, setInternalLabelled] = useState<boolean[]>(() => value.map(() => false));
  const labelledControlled = onLabelledChange !== undefined;
  const inputRef = useRef<HTMLInputElement>(null);

  function updateLabelled(next: boolean[]) {
    if (labelledControlled) onLabelledChange(next);
    else setInternalLabelled(next);
  }

  useEffect(() => {
    if (editingIndex != null) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingIndex]);

  useEffect(() => {
    if (value.length === 0) onChange([0]);
  }, [value.length, onChange]);

  const visibleInvalidRows = useMemo(() => {
    const next = new Set<number>();
    for (const i of invalidRows) {
      if (i < value.length && value[i] === 0) next.add(i);
    }
    return next;
  }, [invalidRows, value]);

  useEffect(() => {
    // Block save while any row is still empty — including a newly added draft row
    // before blur marks it with the destructive border.
    onValidityChange?.(value.every((papers) => papers > 0));
  }, [value, onValidityChange]);

  function setRowInvalid(index: number, invalid: boolean) {
    setInvalidRows((prev) => {
      const next = new Set(prev);
      if (invalid) next.add(index);
      else next.delete(index);
      return next;
    });
  }

  function startEdit(index: number) {
    setEditingIndex(index);
    setDraft(value[index] ? String(value[index]) : "");
  }

  function finishEdit(index: number, nextVal: number) {
    const next = [...value];
    next[index] = nextVal;
    onChange(next);
    setRowInvalid(index, nextVal === 0);
    setEditingIndex(null);
  }

  function commitEdit() {
    if (editingIndex == null) return;
    finishEdit(editingIndex, parsePapersDraft(draft));
  }

  function cancelEdit(index: number) {
    if (draft.trim() === "" || parsePapersDraft(draft) === 0) {
      setRowInvalid(index, true);
    }
    setEditingIndex(null);
  }

  function addRow() {
    const next = [...value, 0];
    onChange(next);
    const prevFlags = labelledControlled
      ? resizeFlags(labelledProp ?? [], value.length)
      : resizeFlags(internalLabelled, value.length);
    updateLabelled([...prevFlags, false]);
    setEditingIndex(next.length - 1);
    setDraft("");
  }

  function removeRow(index: number) {
    if (value.length <= 1) return;
    onChange(value.filter((_, i) => i !== index));
    const prevFlags = labelledControlled
      ? resizeFlags(labelledProp ?? [], value.length)
      : resizeFlags(internalLabelled, value.length);
    updateLabelled(prevFlags.filter((_, i) => i !== index));
    setInvalidRows((prev) => shiftInvalidAfterRemove(prev, index));
    if (editingIndex === index) setEditingIndex(null);
    else if (editingIndex != null && editingIndex > index) setEditingIndex(editingIndex - 1);
  }

  function setRowLabelled(index: number, next: boolean) {
    const prevFlags = labelledControlled
      ? resizeFlags(labelledProp ?? [], value.length)
      : resizeFlags(internalLabelled, value.length);
    const copy = [...prevFlags];
    copy[index] = next;
    updateLabelled(copy);
  }

  function toggleAllLabelled() {
    const flags = labelledControlled
      ? resizeFlags(labelledProp ?? [], value.length)
      : resizeFlags(internalLabelled, value.length);
    const allOn = flags.length > 0 && flags.every(Boolean);
    updateLabelled(Array.from({ length: value.length }, () => !allOn));
  }

  const canRemoveRow = value.length > 1;
  const flags = labelledControlled
    ? resizeFlags(labelledProp ?? [], value.length)
    : resizeFlags(internalLabelled, value.length);
  const labelledCount = flags.filter(Boolean).length;
  const allLabelled = flags.length > 0 && labelledCount === flags.length;
  const someLabelled = labelledCount > 0 && !allLabelled;

  return (
    <div className={cn("flex w-full flex-col gap-1", className)}>
      <div className="flex h-10 items-center gap-1 rounded-[8px] bg-bg-tertiary px-2 py-2">
        <div className="flex w-fit shrink-0 items-center pr-2">
          <Checkbox
            checked={allLabelled}
            indeterminate={someLabelled}
            aria-label={allLabelled ? "Unlabel all bundles" : "Label all bundles"}
            disabled={labelsDisabled}
            onCheckedChange={() => toggleAllLabelled()}
          />
        </div>
        <span className="ml-1 min-w-0 flex-1 text-md text-secondary">Bundle</span>
        <span className="min-w-0 flex-1 text-md text-secondary">Papers</span>
        <div className="flex size-[26px] shrink-0 items-center justify-center">
          <Button
            type="button"
            variant="text"
            size="icon-sm"
            aria-label="Add bundle"
            className="hover:bg-bg-quaternary"
            onClick={addRow}
          >
            <Plus />
          </Button>
        </div>
      </div>

      {value.map((papers, index) => {
        const invalid = visibleInvalidRows.has(index);

        return (
          <div
            key={index}
            className="group/bundle flex h-10 items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-bg-secondary"
          >
            <div className="flex w-fit shrink-0 items-center pr-2">
              <Checkbox
                checked={flags[index] === true}
                aria-label={`Label bundle ${index + 1}`}
                disabled={labelsDisabled}
                onCheckedChange={(checked) => setRowLabelled(index, checked === true)}
              />
            </div>
            <span className="ml-1 min-w-0 flex-1 tabular-nums text-md text-secondary">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              {editingIndex === index ? (
                <input
                  ref={inputRef}
                  type="text"
                  inputMode="numeric"
                  aria-label={`Papers for bundle ${index + 1}`}
                  aria-invalid={invalid || undefined}
                  value={draft}
                  onChange={(e) => {
                    const next = e.target.value.replace(/\D/g, "");
                    setDraft(next);
                    if (next.trim() !== "") setRowInvalid(index, false);
                  }}
                  onBlur={commitEdit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitEdit();
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      cancelEdit(index);
                    }
                  }}
                  className={cn(
                    papersFieldClassName,
                    "text-primary outline-active",
                    invalid && "outline-destructive",
                  )}
                />
              ) : (
                <button
                  type="button"
                  // An empty cell renders no text, so the state has to reach
                  // assistive tech through the name rather than the content.
                  // aria-invalid belongs on a form control, not on a button.
                  aria-label={
                    invalid
                      ? `Papers for bundle ${index + 1}, empty`
                      : `Papers for bundle ${index + 1}`
                  }
                  className={cn(
                    papersFieldClassName,
                    // No outline-none here. It would win over the field's own
                    // outline and collapse outline-style to none, taking the
                    // resting hairline and the destructive state with it.
                    "cursor-text text-left text-secondary",
                    invalid
                      ? "outline-destructive"
                      : "outline-transparent group-hover/bundle:outline-border",
                    "focus-visible:outline-active focus-visible:ring-2 focus-visible:ring-active/40",
                  )}
                  onClick={() => startEdit(index)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      startEdit(index);
                    }
                  }}
                >
                  {papers > 0 ? papers : ""}
                </button>
              )}
            </div>
            <div className="flex size-[26px] shrink-0 items-center justify-center">
              {canRemoveRow ? (
                <Button
                  type="button"
                  variant="text"
                  size="icon-sm"
                  aria-label={`Remove bundle ${index + 1}`}
                  className="text-secondary opacity-0 transition-[opacity,background-color,transform,scale,color] group-hover/bundle:opacity-100 hover:bg-bg-tertiary focus-visible:opacity-100"
                  onClick={() => removeRow(index)}
                >
                  <Trash2 />
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}

      <p className="px-2 pt-1 text-md text-tertiary">A checked bundle row will be labelled</p>
    </div>
  );
}

/** True when row count or any paper count differs — includes draft `0` rows. */
function papersRowsDiffer(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return true;
  return a.some((papers, index) => papers !== b[index]);
}

export { BundlePapersTable, papersRowsDiffer };
