"use client";

import { useState } from "react";
import { House, ShoppingBag, Wheat } from "lucide-react";
import { dateLabel, feedStock, money, number } from "@/lib/domain";
import { useFarm } from "@/lib/store";
import styles from "./EmployeeWorkspace.module.css";

export default function EmployeeFeed({ onEntry }: { onEntry: (kind: "feed.purchase" | "feed.use") => void }) {
  const { state } = useFarm();
  const [tab, setTab] = useState<"use" | "purchase">("use");
  const [shown, setShown] = useState(8);
  const feeds = new Map(state.feeds.map(feed => [feed.id, feed.name]));
  const barns = new Map(state.barns.map(barn => [barn.id, barn.name]));
  const history = tab === "use"
    ? state.feed_usages.map(row => ({
      ...row,
      label: barns.get(row.barn_id) ?? "Kandang ayam",
      detail: `${feeds.get(row.feed_id) ?? "Pakan"} · ${number(row.quantity, 3)} kg`,
    }))
    : state.feed_purchases.map(row => ({
      ...row,
      label: row.supplier,
      detail: `${row.items.map(item => `${feeds.get(item.feed_id) ?? "Pakan"} ${number(item.quantity, 3)} kg`).join(", ")} · ${money(row.total)}`,
    }));
  history.sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));

  return (
    <section className={styles.section}>
      <h1 className="h4 mb-1">Pakan ternak</h1>
      <p className="mb-2">Catat pakan yang dibeli dan pakan yang diberikan ke kandang.</p>
      <div className={styles.stockActions}>
        <button type="button" className={styles.primaryButton} onClick={() => { setTab("use"); setShown(8); onEntry("feed.use"); }} disabled={!state.feeds.length || !state.barns.length}>
          <House size={20} /> Catat pemberian pakan
        </button>
        <button type="button" className={styles.secondaryButton} onClick={() => { setTab("purchase"); setShown(8); onEntry("feed.purchase"); }} disabled={!state.feeds.length}>
          <ShoppingBag size={20} /> Catat pembelian pakan
        </button>
      </div>
      {!state.feeds.length && <p className={styles.warning}>Minta atasan menambahkan jenis pakan agar kamu bisa mulai mencatat.</p>}
      {state.feeds.length > 0 && state.barns.length === 0 && <p className={styles.warning}>Minta atasan menambahkan kandang untuk mencatat pemberian pakan.</p>}

      {state.feeds.length > 0 && <section className={styles.section}>
        <div className={styles.sectionHeading}><h2>Stok pakan</h2></div>
        <ul className={`list-group ${styles.feedList}`}>
          {state.feeds.map(feed => <li key={feed.id} className="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span className="d-inline-flex align-items-center gap-2"><Wheat size={18} /> {feed.name}</span>
            <strong>{number(feedStock(state, feed.id), 3)} kg</strong>
          </li>)}
        </ul>
      </section>}

      <section className={styles.section}>
        <div className={styles.sectionHeading}><h2>Riwayat pakan saya</h2></div>
        <div className="d-flex flex-wrap gap-2 mb-3" aria-label="Jenis riwayat pakan">
          <button type="button" className={`btn ${tab === "use" ? "btn-primary" : "btn-outline-primary"}`} aria-pressed={tab === "use"} onClick={() => { setTab("use"); setShown(8); }}>Pemberian pakan</button>
          <button type="button" className={`btn ${tab === "purchase" ? "btn-primary" : "btn-outline-primary"}`} aria-pressed={tab === "purchase"} onClick={() => { setTab("purchase"); setShown(8); }}>Pembelian</button>
        </div>
        {history.length ? <ul className={`list-group ${styles.feedList}`}>
          {history.slice(0, shown).map(row => <li key={row.id} className="list-group-item">
            <div className="d-flex flex-wrap justify-content-between gap-2">
              <strong>{row.label}</strong><small>{dateLabel(row.date)}</small>
            </div>
            <div>{row.detail}</div>
            {row.notes && <small className="text-break">{row.notes}</small>}
          </li>)}
        </ul> : <p className={styles.empty}>{tab === "use" ? "Belum ada catatan pemberian pakan." : "Belum ada catatan pembelian pakan."}</p>}
        {history.length > shown && <button type="button" className={`${styles.secondaryButton} mt-3`} onClick={() => setShown(shown + 8)}>Lihat catatan lainnya</button>}
      </section>
    </section>
  );
}
