"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { BellRing, BellOff, RefreshCw } from "lucide-react";
import { useFarm } from "@/lib/store";
import { AUTH_SESSION_KEY, parseSession } from "@/lib/auth-session";
import { LAYER_KEY } from "@/lib/back-stack";
import { nativePlatform } from "@/lib/native-push";
import { applicationServerKey, currentPushSubscription, PUSH_OWNER_KEY, pushOptOutKey, withBrowserPushLock, type PushConfig } from "@/lib/push-client";
import { NativeNotificationPanel, useNativePanel } from "./NativeNotifications";
import styles from "./PushNotifications.module.css";

type Task = "inspect" | "enable" | "disable" | "test";
type Panel = {
  supported: boolean; needsInstall: boolean; enabled: boolean; active: boolean; invite: boolean;
  busy: boolean; failed: boolean; permission: NotificationPermission; message: string;
  run(task: Task): void; dismiss(): void;
};
const WebPanel = createContext<Panel | null>(null);

export function WebPushProvider({ children }: { children: ReactNode }) {
  const { user, mode } = useFarm();
  const native = useNativePanel();
  if (!user || mode !== "live" || native) return children;
  return <WebSession key={user.id} userId={user.id}>{children}</WebSession>;
}

function WebSession({ userId, children }: { userId: string; children: ReactNode }) {
  const { pushRequest } = useFarm();
  const [supported, setSupported] = useState(false);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [optedOut, setOptedOut] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const epoch = useRef(0);
  const config = useRef<PushConfig | null>(null);
  const running = useRef(false);
  const laterKey = "ternaku.push.later.v1." + userId;

  const run = useCallback(async (task: Task) => {
    if (running.current || nativePlatform()) return;
    const version = epoch.current;
    const current = () => version === epoch.current && parseSession(localStorage.getItem(AUTH_SESSION_KEY))?.userId === userId;
    const guard = () => { if (!current()) throw new Error("Akun di perangkat ini sudah berubah."); };
    running.current = true;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      guard();
      // Permission is requested synchronously from the explicit button gesture, including on iOS.
      const allowed = task === "enable" && Notification.permission === "default"
        ? await Notification.requestPermission() : Notification.permission;
      guard();
      setPermission(allowed);
      if (task === "enable" && allowed !== "granted") {
        if (allowed === "default") {
          sessionStorage.setItem(laterKey, "1");
          setDismissed(true);
        }
        return;
      }
      await withBrowserPushLock(async () => {
        guard();
        const preferenceKey = pushOptOutKey(userId);
        let off = localStorage.getItem(preferenceKey) === "1";
        if (task === "enable" || task === "disable") {
          off = task === "disable";
          if (off) localStorage.setItem(preferenceKey, "1");
          else localStorage.removeItem(preferenceKey);
        }
        setOptedOut(off);
        let subscription = await currentPushSubscription();
        guard();
        if (subscription && localStorage.getItem(PUSH_OWNER_KEY) !== userId) {
          // An endpoint may have messages queued for the previous person using this browser.
          if (!await subscription.unsubscribe()) throw new Error("Langganan lama masih aktif. Silakan coba lagi.");
          guard();
          localStorage.removeItem(PUSH_OWNER_KEY);
          subscription = null;
        }
        if (off || allowed === "denied") {
          setActive(false);
          if (subscription) {
            const endpoint = subscription.endpoint;
            await subscription.unsubscribe();
            guard();
            localStorage.removeItem(PUSH_OWNER_KEY);
            await pushRequest("unsubscribe", { endpoint }, userId);
            guard();
          }
          if (task === "disable") setMessage("Notifikasi di perangkat ini dimatikan.");
        }
        if (task === "test") {
          if (off || !subscription || allowed !== "granted") throw new Error("Aktifkan notifikasi terlebih dahulu.");
          await pushRequest("test", { endpoint: subscription.endpoint }, userId);
          guard();
          setMessage("Notifikasi percobaan sudah masuk antrean. Periksa notifikasi di perangkat ini.");
          return;
        }
        if (task === "inspect" || !config.current) config.current = await pushRequest<PushConfig>("status", undefined, userId);
        guard();
        const status = config.current;
        setEnabled(Boolean(status?.enabled && status.public_key));
        if (off || allowed !== "granted" || !status?.enabled || !status.public_key) {
          setActive(false);
          return;
        }
        if (!subscription) {
          await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
          guard();
          let timeout: number | undefined;
          const registration = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error("Notifikasi belum siap. Coba lagi.")), 15000); }),
          ]).finally(() => clearTimeout(timeout));
          guard();
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(status.public_key) });
          guard();
        }
        localStorage.setItem(PUSH_OWNER_KEY, userId);
        await pushRequest("subscribe", subscription.toJSON(), userId);
        guard();
        setActive(true);
      });
    } catch (cause) {
      if (version === epoch.current) {
        setFailed(true);
        setMessage(cause instanceof Error ? cause.message : "Notifikasi belum tersambung. Silakan coba lagi.");
      }
    } finally {
      if (version === epoch.current) { running.current = false; setBusy(false); }
    }
  }, [userId, pushRequest, laterKey]);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const capable = window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    setNeedsInstall(Boolean(ios && !standalone)); setSupported(capable);
    if (!capable || (ios && !standalone) || nativePlatform()) return;
    setDismissed(sessionStorage.getItem(laterKey) === "1");
    running.current = false;
    const inspect = () => { if (!document.hidden) void run("inspect"); };
    const onStorage = (event: StorageEvent) => { if (event.key === pushOptOutKey(userId)) inspect(); };
    inspect();
    window.addEventListener("online", inspect);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", inspect);
    return () => {
      epoch.current++;
      window.removeEventListener("online", inspect);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", inspect);
    };
  }, [userId, run, laterKey]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    function openFromPush(event: MessageEvent) {
      if (event.source !== navigator.serviceWorker.controller || event.data?.type !== "ternaku:open-from-push") return;
      const target = event.data.url;
      if (!["/#prices", "/#sales", "/#employee-sales"].includes(target)) return;
      // Focusing the current form preserves a sale or harvest being entered.
      if (window.history.state?.[LAYER_KEY] || document.querySelector('[role="dialog"], dialog[open], form :focus')) return;
      window.location.hash = target.slice(1);
    }
    navigator.serviceWorker.addEventListener("message", openFromPush);
    return () => navigator.serviceWorker.removeEventListener("message", openFromPush);
  }, []);

  const invite = supported && !needsInstall && enabled && permission === "default" && !optedOut && !dismissed;
  function dismiss() { sessionStorage.setItem(laterKey, "1"); setDismissed(true); }
  return <WebPanel.Provider value={{ supported, needsInstall, enabled, active, invite, busy, failed, permission, message, run, dismiss }}>
    {children}
  </WebPanel.Provider>;
}

export function WebPushInvitation() {
  const panel = useContext(WebPanel);
  if (!panel?.invite) return null;
  return <section className={styles.panel} aria-label="Aktifkan pengingat TernaKu">
    <div className={styles.heading}><BellRing size={20} /><strong>Ingin diingatkan setiap pagi?</strong></div>
    <p>Aktifkan notifikasi, lalu pilih Izinkan saat browser meminta izin. Pengingat juga bisa masuk saat TernaKu ditutup.</p>
    <div className={styles.buttons}>
      <button type="button" className="btn btn-primary" disabled={panel.busy} onClick={() => panel.run("enable")}>Aktifkan notifikasi</button>
      <button type="button" className="btn btn-light" disabled={panel.busy} onClick={panel.dismiss}>Nanti saja</button>
    </div>
  </section>;
}

export default function PushNotifications() {
  const native = useNativePanel();
  const panel = useContext(WebPanel);
  const { mode } = useFarm();
  if (native) return <NativeNotificationPanel panel={native} />;
  if (panel?.invite) return null;
  return <section className={styles.panel} aria-label="Notifikasi perangkat">
    <div className={styles.heading}>
      <BellRing size={22} /><strong>Notifikasi perangkat</strong>
      <span>{panel?.active ? "Aktif" : "Belum aktif"}</span>
    </div>
    {mode === "demo" ? <small>Masuk dengan akun Anda di situs TernaKu untuk mengaktifkan notifikasi.</small>
      : panel?.needsInstall ? <p>Di iPhone, buka TernaKu di Safari, ketuk Bagikan, lalu Tambah ke Layar Utama. Buka dari ikon TernaKu untuk mengaktifkan notifikasi. Fitur ini tersedia mulai iOS 16.4.</p>
      : !panel?.supported ? <small>Perangkat ini memerlukan browser yang mendukung notifikasi web.</small>
      : <>
        <p>Terima pengingat harian, pengumuman, dan kabar dari peternakan di perangkat ini.</p>
        {panel.permission === "denied" && <small>Izinkan notifikasi TernaKu melalui pengaturan situs di browser atau pengaturan notifikasi HP.</small>}
        {!panel.enabled && !panel.busy && !panel.failed && <small>Layanan notifikasi belum siap. Silakan periksa lagi.</small>}
        <div className={styles.buttons}>
          {panel.active ? <>
            <button type="button" className="btn btn-light" disabled={panel.busy} onClick={() => panel.run("test")}>Coba notifikasi</button>
            <button type="button" className="btn btn-light" disabled={panel.busy} onClick={() => panel.run("disable")}><BellOff size={17} />Matikan</button>
          </> : panel.permission !== "denied" && <button type="button" className="btn btn-primary" disabled={panel.busy || !panel.enabled} onClick={() => panel.run("enable")}>Aktifkan notifikasi</button>}
          {(panel.failed || !panel.enabled || panel.permission === "denied") && <button type="button" className="btn btn-light" disabled={panel.busy} onClick={() => panel.run("inspect")}><RefreshCw size={16} />Periksa lagi</button>}
        </div>
        {panel.message && <p className={styles.message} role="status">{panel.message}</p>}
      </>}
  </section>;
}
