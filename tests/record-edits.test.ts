import test from "node:test";
import assert from "node:assert/strict";
import { closingEggStock, eggStock, emptyState, executeCommand, pickupBalance, replaceBusinessDate } from "../src/lib/domain";
import type { CommandPayload, State } from "../src/lib/types";

const now = new Date("2026-12-03T09:00:00Z");
const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC9sAAAAASUVORK5CYII=";
const command = (state: State, actor: string, action: string, payload: CommandPayload) =>
  executeCommand(state, actor, action, payload, now);

function farm() {
  const state = emptyState();
  state.users = [
    { id: "owner", name: "Admin", email: "admin@example.test", role: "admin", active: true, target: 0 },
    { id: "worker", name: "Dina", email: "dina@example.test", role: "employee", active: true, target: 0 },
    { id: "coworker", name: "Ayu", email: "ayu@example.test", role: "employee", active: true, target: 0 },
  ];
  state.prices = [{
    id: "daily", effective_at: "2026-12-01", good_price: 28000, cracked_price: 18000,
    created_at: "2026-12-01T00:00:00+07:00", created_by: "owner",
  }];
  return command(state, "worker", "production.create", {
    date: "2026-12-01",
    items: [
      { category: "skm", eggs: 120, kg: 12, trays: 3 },
      { category: "cracked", eggs: 10, kg: 1, trays: 0 },
    ],
  });
}

test("moving a harvest keeps the related lines and stock dates aligned and tracks real changes", () => {
  const initial = farm();
  const payload = {
    entity: "production", id: initial.productions[0].id, expected_edited_at: null,
    reason: "Salah memilih tanggal dan hitung", changes: { date: "2026-12-02", eggs: 110, kg: 11 },
  };
  assert.throws(() => command(initial, "coworker", "record.edit", payload), /milik|karyawan/i);
  const next = command(initial, "worker", "record.edit", payload);
  assert.deepEqual(next.productions.map(row => row.date), ["2026-12-02", "2026-12-02"]);
  assert.deepEqual(next.productions[0].edit_history?.[0].before, { date: "2026-12-01", eggs: 120, kg: 12 });
  assert.deepEqual(next.productions[1].edit_history?.[0].after, { date: "2026-12-02" });
  assert.deepEqual(eggStock(next, "skm"), { eggs: 110, kg: 11, trays: 3 });
  assert.deepEqual(closingEggStock(next, "skm", "2026-12-01", "2026-12-03"), { eggs: 0, kg: 0 });
  assert.deepEqual(closingEggStock(next, "skm", "2026-12-02", "2026-12-03"), { eggs: 110, kg: 11 });
  assert.throws(() => command(next, "worker", "record.edit", payload), /sudah berubah/);
  assert.deepEqual(next.notifications.filter(row => row.activity === "record.edit").map(row => row.user_id).sort(), ["coworker", "owner", "worker"]);
});

test("an employee can edit a sale using its original price and leave the egg count on automatic", () => {
  const initial = command(farm(), "worker", "sale.create", {
    date: "2026-12-03T03:04:56Z", stock_source: "warehouse", warehouse_pool: true, customer: "Dewi",
    photo, payment_method: "cash", paid: 10000, items: [{ category: "skm", kg: 3, trays: 1 }],
  });
  const sale = initial.sales[0];
  const date = replaceBusinessDate(sale.date, "2026-12-02");
  assert.equal(date, "2026-12-02T10:04:56+07:00");
  assert.equal(replaceBusinessDate("2026-12-01", "2026-12-02"), "2026-12-02");
  const payload = {
    entity: "sale", id: sale.id, expected_edited_at: null, reason: "Ganti tanggal dan berat penjualan",
    changes: { date, items: [{ id: sale.items[0].id, eggs: null, kg: 2, trays: 1 }] },
  };
  const next = command(initial, "worker", "record.edit", payload);
  assert.deepEqual(next.sales[0].payments, sale.payments);
  assert.equal(next.sales[0].photo, photo);
  assert.equal(next.sales[0].items[0].eggs, 20);
  assert.equal(next.sales[0].items[0].eggs_estimated, true);
  assert.equal(next.sales[0].total, 56000);
  assert.equal(next.sales[0].balance, 46000);
  assert.equal(next.sales[0].items[0].unit_price, sale.items[0].unit_price);
  const locked = command(initial, "owner", "record.lock", { entity: "sale", id: sale.id, locked: true });
  assert.throws(() => command(locked, "worker", "record.edit", payload), /diajukan/);
});

test("editing a warehouse return updates the pickup without a duplicate movement", () => {
  const initial = command(farm(), "worker", "pickup.create", {
    date: "2026-12-01", category: "skm", eggs: 60, kg: 6, trays: 2, area: "Pasar",
  });
  const pickup = initial.pickups[0];
  const returned = command(initial, "worker", "pickup.return", { id: pickup.id, eggs: 20, kg: 2, trays: 1 });
  const movement = returned.stock_movements?.find(row => row.kind === "return");
  assert.ok(movement);
  const next = command(returned, "worker", "record.edit", {
    entity: "stock_movement", id: movement.id, reason: "Retur yang benar adalah 30 butir",
    changes: { date: "2026-12-02", eggs: 30, kg: 3 },
  });
  assert.equal(next.stock_movements?.length, returned.stock_movements?.length);
  assert.equal(next.pickups[0].returned_eggs, 30);
  assert.equal(pickupBalance(next, pickup.id).eggs, 30);
  assert.equal(eggStock(next, "skm").eggs, 90);
  assert.equal(next.stock_movements?.find(row => row.id === movement.id)?.edit_history?.[0].before.eggs, 20);
});
