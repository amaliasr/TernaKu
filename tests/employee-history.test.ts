import assert from "node:assert/strict";
import test from "node:test";
import { employeeHistoryWindow, employeeRecords, latestTeamChange, mergeTeamRecords, nextJakartaDayDelay } from "../src/lib/employee-history";

const actor = { id: "me", can_check_stock: true };
const row = (id: string, date: string, user_id = "me") => ({ id, date, user_id, created_at: `${date.slice(0, 10)}T10:00:00+07:00` });

test("today lists use the transaction date in WIB and remain personal for stock checkers", () => {
  const rows = [row("yesterday", "2026-11-07"), row("today", "2026-11-08"), row("other", "2026-11-08", "other"), row("utc-today", "2026-11-07T17:00:00Z"), row("tomorrow", "2026-11-08T17:00:00Z")];
  assert.deepEqual(employeeRecords(rows, actor, { from: "2026-11-08", to: "2026-11-08" }).map(r => r.id).sort(), ["today", "utc-today"]);
});

test("history includes exactly thirty dates across month/year and leap-day boundaries", () => {
  assert.deepEqual(employeeHistoryWindow("2027-01-01"), { from: "2026-12-03", to: "2027-01-01" });
  assert.deepEqual(employeeHistoryWindow("2028-03-01"), { from: "2028-02-01", to: "2028-03-01" });
  const range = employeeHistoryWindow("2026-11-08");
  assert.deepEqual(employeeRecords([row("old", "2026-10-09"), row("first", "2026-10-10"), row("last", "2026-11-08"), row("future", "2026-11-09")], actor, range).map(r => r.id), ["last", "first"]);
});

test("team history requires checker permission and supports one employee/date range without changing source", () => {
  const rows = [row("mine", "2026-11-08"), row("other", "2026-11-07", "other")];
  const range = employeeHistoryWindow("2026-11-08");
  assert.equal(employeeRecords(rows, actor, range, "team").length, 2);
  assert.deepEqual(employeeRecords(rows, actor, range, "team", "other").map(r => r.id), ["other"]);
  assert.deepEqual(employeeRecords(rows, { id: "me" }, range, "team").map(r => r.id), ["mine"]);
  assert.deepEqual(rows.map(r => r.id), ["mine", "other"]);
  assert.deepEqual(employeeRecords(rows, actor, { from: "2026-11-08", to: "2026-11-07" }), []);
});

test("rollover timer targets midnight Jakarta independently of the device timezone", () => {
  assert.equal(nextJakartaDayDelay(new Date("2026-11-08T16:59:59.900Z")), 150);
  assert.equal(nextJakartaDayDelay(new Date("2026-11-08T17:00:00.000Z")), 86_400_050);
});

test("shared summaries select the requested Jakarta dates and keep the accessible record once", () => {
  const own = { ...row("same-id", "2026-11-08"), total: 100_000 };
  const shared = [
    { ...own, total: 80_000 },
    { ...row("coworker", "2026-11-07T17:00:00Z", "other"), total: 50_000 },
    { ...row("previous-day", "2026-11-07T16:59:59Z", "other"), total: 60_000 },
  ];
  const range = { from: "2026-11-08", to: "2026-11-08" };
  const selected = mergeTeamRecords(shared, [own], range);
  assert.deepEqual(selected.map(record => record.id).sort(), ["coworker", "same-id"]);
  assert.equal(selected.find(record => record.id === "same-id")?.total, 100_000);
  assert.deepEqual(mergeTeamRecords(shared, [{ ...own, date: "2026-11-07" }], range).map(record => record.id), ["coworker"]);
  assert.deepEqual(mergeTeamRecords(shared, [own], range, "other").map(record => record.id), ["coworker"]);
  assert.deepEqual(mergeTeamRecords(shared, [own], { from: "2026-11-09", to: "2026-11-08" }), []);
});

test("only relevant notices refresh team lists, including edits", () => {
  const sale = { id: "sale", activity: "sale.create" as const };
  assert.equal(latestTeamChange([{ id: "price" }, { id: "stock", activity: "stock.add" }, sale]), "sale");
  assert.equal(latestTeamChange([{ id: "price" }, { id: "edit", activity: "record.edit" }, sale]), "edit");
  assert.equal(latestTeamChange([{ id: "price" }]), undefined);
});
