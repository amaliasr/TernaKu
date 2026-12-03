"use client";

import { useFarm } from "@/lib/store";
import { notificationDateTime } from "@/lib/notification-format";
import { dateLabel, number } from "@/lib/domain";
import { warehouseEggLabel } from "@/lib/egg-types";
import type { Category, EditableRecord, RecordEntity, StockMovement } from "@/lib/types";
import { Pill } from "./ModuleUI";

export type EditableEntity = RecordEntity | "stock_movement";

export function isRecordEditLocked(entity: EditableEntity, record: EditableRecord & { locked?: boolean }) {
  return record.edit_locked ?? (entity !== "sale" && record.locked === true);
}

export function canEditMovement(movement: StockMovement) {
  return movement.kind === "return" || movement.kind === "reconcile" || movement.kind === "production";
}

export function EditedBadge({ record }: { record: Pick<EditableRecord, "edited_at"> }) {
  return record.edited_at ? <Pill tone="blue">Edited</Pill> : null;
}

const labels: Record<string, string> = {
  date: "Tanggal",
  stocked_at: "Tanggal masuk gudang",
  eggs: "Jumlah butir",
  kg: "Berat (kg)",
  trays: "Jumlah krat",
  notes: "Catatan",
  barn_id: "Kandang",
  customer: "Pelanggan",
  phone: "Nomor HP",
  area: "Tujuan penjualan",
  items: "Telur terjual",
  total: "Total penjualan",
  balance: "Sisa tagihan",
};

function editValue(key: string, value: unknown, barns: { id: string; name: string }[]): string {
  if (value === null || value === undefined || value === "") return "—";
  if ((key === "date" || key === "stocked_at") && typeof value === "string") {
    return value.length > 10 ? notificationDateTime(value) : dateLabel(value);
  }
  if (key === "barn_id") return barns.find(barn => barn.id === value)?.name ?? "Kandang lama";
  if (key === "items" && Array.isArray(value)) {
    return value.map((item: { category?: Category; kg?: number; eggs?: number; trays?: number }) => [
      item.category && warehouseEggLabel(item.category),
      item.kg != null && `${number(item.kg, 3)} kg`,
      item.eggs != null && `${number(item.eggs, 0)} butir`,
      item.trays != null && `${number(item.trays, 0)} krat`,
    ].filter(Boolean).join(" · ")).join(" / ") || "—";
  }
  if (typeof value === "number") return number(value, 3);
  return typeof value === "string" ? value : "—";
}

export function RecordEditHistory({ record }: { record: EditableRecord }) {
  const { state } = useFarm();
  if (!record.edited_at) return null;
  const history = record.edit_history ?? [];
  return (
    <details className="mt-3 border rounded-3 p-3">
      <summary className="fw-semibold">Riwayat edit{history.length ? ` (${history.length})` : ""}</summary>
      {history.length === 0 && <p className="text-muted small mt-2 mb-0">Terakhir diedit {notificationDateTime(record.edited_at)}.</p>}
      {history.slice().reverse().map((edit, index) => (
        <div key={`${edit.edited_at}-${index}`} className="border-top pt-2 mt-2">
          <strong>{edit.editor_name || state.users.find(person => person.id === edit.edited_by)?.name || "Petugas"}</strong>
          <time dateTime={edit.edited_at} className="text-muted small d-block">{notificationDateTime(edit.edited_at)}</time>
          <p className="small my-2 text-break">{edit.reason}</p>
          <ul className="small ps-3 mb-0">
            {Object.entries(labels).filter(([key]) => Object.hasOwn(edit.after, key)).map(([key, label]) => (
              <li key={key} className="text-break mb-1">
                <strong>{label}</strong>{" "}
                <span className="text-muted">{editValue(key, edit.before[key], state.barns)}</span>
                {" → "}{editValue(key, edit.after[key], state.barns)}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}
