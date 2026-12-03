"use client";

import { useRef, useState } from "react";
import { ArrowDownToLine, Info } from "lucide-react";
import { useFarm } from "@/lib/store";
import { saleSourceLabel } from "@/lib/sale-availability";
import {
  dateLabel,
  businessDate,
  isFreeSaleItem,
  money,
  number as formatNumber,
  pickupBalance,
  replaceBusinessDate,
  today,
} from "@/lib/domain";
import PasswordInput from "./PasswordInput";
import { validateNewPassword } from "@/lib/account-policy";
import { printReceipt } from "@/lib/export";
import { warehouseEggLabel } from "@/lib/egg-types";
import ImagePreview from "./ImagePreview";
import PhotoUpload from "./PhotoUpload";
import { normalizeUsername } from "@/lib/usernames";
import UsernameInput, { optionalUsernameHint, usernameHint } from "./UsernameInput";
import { InvoiceDialog, InvoiceHistory } from "./InvoiceLedger";
import type { CommandPayload, Pickup, Production, Sale, StockMovement, User } from "@/lib/types";
import { EditedBadge, isRecordEditLocked, RecordEditHistory } from "./RecordEdits";
import {
  dataFrom,
  Dialog,
  errorMessage,
  Field,
  LoadingButton,
  methodLabel,
  Pill,
} from "./ModuleUI";

const number = (value: number) => formatNumber(value, 3);

export type SelectedRecord =
  | { entity: "production"; record: Production }
  | { entity: "pickup"; record: Pickup }
  | { entity: "sale"; record: Sale }
  | { entity: "stock_movement"; record: StockMovement };
function Cancel({
  onClose,
  disabled = false,
}: {
  onClose: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="btn btn-light"
      onClick={onClose}
      disabled={disabled}
    >
      Batal
    </button>
  );
}
export function CorrectionDialog({
  selected,
  onClose,
}: {
  selected: SelectedRecord;
  onClose: () => void;
}) {
  const { command, user, state } = useFarm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requestInstead, setRequestInstead] = useState(false);
  const { entity, record } = selected;
  const [saleItems, setSaleItems] = useState(() =>
    entity === "sale"
      ? (record as Sale).items.map((item) => ({
          ...item,
          eggs: item.eggs_estimated ? "" : String(item.eggs),
          kg: String(item.kg),
          trays: String(item.trays),
        }))
      : [],
  );
  const revisedTotal = saleItems.reduce(
    (sum, item) => sum + Math.round(Number(item.kg) * item.unit_price),
    0,
  );
  const belowPaid = entity === "sale" && revisedTotal < (record as Sale).paid;
  const updateItem = (
    id: string,
    key: "eggs" | "kg" | "trays",
    value: string,
  ) =>
    setSaleItems((items) =>
      items.map((item) => (item.id === id ? { ...item, [key]: value } : item)),
    );
  const direct = user?.role === "admin" ||
    (record.user_id === user?.id && !requestInstead && !isRecordEditLocked(entity, record));
  const canCancelProduction = entity === "production" && user?.role === "admin";
  const movement = entity === "stock_movement" ? record : null;
  const physical = movement?.kind === "reconcile" && (!movement.method || movement.method === "count") ? movement.physical : null;
  const subtract = movement?.kind === "reconcile" && movement.method === "subtract";
  const quantities = entity === "production" || entity === "pickup" ? record :
    movement && movement.kind !== "production" ? physical ?? movement : null;
  const showTrays = movement?.kind !== "reconcile" || movement.expected?.trays != null;
  const mustHaveEggs = !canCancelProduction && (!movement || movement.kind === "return");
  const originalDate = businessDate(record.date);
  const entityName = entity === "production" ? "panen" : entity === "sale" ? "penjualan" : entity === "pickup" ? "pengambilan" : "catatan gudang";
  return (
    <Dialog
      title={direct ? `Edit ${entityName}` : `Ajukan perbaikan ${entityName}`}
      subtitle="Setiap perubahan disimpan dalam jejak aktivitas."
      onClose={() => {
        if (busy) return false;
        onClose();
      }}
      wide={entity === "sale"}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const data = dataFrom(e.currentTarget);
          const changes: CommandPayload = {};
          if (typeof data.date === "string" && data.date !== originalDate)
            changes.date = replaceBusinessDate(record.date, data.date);
          if (data.notes !== (record.notes ?? "")) changes.notes = data.notes;
          if (quantities) {
            for (const field of ["eggs", "kg", "trays"] as const) {
              if (field === "trays" && !showTrays) continue;
              const value = Number(data[field]) * (subtract ? -1 : 1);
              if (value === quantities[field]) continue;
              changes[field] = physical && movement?.expected
                ? Math.round((value - (movement.expected[field] ?? 0)) * 1000) / 1000
                : value;
            }
          }
          if (entity === "production" && data.barn_id !== record.barn_id && data.barn_id)
            changes.barn_id = data.barn_id;
          if (entity === "sale") {
            if (data.customer !== (record.customer ?? "")) changes.customer = data.customer;
            if (data.phone !== (record.phone ?? "")) changes.phone = data.phone;
            if (saleItems.some((item, i) => Number(item.kg) !== record.items[i].kg ||
              Number(item.trays) !== record.items[i].trays ||
              (item.eggs === "" ? !record.items[i].eggs_estimated : Number(item.eggs) !== record.items[i].eggs))) {
              changes.items = saleItems.map(item => ({
                id: item.id,
                eggs: item.eggs === "" ? null : Number(item.eggs),
                kg: Number(item.kg),
                trays: Number(item.trays),
              }));
            }
          }
          if (entity === "pickup" && data.area !== (record.area ?? "")) changes.area = data.area;
          if (!Object.keys(changes).length) {
            setError("Belum ada data yang diubah.");
            return;
          }
          setBusy(true);
          setError("");
          try {
            await command(direct ? "record.edit" : "correction.request", {
              entity,
              id: record.id,
              reason: data.reason,
              changes,
              ...(direct && { expected_edited_at: record.edited_at ?? null }),
            });
            onClose();
          } catch (error) {
            const message = errorMessage(error);
            if (entity !== "stock_movement" && user?.role === "employee" && direct && /dikunci|diajukan/i.test(message)) {
              setRequestInstead(true);
            }
            setError(message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="modal-body-custom">
          {error && (
            <div className="alert alert-danger" role="alert">
              {error}
            </div>
          )}
          <EditableRecordStatus record={record} />
          <div className="info-note mb-3">
            <Info size={17} />
            <span>
              {direct
                ? "Perubahan diterapkan setelah validasi stok."
                : "Perubahan akan diperiksa dan disetujui atasan terlebih dahulu."}
              {entity === "sale" &&
                " Harga transaksi tetap memakai harga yang tersimpan pada nota awal."}
              {entity === "pickup" &&
                " Jumlah yang diperbarui harus tetap mencakup telur yang sudah terjual dan dikembalikan."}
            </span>
          </div>
          <Field className="d-block mb-3" label="Tanggal (WIB)">
            <input type="date" className="form-control" name="date" defaultValue={originalDate} max={today()} required />
          </Field>
          {entity === "production" && record.harvest_id && (
            <p className="small text-muted">Tanggal dan kandang berlaku untuk semua jenis telur dalam satu catatan panen ini.</p>
          )}
          {entity === "production" && (
            <Field className="d-block mb-3" label="Kandang">
              <select name="barn_id" className="form-select" defaultValue={record.barn_id ?? ""}>
                {!state.barns.some(barn => barn.id === record.barn_id) && <option value={record.barn_id ?? ""}>Kandang belum tercatat</option>}
                {state.barns.map(barn => <option key={barn.id} value={barn.id}>{barn.name}</option>)}
              </select>
            </Field>
          )}
          {quantities && (
            <>
            {physical && <p className="small text-muted">Masukkan jumlah hasil hitung fisik.</p>}
            <div className="row g-3">
              <Field className="col-4" label="Butir">
                <input
                  name="eggs"
                  className="form-control"
                  type="number"
                  min={mustHaveEggs ? "1" : "0"}
                  step="1"
                  defaultValue={Math.abs(quantities.eggs)}
                  required
                />
              </Field>
              <Field className="col-4" label="Berat (kg)">
                <input
                  name="kg"
                  className="form-control"
                  type="number"
                  min={mustHaveEggs ? "0.001" : "0"}
                  step="0.001"
                  defaultValue={Math.abs(quantities.kg)}
                  required
                />
              </Field>
              {showTrays && <Field className="col-4" label="Krat">
                <input
                  name="trays"
                  className="form-control"
                  type="number"
                  min="0"
                  step="1"
                  defaultValue={Math.abs(quantities.trays ?? 0)}
                  required
                />
              </Field>}
            </div>
            </>
          )}
          {canCancelProduction && <p className="small text-muted mt-2">Untuk membatalkan catatan panen yang keliru, isi butir, berat, dan krat dengan 0. Catatan dan alasan perubahan tetap disimpan.</p>}
          {entity === "sale" && (
            <>
              <Field className="d-block mb-3" label="Nama pelanggan">
                <input
                  name="customer"
                  className="form-control"
                  defaultValue={record.customer}
                  maxLength={190}
                  required={Boolean(record.customer)}
                />
              </Field>
              <Field className="d-block mb-3" label="Nomor HP pelanggan (opsional)">
                <input type="tel" name="phone" className="form-control" defaultValue={record.phone} maxLength={40} />
              </Field>
              <div className="form-section">
                <h3>Rincian penjualan yang dikoreksi</h3>
                {saleItems.map((item, index) => (
                  <div className="sale-line" key={item.id}>
                    <div className="d-flex justify-content-between gap-2 mb-3">
                      <strong>
                        {index + 1}. {warehouseEggLabel(item.category)}
                      </strong>
                      <small>
                        {isFreeSaleItem(item)
                          ? "Gratis (tetap)"
                          : `Harga tetap ${money(item.unit_price)}/kg`}
                      </small>
                    </div>
                    <div className="row g-3">
                      <Field className="col-4" label="Butir (opsional)">
                        <input
                          className="form-control"
                          type="number"
                          min="1"
                          step="1"
                          placeholder="Otomatis"
                          value={item.eggs}
                          onChange={(e) =>
                            updateItem(item.id, "eggs", e.target.value)
                          }
                        />
                      </Field>
                      <Field className="col-4" label="Berat (kg)">
                        <input
                          className="form-control"
                          type="number"
                          min="0.001"
                          step="0.001"
                          required
                          value={item.kg}
                          onChange={(e) =>
                            updateItem(item.id, "kg", e.target.value)
                          }
                        />
                      </Field>
                      <Field className="col-4" label="Krat">
                        <input
                          className="form-control"
                          type="number"
                          min="0"
                          step="1"
                          required
                          value={item.trays}
                          onChange={(e) =>
                            updateItem(item.id, "trays", e.target.value)
                          }
                        />
                      </Field>
                    </div>
                    <div className="text-end fw-semibold mt-2">
                      {isFreeSaleItem(item)
                        ? "Gratis"
                        : money(Math.round(Number(item.kg) * item.unit_price))}
                    </div>
                  </div>
                ))}
                <div className="invoice-summary">
                  <div>
                    <span>Total setelah koreksi</span>
                    <strong>{money(revisedTotal)}</strong>
                  </div>
                  <div>
                    <span>Sudah dibayar</span>
                    <span>{money((record as Sale).paid)}</span>
                  </div>
                  <div>
                    <span>Sisa tagihan setelah koreksi</span>
                    <strong>
                      {money(Math.max(0, revisedTotal - (record as Sale).paid))}
                    </strong>
                  </div>
                </div>
                {belowPaid && (
                  <div className="alert alert-warning mt-3">
                    Total setelah koreksi tidak boleh kurang dari pembayaran
                    yang sudah diterima. Pengembalian uang belum tersedia.
                  </div>
                )}
              </div>
            </>
          )}
          {entity === "pickup" && (
            <Field className="d-block" label="Tujuan penjualan">
              <input
                name="area"
                className="form-control"
                defaultValue={record.area}
                maxLength={150}
              />
            </Field>
          )}
          <Field className="d-block mt-3" label="Catatan">
            <textarea
              name="notes"
              className="form-control"
              rows={2}
              defaultValue={record.notes}
              maxLength={2000}
            />
          </Field>
          <Field className="d-block mt-3" label="Alasan perubahan (wajib)">
            <textarea
              name="reason"
              className="form-control"
              rows={3}
              minLength={5}
              maxLength={2000}
              required
              placeholder="Jelaskan alasan koreksi, minimal 5 karakter."
            />
          </Field>
        </div>
        <div className="modal-footer-custom">
          <Cancel onClose={onClose} disabled={busy} />
          <LoadingButton busy={busy} disabled={belowPaid}>
            {direct ? "Simpan perubahan" : "Kirim pengajuan"}
          </LoadingButton>
        </div>
      </form>
    </Dialog>
  );
}
function EditableRecordStatus({ record }: { record: SelectedRecord["record"] }) {
  return record.edited_at ? <div className="mb-3"><EditedBadge record={record} /><RecordEditHistory record={record} /></div> : null;
}
export function ReturnDialog({
  pickup,
  onClose,
}: {
  pickup: Pickup;
  onClose: () => void;
}) {
  const { state, command } = useFarm();
  const balance = pickupBalance(state, pickup);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog
      title="Kembalikan telur ke gudang"
      subtitle={`${warehouseEggLabel(pickup.category)} · ${pickup.area}`}
      onClose={onClose}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const data = dataFrom(e.currentTarget);
          setBusy(true);
          setError("");
          try {
            await command("pickup.return", {
              id: pickup.id,
              eggs: Number(data.eggs),
              kg: Number(data.kg),
              trays: Number(data.trays),
              notes: data.notes,
            });
            onClose();
          } catch (error) {
            setError(errorMessage(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="modal-body-custom">
          {error && (
            <div className="alert alert-danger" role="alert">
              {error}
            </div>
          )}
          <div className="form-summary mb-3">
            <span>Sisa yang dibawa</span>
            <strong>
              {number(balance.eggs)} butir · {number(balance.kg)} kg
            </strong>
          </div>
          <div className="row g-3">
            <Field className="col-4" label="Butir retur">
              <input
                name="eggs"
                type="number"
                className="form-control"
                min="1"
                step="1"
                max={balance.eggs}
                defaultValue={balance.eggs}
                required
              />
            </Field>
            <Field className="col-4" label="Berat (kg)">
              <input
                name="kg"
                type="number"
                className="form-control"
                min="0.001"
                step="0.001"
                max={balance.kg}
                defaultValue={balance.kg}
                required
              />
            </Field>
            <Field className="col-4" label="Krat">
              <input
                name="trays"
                type="number"
                className="form-control"
                min="0"
                step="1"
                defaultValue={Math.max(0, balance.trays)}
                required
              />
            </Field>
          </div>
          <Field className="d-block mt-3" label="Catatan pengembalian">
            <textarea
              name="notes"
              className="form-control"
              rows={2}
              placeholder="Contoh: sisa penjualan hari ini"
              maxLength={2000}
            />
          </Field>
          <div className="info-note mt-3">
            <Info size={17} />
            <span>
              Telur yang dikembalikan menambah stok gudang. Hanya sisa yang
              belum terjual yang dapat dikembalikan.
            </span>
          </div>
        </div>
        <div className="modal-footer-custom">
          <Cancel onClose={onClose} disabled={busy} />
          <LoadingButton busy={busy}>Simpan pengembalian</LoadingButton>
        </div>
      </form>
    </Dialog>
  );
}
export function PaymentDialog({ sale, onClose }: {sale: Sale; onClose: () => void}) {
  return <InvoiceDialog invoice={sale} onClose={onClose} />;
}
export function EmployeeDialog({ employee, onClose, onSaved, onDeleted }: {
  employee: User; onClose: () => void; onSaved?: (name: string) => void; onDeleted?: (name: string) => void;
}) {
  const { command, state, user } = useFarm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState(employee.photo || "");
  const [photoChanged, setPhotoChanged] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [passwordEdit, setPasswordEdit] = useState(false);
  const [nextRole, setNextRole] = useState(employee.role);
  const [canCheckStock, setCanCheckStock] = useState(Boolean(employee.can_check_stock));
  const [deleting, setDeleting] = useState(false);
  const savingRef = useRef(false);
  const photoBusyRef = useRef(false);
  const protectedAccount = Boolean(employee.is_superadmin);
  const reviewed = !employee.registration_status || employee.registration_status === "approved";
  const carried = state.pickups.filter(p => p.user_id === employee.id).some(p => {
    const remaining = pickupBalance(state,p); return remaining.kg > 0 || remaining.eggs > 0;
  });
  const canDelete = employee.role === "employee" && !protectedAccount && employee.id !== user?.id && !employee.deleted_at;
  const close = () => { if (savingRef.current || photoBusyRef.current) return false; onClose(); };
  return <Dialog title={deleting ? "Hapus akun karyawan?" : "Edit akun"} subtitle={employee.name} onClose={close}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (savingRef.current || photoBusyRef.current) return;
      const data = dataFrom(event.currentTarget);
      savingRef.current = true; setBusy(true); setError("");
      try {
        if (deleting) {
          await command("user.delete", { id: employee.id, reason: data.reason });
          onDeleted?.(employee.name); onClose();
        } else {
          if (passwordEdit) validateNewPassword(data.password,data.password_confirmation);
          const confirmed = await command("user.update", {
            id: employee.id, name: data.name, email: data.email, target: Number(data.target || 0),
            ...(normalizeUsername(String(data.username || "")) !== (employee.username || "") ? { username: normalizeUsername(String(data.username || "")) } : {}),
            ...(photoChanged ? { photo } : {}),
            ...(user?.role === "admin" && (canCheckStock && nextRole === "employee") !== Boolean(employee.can_check_stock)
              ? { can_check_stock: canCheckStock && nextRole === "employee" } : {}),
            ...(!protectedAccount && reviewed && data.role !== employee.role ? { role: data.role } : {}),
            ...(passwordEdit && !protectedAccount ? { password: data.password, password_confirmation: data.password_confirmation } : {}),
          });
          onSaved?.(confirmed.users.find(row => row.id === employee.id)?.name || String(data.name).trim()); onClose();
        }
      } catch (cause) { setError(errorMessage(cause)); }
      finally { savingRef.current = false; setBusy(false); }
    }}>
      <div className="modal-body-custom">
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        {deleting ? <>
          <p>Akun <strong>{employee.name}</strong> tidak akan bisa masuk lagi. Catatan panen, penjualan, dan log aktivitasnya tetap tersimpan.</p>
          <Field className="d-block mt-3" label="Alasan penghapusan">
            <textarea className="form-control" name="reason" rows={3} maxLength={500} required disabled={busy} placeholder="Contoh: sudah tidak bekerja di peternakan" />
          </Field>
        </> : <fieldset disabled={busy || Boolean(employee.deleted_at)}>
          {protectedAccount && <div className="alert alert-info">Superadmin dilindungi. Kata sandi, peran, dan status aktifnya tidak dapat diubah; akun tidak dapat dihapus.</div>}
          {!reviewed && <p className="text-muted">Akun ini belum disetujui. Perbaiki datanya lalu setujui pendaftaran sebelum memberikan akses atau mengubah peran.</p>}
          <Field className="d-block" label="Nama lengkap">
            <input className="form-control" name="name" defaultValue={employee.name} autoComplete="off" minLength={2} maxLength={120} required />
          </Field>
          <Field className="d-block mt-3" label="Alamat email" hint="Bisa digunakan untuk masuk, selain username.">
            <input className="form-control" name="email" type="email" defaultValue={employee.email} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={190} required />
          </Field>
          <Field className="d-block mt-3" label="Username" hint={employee.username ? usernameHint : optionalUsernameHint}>
            <UsernameInput name="username" defaultValue={employee.username || ""} autoComplete="off" required={Boolean(employee.username)} />
          </Field>
          <Field className="d-block mt-3" label="Peran akun" hint={employee.id === user?.id ? "Jika menjadi karyawan, akses pengelolaan Anda akan langsung dibatasi." : "Atasan dapat mengelola harga, laporan, dan akun tim."}>
            <select className="form-select" name="role" value={nextRole} onChange={event => setNextRole(event.target.value as User["role"])} disabled={protectedAccount || !reviewed}>
              <option value="employee">Karyawan</option><option value="admin">{protectedAccount ? "Superadmin" : "Atasan"}</option>
            </select>
          </Field>
          {user?.role === "admin" && <div className="mt-3 border rounded-3 p-3">
            <label className="d-flex align-items-start gap-2 py-2">
              <input className="form-check-input mt-1" type="checkbox" checked={canCheckStock && nextRole === "employee"}
                disabled={nextRole !== "employee" || !reviewed || !employee.active} onChange={event => setCanCheckStock(event.target.checked)} />
              <span>Petugas pemeriksa gudang</span>
            </label>
            <p className="small text-muted mb-0">Petugas mencocokkan hasil panen dan stok gudang setiap hari, lalu melaporkan jika ada selisih. Penugasan tersedia untuk karyawan aktif yang sudah disetujui.</p>
          </div>}
          <div className="mt-3"><PhotoUpload value={photo} photoRef={photoChanged ? undefined : employee.photo_ref}
            onChange={value => { setPhoto(value); setPhotoChanged(true); }}
            onBusyChange={value => { photoBusyRef.current = value; setPhotoBusy(value); }}
            label="Foto profil" purpose="profile" capture="user" disabled={busy} /></div>
          <Field className="d-block mt-3" label="Target omzet bulanan (Rp)" hint="Boleh dikosongkan jika belum ada target.">
            <input className="form-control" name="target" type="number" min="0" step="1" defaultValue={employee.target} />
          </Field>
          {!protectedAccount && <div className="mt-4 pt-3 border-top">
            <label className="d-flex align-items-center gap-2"><input type="checkbox" className="form-check-input m-0" checked={passwordEdit} onChange={event => setPasswordEdit(event.target.checked)} /> Ganti kata sandi</label>
            {passwordEdit && <div className="d-grid gap-3 mt-3">
              <p className="small text-muted mb-0">Isi kata sandi baru minimal 12 karakter. Perangkat lain perlu masuk kembali setelah perubahan disimpan.</p>
              <Field label="Kata sandi baru"><PasswordInput label="Kata sandi baru" name="password" required minLength={12} maxLength={72} /></Field>
              <Field label="Konfirmasi kata sandi baru"><PasswordInput label="Konfirmasi kata sandi baru" name="password_confirmation" required minLength={12} maxLength={72} /></Field>
            </div>}
          </div>}
          {canDelete && <div className="mt-4 pt-3 border-top">
            <button className="btn btn-outline-danger" type="button" disabled={carried || busy || photoBusy} onClick={() => { setError(""); setDeleting(true); }}>Hapus akun karyawan</button>
            <p className="small text-muted mt-2 mb-0">{carried ? "Selesaikan atau kembalikan telur yang masih dibawa sebelum menghapus akun." : "Riwayat transaksi dan log tetap tersimpan setelah akun dihapus."}</p>
          </div>}
        </fieldset>}
      </div>
      <div className="modal-footer-custom">
        {deleting ? <button type="button" className="btn btn-light" disabled={busy} onClick={() => { setDeleting(false); setError(""); }}>Batal</button> : <Cancel onClose={close} disabled={busy || photoBusy} />}
        <LoadingButton busy={busy} disabled={photoBusy}>{deleting ? "Ya, hapus akun" : photoBusy ? "Memproses foto…" : "Simpan perubahan"}</LoadingButton>
      </div>
    </form>
  </Dialog>;
}
export function SaleDetail({
  sale,
  onClose,
  saved = false,
}: {
  sale: Sale;
  onClose: () => void;
  saved?: boolean;
}) {
  const { state } = useFarm();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={sale.number}
      subtitle={`${dateLabel(sale.date, true)} · ${state.users.find((u) => u.id === sale.user_id)?.name || "Karyawan"}`}
      onClose={onClose}
      wide
    >
      <div className="modal-body-custom">
        <EditableRecordStatus record={sale} />
        {saved && (
          <div className="alert alert-success" role="status">
            Penjualan sudah tersimpan. Anda bisa mengunduh nota di bawah.
          </div>
        )}
        {error && (
          <div className="alert alert-danger" role="alert">
            {error}
          </div>
        )}
        <div className="d-flex justify-content-between align-items-start mb-4">
          <div>
            <small className="text-muted">
              {sale.items.some(isFreeSaleItem)
                ? "Pelanggan / penerima"
                : "Pelanggan"}
            </small>
            <h3 className="mt-1">{sale.customer || "Pelanggan umum"}</h3>
            {sale.phone && <small>{sale.phone}</small>}
            <small className="d-block text-muted">Sumber telur: {saleSourceLabel(sale.stock_source)}</small>
          </div>
          <Pill tone={sale.balance === 0 ? "success" : "warning"}>
            {sale.total === 0
              ? "Gratis"
              : sale.balance === 0
                ? "Lunas"
                : sale.paid > 0
                  ? "Sebagian"
                  : "Belum lunas"}
          </Pill>
        </div>
        <ul className="list-unstyled d-sm-none mb-4" aria-label="Telur yang dijual">
          {sale.items.map((item) => (
            <li key={item.id} className="border-bottom py-3">
              <div className="d-flex justify-content-between gap-3">
                <strong>{warehouseEggLabel(item.category)}</strong>
                <strong>{isFreeSaleItem(item) ? "Gratis" : money(item.total)}</strong>
              </div>
              <div>{number(item.kg)} kg × {money(item.unit_price)}/kg</div>
              <small className="text-muted">
                {number(item.eggs)} butir{item.eggs_estimated ? " (estimasi)" : ""}
                {item.trays > 0 && ` · ${number(item.trays)} krat`}
              </small>
            </li>
          ))}
        </ul>
        <div className="table-responsive d-none d-sm-block">
          <table className="table farm-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Butir / krat</th>
                <th>Berat</th>
                <th>Harga / kg</th>
                <th className="text-end">Jumlah</th>
              </tr>
            </thead>
            <tbody>
              {sale.items.map((item, i) => (
                <tr key={item.id || i}>
                  <td>
                    {warehouseEggLabel(item.category)}
                    {isFreeSaleItem(item) && (
                      <small className="cell-sub">Pemberian gratis</small>
                    )}
                  </td>
                  <td>
                    {number(item.eggs)} / {number(item.trays)}
                    {item.eggs_estimated && <small className="cell-sub">Jumlah butir estimasi</small>}
                  </td>
                  <td>{number(item.kg)} kg</td>
                  <td>
                    {isFreeSaleItem(item) ? "Gratis" : money(item.unit_price)}
                  </td>
                  <td className="text-end">{money(item.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="invoice-summary">
          <div>
            <span>Total penjualan</span>
            <strong>{money(sale.total)}</strong>
          </div>
          <div>
            <span>
              {sale.total === 0
                ? "Gratis · tidak ada pembayaran"
                : `Dibayar · ${methodLabel(sale.payment_method)}`}
            </span>
            <span>{money(sale.paid)}</span>
          </div>
          <div>
            <span>Sisa tagihan</span>
            <strong>{money(sale.balance)}</strong>
          </div>
        </div>
        <InvoiceHistory invoice={sale} />
        {sale.notes && <p className="mt-3 mb-0 text-muted">{sale.notes}</p>}
        {(sale.photo || sale.photo_ref) && (
          <ImagePreview
            src={sale.photo}
            photoRef={sale.photo_ref}
            alt="Foto dokumentasi penjualan"
            className="mt-3"
          />
        )}
        <div className="info-note mt-3">
          <Info size={16} />
          <span>
            Harga di nota merupakan salinan harga saat transaksi dibuat.
          </span>
        </div>
      </div>
      <div className="modal-footer-custom">
        <button type="button" className="btn btn-light" onClick={onClose}>
          Tutup
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await printReceipt(sale, state);
            } catch (error) {
              setError(errorMessage(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          <ArrowDownToLine size={16} />
          {busy ? "Menyiapkan…" : "Unduh nota PDF"}
        </button>
      </div>
    </Dialog>
  );
}
