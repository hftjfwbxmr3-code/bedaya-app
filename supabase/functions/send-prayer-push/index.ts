// Supabase Edge Function: send-prayer-push
// Deploy via Supabase CLI: supabase functions deploy send-prayer-push
// Required Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_SERVICE_ROLE_KEY
import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const fixAngle = (a: number) => a - 360 * Math.floor(a / 360);
const fixHour = (h: number) => h - 24 * Math.floor(h / 24);

function getEgyptTz(d: Date): number {
  const y = d.getUTCFullYear();
  const aprEnd = new Date(Date.UTC(y, 3, 30));
  const dstStart = new Date(Date.UTC(y, 3, 30 - ((aprEnd.getUTCDay() + 2) % 7), 0, 0, 0));
  const octEnd = new Date(Date.UTC(y, 9, 31));
  const dstEnd = new Date(Date.UTC(y, 9, 31 - ((octEnd.getUTCDay() + 3) % 7), 23, 59, 59));
  return d >= dstStart && d <= dstEnd ? 3 : 2;
}

function computeTimesMins(nowUtc: Date, lat: number, lng: number, isEgypt: boolean, offsets: Record<string, number>) {
  const tz = isEgypt ? getEgyptTz(nowUtc) : 2;
  const local = new Date(nowUtc.getTime() + tz * 3600000);
  let y = local.getUTCFullYear();
  let m = local.getUTCMonth() + 1;
  const day = local.getUTCDate();
  if (m <= 2) { y -= 1; m += 12; }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  const jd = Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5 - lng / (15 * 24);

  const sun = (j: number) => {
    const d = j - 2451545.0;
    const g = fixAngle(357.529 + 0.98560028 * d);
    const q = fixAngle(280.459 + 0.98564736 * d);
    const l = fixAngle(q + 1.915 * Math.sin(g * D2R) + 0.020 * Math.sin(2 * g * D2R));
    const e = 23.439 - 0.00000036 * d;
    const ra = Math.atan2(Math.cos(e * D2R) * Math.sin(l * D2R), Math.cos(l * D2R)) * R2D / 15;
    const decl = Math.asin(Math.sin(e * D2R) * Math.sin(l * D2R)) * R2D;
    return { decl, eqTime: q / 15 - fixHour(ra) };
  };

  const angleTime = (j: number, ang: number, morning: boolean) => {
    const { decl, eqTime } = sun(j);
    const noon = fixHour(12 - eqTime);
    const num = -Math.sin(ang * D2R) - Math.sin(decl * D2R) * Math.sin(lat * D2R);
    const den = Math.cos(decl * D2R) * Math.cos(lat * D2R);
    const t = (Math.acos(Math.max(-1, Math.min(1, num / den))) * R2D) / 15;
    return noon + (morning ? -t : t);
  };

  const asr = (j: number) => {
    const { decl, eqTime } = sun(j);
    const noon = fixHour(12 - eqTime);
    const alt = Math.atan(1 / (1 + Math.tan(Math.abs(lat - decl) * D2R))) * R2D;
    const num = Math.sin(alt * D2R) - Math.sin(decl * D2R) * Math.sin(lat * D2R);
    const den = Math.cos(decl * D2R) * Math.cos(lat * D2R);
    return noon + (Math.acos(Math.max(-1, Math.min(1, num / den))) * R2D) / 15;
  };

  const shift = tz - lng / 15;
  const { eqTime } = sun(jd + 0.5);
  const toM = (h: number) => Math.round(fixHour(h) * 60);
  const nowMins = local.getUTCHours() * 60 + local.getUTCMinutes();
  const dateKey = `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

  return {
    dateKey,
    nowMins,
    times: [
      { id: "fajr", name: "الفجر", mins: toM(angleTime(jd + 5 / 24, 19.5, true) + shift) + Number(offsets.fajr || 0) },
      { id: "dhuhr", name: "الظهر", mins: toM(fixHour(12 - eqTime) + shift) + Number(offsets.dhuhr || 0) },
      { id: "asr", name: "العصر", mins: toM(asr(jd + 14 / 24) + shift) + Number(offsets.asr || 0) },
      { id: "maghrib", name: "المغرب", mins: toM(angleTime(jd + 17 / 24, 0.833, false) + shift) + Number(offsets.maghrib || 0) },
      { id: "isha", name: "العشاء", mins: toM(angleTime(jd + 18 / 24, 17.5, false) + shift) + Number(offsets.isha || 0) },
    ],
  };
}

serve(async () => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY")!;
  const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY")!;
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@bedaya.app";

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  const supabase = createClient(supabaseUrl, serviceKey);
  const { data: subs } = await supabase.from("bedaya_push_subscriptions").select("*").eq("enabled", true);

  const nowUtc = new Date();
  let sent = 0;

  for (const sub of subs || []) {
    const calc = computeTimesMins(nowUtc, sub.lat, sub.lng, sub.is_egypt, sub.prayer_offsets || {});
    const exact = calc.times.find((t) => calc.nowMins >= t.mins && calc.nowMins <= t.mins + 1);
    if (!exact) continue;

    const alertKey = `${calc.dateKey}_${exact.id}`;
    if (sub.last_notified_key === alertKey) continue;

    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({
          title: `🕌 حان الآن موعد صلاة ${exact.name}`,
          body: "حيّ على الصلاة — افتح تطبيق بداية لتسجيل صلاتك",
          url: "./",
        })
      );
      await supabase.from("bedaya_push_subscriptions").update({ last_notified_key: alertKey }).eq("endpoint", sub.endpoint);
      sent++;
    } catch (err: unknown) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await supabase.from("bedaya_push_subscriptions").delete().eq("endpoint", sub.endpoint);
      }
    }
  }

  return new Response(JSON.stringify({ ok: true, sent }), { headers: { "Content-Type": "application/json" } });
});
