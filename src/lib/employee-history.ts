import { businessDate, today } from "./domain";
import type { FarmActivity, Notification } from "./types";

export type EmployeeHistoryScope = "mine" | "team";
export interface EmployeeHistoryRange { from: string; to: string }

/** Thirty calendar days in Jakarta, including the current day. */
export function employeeHistoryWindow(day = today()): EmployeeHistoryRange {
  const start = new Date(`${day}T00:00:00+07:00`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { from: today(start), to: day };
}

export function nextJakartaDayDelay(now = new Date()): number {
  const midnight = new Date(`${today(now)}T00:00:00+07:00`).getTime();
  return Math.max(1, midnight + 86_400_000 - now.getTime() + 50);
}

const teamChanges = new Set<FarmActivity>([
  "sale.create", "production.create", "production.stocked", "production.receive", "record.edit",
]);

export function latestTeamChange(notices: Pick<Notification, "id" | "activity">[]): string | undefined {
  return notices.find(row => row.activity && teamChanges.has(row.activity))?.id;
}

export function employeeRecords<T extends { date: string; user_id: string; created_at: string }>(
  rows: T[],
  actor: { id: string; can_check_stock?: boolean },
  range: EmployeeHistoryRange,
  scope: EmployeeHistoryScope = "mine",
  employeeId = "",
): T[] {
  const team = scope === "team" && actor.can_check_stock === true;
  return historyRecords(rows, range, team ? employeeId : actor.id);
}

type HistoryRow = { id: string; date: string; user_id: string; created_at: string };

/** Overlay full records the current account already has permission to open. */
export function mergeTeamRecords<T extends HistoryRow>(
  shared: T[], accessible: T[], range: EmployeeHistoryRange, employeeId = "",
): T[] {
  const byId = new Map(shared.map(row => [row.id, row]));
  for (const row of accessible) byId.set(row.id, row);
  return historyRecords([...byId.values()], range, employeeId);
}

function historyRecords<T extends { date: string; user_id: string; created_at: string }>(
  rows: T[], range: EmployeeHistoryRange, employeeId: string,
): T[] {
  if (!range.from || !range.to || range.from > range.to) return [];
  const selected: { row: T; date: string }[] = [];
  for (const row of rows) {
    if (employeeId && row.user_id !== employeeId) continue;
    const date = businessDate(row.date);
    if (date >= range.from && date <= range.to) selected.push({ row, date });
  }
  return selected.sort((a, b) => b.date.localeCompare(a.date) || b.row.created_at.localeCompare(a.row.created_at)).map(item => item.row);
}
