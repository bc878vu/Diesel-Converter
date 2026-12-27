// Diesel Converter — Web Push sender (v65)
// Trigger: Supabase Database Webhook on INSERT into public.diesel_records
//   -> POST this function with { record: {...new row...} }
// v68 Boss order: har user ko notification jaye, saver ko bhi.
// Dead/invalid subscriptions (400/404/410) delete ho jati hain.
//
// Deploy (Boss / admin, bewx project):
//   1. SQL: diesel-records/push_subscriptions.sql SQL Editor mein chalayein
//   2. Edge Function secrets set karein (Dashboard -> Edge Functions -> Secrets):
//        VAPID_PUBLIC_KEY   = config.js wali public key
//        VAPID_PRIVATE_KEY  = private key (kabhi repo/client mein nahi)
//        VAPID_SUBJECT      = mailto:a.m.a63425@gmail.com
//      (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY Supabase khud deta hai)
//   3. Function deploy: Dashboard -> Edge Functions -> Deploy new function
//      naam "send-push", ye code paste karein. "Verify JWT" OFF rakhein
//      (webhook baghair user token ke aata hai) ya webhook header mein
//      service-role Authorization bhejein.
//   4. Database -> Webhooks -> Create: table diesel_records, event INSERT,
//      type Supabase Edge Function -> send-push.
// Test: naya record save karein (doosre phone/browser par notifications On ho).

import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") || "mailto:a.m.a63425@gmail.com";

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

async function rest(path: string, init: RequestInit = {}) {
  return fetch(`${SUPABASE_URL}/rest/v1${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
}

Deno.serve(async (req) => {
  try {
    const payload = await req.json().catch(() => ({}));
    const r = payload.record || payload.new || payload;
    if (!r || !r.id) return Response.json({ ok: false, error: "no record" }, { status: 400 });

    const qty = r.diesel_litres > 0 ? `${r.diesel_litres} L`
      : r.diesel_kg > 0 ? `${r.diesel_kg} KG` : "";
    const who = r.receiver_name || r.saved_by_name || "";
    const body = [r.vehicle_number || "Record", qty,
      r.company_name && r.company_name !== r.vehicle_number ? r.company_name : "",
      who ? "Receiver: " + who : ""].filter(Boolean).join(" • ");
    const message = JSON.stringify({
      title: "🔔 Naya Diesel Record",
      body,
      url: "./?page=history",
      tag: "diesel-record",
    });

    const res = await rest("/push_subscriptions?select=endpoint,p256dh,auth,user_email,user_id");
    if (!res.ok) return Response.json({ ok: false, error: "subs fetch " + res.status }, { status: 500 });
    const subs = await res.json();

    let sent = 0, removed = 0;
    for (const s of subs) {
      // v68: saver samait HAR subscriber ko bhejein (Boss order)
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          message,
        );
        sent++;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        const invalid = /invalid|ENOTFOUND|getaddrinfo/i.test(String(e));
        if (status === 400 || status === 404 || status === 410 || invalid) {
          await rest(`/push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`,
            { method: "DELETE" });
          removed++;
        }
      }
    }
    return Response.json({ ok: true, sent, removed, total: subs.length });
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 500 });
  }
});
