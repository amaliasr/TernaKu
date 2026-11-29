"use client";

import { useRef, useState } from "react";
import { Warehouse } from "lucide-react";
import { useFarm } from "@/lib/store";
import { dateLabel, isProductionStocked, number } from "@/lib/domain";
import { warehouseEggLabel, warehouseEggType } from "@/lib/egg-types";
import type { Production } from "@/lib/types";
import { errorMessage } from "./ModuleUI";

function receiptGroups(rows: Production[]) {
  const groups: Production[][] = [];
  const byHarvest = new Map<string, Production[]>();
  for (const row of rows) {
    const groupKey = row.harvest_id && JSON.stringify([row.harvest_id, row.date, row.user_id, row.barn_id, warehouseEggType(row.category)]);
    const group = groupKey && byHarvest.get(groupKey);
    if (group && group.length === 1 && group[0].category !== row.category) {
      group.push(row);
    } else {
      const next = [row];
      groups.push(next);
      if (groupKey) byHarvest.set(groupKey, next);
    }
  }
  return groups;
}

export default function PendingHarvest() {
  const { state, user, command } = useFarm();
  const pending = receiptGroups(state.productions.filter(row => !isProductionStocked(row) && (user?.role === "admin" || row.user_id === user?.id)));
  const [busy, setBusy] = useState("");
  const saving = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function receive(rows: Production[]) {
    if (saving.current) return;
    saving.current = true; setBusy(rows[0].id); setError(""); setNotice("");
    try {
      await command("production.receive", rows.length === 1 ? { id: rows[0].id } : { ids: rows.map(row => row.id) });
      setNotice("Panen sudah masuk gudang. Stok tersedia bertambah.");
    }
    catch (cause) { setError(errorMessage(cause)); }
    finally { saving.current = false; setBusy(""); }
  }
  if (!pending.length && !error && !notice) return null;
  return <section className="panel p-3 mb-3" aria-label="Panen belum masuk gudang">
    <h2 className="h5">Panen belum masuk gudang {pending.length > 0 && <span>({pending.length})</span>}</h2>
    <p className="small text-muted">Pastikan telur sudah diterima di gudang, lalu masukkan catatan panen berikut. Jumlah ini belum termasuk stok tersedia.</p>
    {error && <p className="text-danger" role="alert">{error}</p>}
    {notice && <p className="text-success" role="status">{notice}</p>}
    <div className="d-grid gap-3">
      {pending.map(rows => {
        const row = rows[0];
        const total = (key: "eggs" | "kg" | "trays") => rows.reduce((sum, item) => sum + item[key], 0);
        return <article key={row.id} className="border rounded p-3">
          <strong>{warehouseEggLabel(row.category)} · {number(total("kg"), 3)} kg</strong>
          <p className="small mb-2">{number(total("eggs"))} butir · {number(total("trays"))} krat · {dateLabel(row.date)}<br />{state.users.find(member => member.id === row.user_id)?.name || "Karyawan"}</p>
          <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => void receive(rows)}><Warehouse size={18} />{busy === row.id ? "Menyimpan…" : "Masukkan ke gudang"}</button>
        </article>;
      })}
    </div>
  </section>;
}
