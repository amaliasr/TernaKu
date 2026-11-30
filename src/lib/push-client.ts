export interface PushConfig { enabled: boolean; public_key: string | null }
export const PUSH_OWNER_KEY = "ternaku.push.owner.v1";
export const pushOptOutKey = (userId: string) => "ternaku.push.off.v1." + userId;

let pending: Promise<unknown> = Promise.resolve();
/** Login repair, device opt-out and logout all operate on a single browser endpoint. */
export async function withBrowserPushLock<T>(action: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request("ternaku.web-push", action);
  const operation = pending.then(action, action);
  pending = operation.catch(() => {});
  return operation;
}

export function applicationServerKey(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const decoded = atob((value + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const result = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) result[i] = decoded.charCodeAt(i);
  return result;
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration?.pushManager ? registration.pushManager.getSubscription() : null;
}

/** Revoke this browser's subscription before clearing its signed-in account. */
export async function detachBrowserPush(expectedOwner?: string): Promise<void> {
  await withBrowserPushLock(async () => {
    const owner = localStorage.getItem(PUSH_OWNER_KEY);
    if (owner && owner !== expectedOwner) return;
    const subscription = await currentPushSubscription();
    if (subscription) await subscription.unsubscribe();
    localStorage.removeItem(PUSH_OWNER_KEY);
  }).catch(() => { /* Logout also revokes the session's bindings on the server. */ });
}
