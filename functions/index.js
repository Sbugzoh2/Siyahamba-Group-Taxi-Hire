// Siyahamba card payments with PayFast.
//
// payfastStart:     the app asks for a payment form for a trip (or for the difference on a driver's
//                   higher price). We sign it here, because the PayFast passphrase must stay secret.
// payfastNotify:    PayFast tells us a payment went through (its "ITN"). We check it really came from
//                   PayFast and is for the right amount, then mark the trip paid so drivers see it.
//                   PayFast's fee for the payment is recorded on the trip (drivers' payouts cover it).
// tripCancel:       a passenger cancels a card trip; it's refunded through PayFast automatically.
// tripChoosePrice:  a passenger takes a driver's price (or goes back to the original); any money
//                   over the new price is refunded automatically.
// tripRefundBank:   for instant-EFT payments PayFast refunds to a bank account: the passenger gives it.
// ownerRefund:      an owner refunds part or all of a trip (for example after a problem).
// tripNotify:       rings nearby online drivers' phones about a new paid trip (push notification).
//                   Card trips ring automatically when PayFast confirms the payment.
//
// Settings (see PAYMENTS.md): PAYFAST_MERCHANT_ID, PAYFAST_MERCHANT_KEY, PAYFAST_SANDBOX, APP_URL,
// and the secret PAYFAST_PASSPHRASE.

const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineString, defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();

const REGION = "europe-west1";
const MERCHANT_ID = defineString("PAYFAST_MERCHANT_ID");
const MERCHANT_KEY = defineString("PAYFAST_MERCHANT_KEY");
const SANDBOX = defineString("PAYFAST_SANDBOX", { default: "true" });
const APP_URL = defineString("APP_URL", { default: "https://sbugzoh2.github.io/Siyahamba-Group-Taxi-Hire/" });
// Only for automated tests. Leave empty in real use.
const VALIDATE_URL = defineString("PAYFAST_VALIDATE_URL", { default: "" });
const NOTIFY_URL = defineString("PAYFAST_NOTIFY_URL", { default: "" });
const API_URL = defineString("PAYFAST_API_URL", { default: "" });
const PASSPHRASE = defineSecret("PAYFAST_PASSPHRASE");

const sandbox = () => String(SANDBOX.value()).toLowerCase() !== "false";
const payfastHost = () => (sandbox() ? "https://sandbox.payfast.co.za" : "https://www.payfast.co.za");
const ref = (id) => "TR-" + String(id).replace(/[^a-z0-9]/gi, "").slice(0, 6).toUpperCase();
const rands = (n) => (Math.round(Number(n) * 100) / 100).toFixed(2);

// PayFast signs with PHP's urlencode: spaces as "+", and !'()* encoded too.
function pfEncode(v) {
  return encodeURIComponent(String(v).trim()).replace(/%20/g, "+").replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}
function paramString(pairs) {
  return pairs.filter(([k, v]) => k !== "signature" && v !== undefined && v !== null && String(v) !== "").map(([k, v]) => k + "=" + pfEncode(v)).join("&");
}
function signature(pairs, passphrase) {
  const s = paramString(pairs) + (passphrase ? "&passphrase=" + pfEncode(passphrase) : "");
  return crypto.createHash("md5").update(s).digest("hex");
}

// ---------- Start a payment ----------
exports.payfastStart = onCall({ region: REGION, secrets: [PASSPHRASE] }, async (req) => {
  const auth = req.auth;
  if (!auth || auth.token.firebase.sign_in_provider === "anonymous") throw new HttpsError("unauthenticated", "Sign in to pay.");
  const tripId = String((req.data && req.data.tripId) || "");
  const offerDriver = req.data && req.data.offerDriver ? String(req.data.offerDriver) : "";
  if (!/^[A-Za-z0-9_-]{5,60}$/.test(tripId)) throw new HttpsError("invalid-argument", "Unknown trip.");
  const tripSnap = await db.doc("requests/" + tripId).get();
  if (!tripSnap.exists) throw new HttpsError("not-found", "Unknown trip.");
  const trip = tripSnap.data();
  if (trip.requesterId !== auth.uid) throw new HttpsError("permission-denied", "This isn't your trip.");
  if (trip.payMode !== "card") throw new HttpsError("failed-precondition", "This trip isn't paid by card.");

  let amount, kind, paymentId, itemName;
  if (!offerDriver) {
    if (trip.status !== "unpaid") throw new HttpsError("failed-precondition", "This trip is already paid.");
    amount = Number(trip.fare); kind = "trip"; paymentId = tripId;
    itemName = "Siyahamba trip " + ref(tripId) + ": " + trip.pickup + " to " + trip.dropoff;
  } else {
    if (trip.status !== "open" || trip.payStatus !== "held") throw new HttpsError("failed-precondition", "This trip can't change price now.");
    const off = await db.doc("requests/" + tripId + "/offers/" + offerDriver).get();
    if (!off.exists) throw new HttpsError("not-found", "That offer is no longer there.");
    const offer = Number(off.data().amount), paid = Number(trip.amountPaid || trip.fare) - Number(trip.refunded || 0);
    amount = offer - paid;
    if (!(amount > 0)) throw new HttpsError("failed-precondition", "There's nothing more to pay for this offer.");
    kind = "offer"; paymentId = tripId + "__" + offerDriver + "__" + Math.round(offer);
    itemName = "Siyahamba trip " + ref(tripId) + ": difference for the driver's price";
  }
  if (!(amount >= 5 && amount <= 1000000)) throw new HttpsError("failed-precondition", "That amount can't be paid by card.");

  const profile = (await db.doc("profiles/" + auth.uid).get()).data() || {};
  const [first, ...rest] = String(profile.name || trip.contactName || "").trim().split(/\s+/);
  const app = APP_URL.value();
  const back = (state) => app + (app.includes("?") ? "&" : "?") + "pay=" + state + "&trip=" + encodeURIComponent(tripId) + "#passenger";
  const notify = NOTIFY_URL.value() || "https://" + REGION + "-" + process.env.GCLOUD_PROJECT + ".cloudfunctions.net/payfastNotify";
  const pairs = [
    ["merchant_id", MERCHANT_ID.value()], ["merchant_key", MERCHANT_KEY.value()],
    ["return_url", back("done")], ["cancel_url", back("cancelled")], ["notify_url", notify],
    ["name_first", (first || "").slice(0, 100)], ["name_last", rest.join(" ").slice(0, 100)],
    ["email_address", String(profile.email || auth.token.email || "").slice(0, 100)],
    ["m_payment_id", paymentId], ["amount", rands(amount)], ["item_name", itemName.slice(0, 100)],
    ["custom_str1", auth.uid]
  ].filter(([, v]) => v !== "");
  const sig = signature(pairs, PASSPHRASE.value());
  await db.doc("payments/" + paymentId).set({ tripId, uid: auth.uid, kind, amount: Number(rands(amount)), offerDriver: offerDriver || null,
    status: "started", startedAt: Date.now() }, { merge: true });
  return { url: payfastHost() + "/eng/process", fields: [...pairs, ["signature", sig]] };
});

// ---------- PayFast confirms a payment ----------
// PayFast's ITN signature covers every field it posts, INCLUDING empty ones (unlike the payment form).
function itnParamString(pairs) {
  return pairs.filter(([k]) => k !== "signature").map(([k, v]) => k + "=" + pfEncode(v)).join("&");
}
function itnSignatureOk(pairs, passphrase, given) {
  const base = itnParamString(pairs);
  const withPass = crypto.createHash("md5").update(base + (passphrase ? "&passphrase=" + pfEncode(passphrase) : "")).digest("hex");
  if (withPass === given) return true;
  // Older form of the check (empty fields left out), kept so nothing that used to pass now fails.
  return signature(pairs, passphrase) === given;
}
async function confirmWithPayfast(pairs) {
  const url = VALIDATE_URL.value() || payfastHost() + "/eng/query/validate";
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: itnParamString(pairs) });
  return (await res.text()).trim() === "VALID";
}

exports.payfastNotify = onRequest({ region: REGION, secrets: [PASSPHRASE] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("POST only"); return; }
  // Keep PayFast's field order: the signature depends on it.
  const pairs = [...new URLSearchParams(req.rawBody ? req.rawBody.toString("utf8") : "").entries()];
  const data = Object.fromEntries(pairs);
  // Record the payment first, then answer PayFast: Google may pause work done after the answer.
  // A non-200 answer makes PayFast try again later.
  const reply = (code, text) => { if (!res.headersSent) res.status(code).send(text); };
  try {
    if (data.merchant_id !== MERCHANT_ID.value()) { logger.warn("ITN for another merchant", data.merchant_id); reply(200, "OK"); return; }
    if (!itnSignatureOk(pairs, PASSPHRASE.value(), data.signature)) { logger.warn("ITN with a bad signature", data.m_payment_id, Object.keys(data).join(",")); reply(400, "Bad signature"); return; }
    if (!(await confirmWithPayfast(pairs))) { logger.warn("PayFast did not confirm the ITN", data.m_payment_id); reply(400, "Not confirmed"); return; }
    const payRef = db.doc("payments/" + String(data.m_payment_id || "").replace(/\//g, ""));
    await db.runTransaction(async (tx) => {
      const pay = await tx.get(payRef);
      if (!pay.exists) { logger.warn("ITN for an unknown payment", data.m_payment_id); return; }
      const p = pay.data();
      if (p.status === "complete") return;   // PayFast can send the same ITN twice.
      const paid = Number(data.amount_gross);
      const fee = round2(Math.abs(Number(data.amount_fee) || 0));
      const payEntry = { id: data.pf_payment_id || "", amount: paid, fee, at: Date.now() };
      const feeFields = { pfFee: FieldValue.increment(fee), pfPayments: FieldValue.arrayUnion(payEntry) };
      const record = { pfPaymentId: data.pf_payment_id || "", pfStatus: data.payment_status || "", amountGross: paid, itnAt: Date.now() };
      if (data.payment_status !== "COMPLETE") { tx.set(payRef, { ...record, status: String(data.payment_status || "unknown").toLowerCase() }, { merge: true }); return; }
      if (Math.abs(paid - p.amount) > 0.01) { tx.set(payRef, { ...record, status: "amount_mismatch" }, { merge: true }); logger.error("Paid amount differs", data.m_payment_id, paid, p.amount); return; }
      const tripRef = db.doc("requests/" + p.tripId);
      const ts = await tx.get(tripRef);
      if (!ts.exists) { tx.set(payRef, { ...record, status: "complete_no_trip" }, { merge: true }); return; }
      const t = ts.data(), now = Date.now();
      if (p.kind === "trip") {
        if (t.status === "unpaid") {
          tx.update(tripRef, { status: "open", payStatus: "held", amountPaid: paid, paidAt: now, heldAt: now, pfPaymentId: record.pfPaymentId, ...feeFields, updatedAt: now });
        } else {
          // Paid after the trip was cancelled: refund it.
          tx.update(tripRef, { amountPaid: (Number(t.amountPaid) || 0) + paid, refundDue: (Number(t.refundDue) || 0) + paid, pfPaymentId: record.pfPaymentId, ...feeFields, updatedAt: now,
            ...(t.status === "cancelled" ? { payStatus: "refund_due" } : {}) });
        }
      } else if (p.kind === "offer") {
        const offerAmount = Number(String(data.m_payment_id).split("__")[2]);
        const offRef = db.doc("requests/" + p.tripId + "/offers/" + p.offerDriver);
        const off = await tx.get(offRef);
        const held = Number(t.amountPaid || t.fare) - Number(t.refunded || 0);
        const stillValid = t.status === "open" && t.payStatus === "held" && off.exists && Number(off.data().amount) === offerAmount
          && Math.abs(held + paid - offerAmount) < 0.01;
        if (stillValid) {
          tx.update(tripRef, { fare: offerAmount, offerTo: p.offerDriver, offerAt: now, originalFare: t.originalFare || t.fare,
            amountPaid: Number(t.amountPaid || t.fare) + paid, ...feeFields, updatedAt: now });
        } else {
          tx.update(tripRef, { amountPaid: Number(t.amountPaid || t.fare) + paid, refundDue: (Number(t.refundDue) || 0) + paid, ...feeFields, updatedAt: now });
        }
      }
      tx.set(payRef, { ...record, status: "complete" }, { merge: true });
    });
    logger.info("ITN processed", data.m_payment_id, data.payment_status);
    if (data.payment_status === "COMPLETE") {
      const tid = String(data.m_payment_id || "").split("__")[0];
      if (tid) await Promise.race([notifyDrivers(tid), new Promise((r) => setTimeout(r, 8000))]).catch((e) => logger.error("Ring after payment", e));
    }
    reply(200, "OK");
    // A payment that arrived after the trip was cancelled (or for an offer that's gone) is refunded straight away.
    const tripId = String(data.m_payment_id || "").split("__")[0];
    if (tripId) {
      const after = await db.doc("requests/" + tripId).get();
      if (after.exists && Number(after.data().refundDue) > 0) await refundDue(tripId, "Payment for a trip that was already cancelled or changed").catch((e) => logger.error("Late refund", e));
    }
  } catch (e) {
    logger.error("ITN failed", e);
    reply(500, "Try again");
  }
});

// ---------- Refunds through the PayFast API ----------
const round2 = (n) => Math.round(Number(n) * 100) / 100;
// "2026-12-01T14:05:09+02:00" (South African time, as PayFast expects).
function sastTimestamp() {
  const d = new Date(Date.now() + 2 * 3600e3), z = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + z(d.getUTCMonth() + 1) + "-" + z(d.getUTCDate()) + "T" + z(d.getUTCHours()) + ":" + z(d.getUTCMinutes()) + ":" + z(d.getUTCSeconds()) + "+02:00";
}
// API signature: every header and body value plus the passphrase, sorted by name, url-encoded, MD5.
function apiSignature(values, passphrase) {
  const all = { ...values, passphrase };
  const str = Object.keys(all).filter((k) => all[k] !== undefined && all[k] !== null && String(all[k]) !== "").sort()
    .map((k) => k + "=" + pfEncode(all[k])).join("&");
  return crypto.createHash("md5").update(str).digest("hex");
}
async function payfastApi(method, path, body) {
  const headers = { "merchant-id": MERCHANT_ID.value(), version: "v1", timestamp: sastTimestamp() };
  headers.signature = apiSignature({ ...headers, ...(body || {}) }, PASSPHRASE.value());
  const url = (API_URL.value() || "https://api.payfast.co.za") + path + (sandbox() ? "?testing=true" : "");
  const opts = { method, headers: { ...headers } };
  if (body) { opts.headers["Content-Type"] = "application/x-www-form-urlencoded"; opts.body = Object.entries(body).map(([k, v]) => k + "=" + pfEncode(v)).join("&"); }
  const res = await fetch(url, opts);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch (e) { json = { raw: text.slice(0, 300) }; }
  return { ok: res.ok, status: res.status, json };
}
// The query answer may come on its own or wrapped in { data: { response: … } }.
const unwrap = (j) => (j && j.data && j.data.response && typeof j.data.response === "object" ? j.data.response : j) || {};
const tripPayments = (t) => Array.isArray(t.pfPayments) && t.pfPayments.length ? t.pfPayments
  : t.pfPaymentId && t.pfPaymentId !== "checked by owner" ? [{ id: t.pfPaymentId, amount: Number(t.amountPaid) || Number(t.fare) || 0 }] : [];

// Refunds what the trip has marked as due (refundDue), newest payment first. Safe to call again:
// a short lock stops two refunds running at once, and PayFast's "available for refund" stops over-refunding.
async function refundDue(tripId, reason, bank) {
  const tRef = db.doc("requests/" + tripId);
  const locked = await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef); if (!s.exists) return null;
    const t = s.data();
    if (!(Number(t.refundDue) > 0)) return null;
    if (t.refundBusy && Date.now() - t.refundBusy < 120000) return null;
    tx.update(tRef, { refundBusy: Date.now() });
    return t;
  });
  if (!locked) return { refunded: 0 };
  let left = round2(locked.refundDue), error = null, needBank = null;
  const done = [];
  try {
    const pays = tripPayments(locked).slice().reverse();
    if (!pays.length) error = "There's no PayFast payment on this trip to refund.";
    for (const p of pays) {
      if (left <= 0 || error || needBank) break;
      const q = await payfastApi("GET", "/refunds/query/" + encodeURIComponent(p.id));
      if (!q.ok) { error = "PayFast refund check failed (" + q.status + ")."; logger.error("Refund query failed", tripId, p.id, q.status, q.json); break; }
      const info = unwrap(q.json);
      const avail = round2((Number(info.amount_available_for_refund) || 0) / 100), original = round2((Number(info.amount_original) || 0) / 100);
      if (info.status === "NOT_AVAILABLE") { error = (info.errors || []).join(" ") || "PayFast can't refund this payment automatically."; break; }
      if (info.status !== "REFUNDABLE" || !(avail > 0)) continue;   // already fully refunded
      const part = round2(Math.min(left, avail));
      const whole = part >= avail - 0.005 && avail >= original - 0.005;
      const method = ((whole ? info.refund_full : info.refund_partial) || {}).method || "NOT_AVAILABLE";
      if (method === "NOT_AVAILABLE") { error = (info.errors || []).join(" ") || "PayFast can't refund this payment automatically."; break; }
      if (method === "BANK_PAYOUT" && !bank) { needBank = (info.bank_names || []).filter((b) => b && b.bank_name).map((b) => ({ value: b.bank_name, label: b.label || b.bank_name })); break; }
      const body = { amount: String(Math.round(part * 100)), reason: String(reason || "Siyahamba trip refund").slice(0, 255).padEnd(3, "."), notify_buyer: "1", notify_merchant: "0" };
      if (method === "BANK_PAYOUT") Object.assign(body, { bank_account_holder: bank.holder, bank_name: bank.bankName, bank_branch_code: bank.branch, bank_account_number: bank.account, bank_account_type: bank.type });
      const r = await payfastApi("POST", "/refunds/" + encodeURIComponent(p.id), body);
      const accepted = r.ok && r.json && (r.json.status === "success" || (r.json.data && r.json.data.response === true));
      if (!accepted) { error = (r.json && r.json.data && r.json.data.message) || "PayFast didn't accept the refund (" + r.status + ")."; logger.error("Refund failed", tripId, p.id, r.status, r.json); break; }
      done.push({ pf: p.id, amount: part, method, at: Date.now() });
      left = round2(left - part);
    }
  } catch (e) {
    logger.error("Refund error", tripId, e);
    error = "Couldn't reach PayFast to refund. It will be tried again.";
  }
  const total = round2(done.reduce((t, d) => t + d.amount, 0));
  await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef); const t = s.data();
    const due = Math.max(0, round2((Number(t.refundDue) || 0) - total));
    const patch = { refundBusy: FieldValue.delete(), refundDue: due, updatedAt: Date.now(),
      refundError: due > 0 && error ? error : FieldValue.delete(),
      refundNeedsBank: due > 0 && needBank ? true : FieldValue.delete(),
      refundBankNames: due > 0 && needBank ? needBank : FieldValue.delete() };
    if (total > 0) {
      patch.refunded = round2((Number(t.refunded) || 0) + total);
      patch.refundedAt = Date.now();
      patch.refunds = FieldValue.arrayUnion(...done);
      if (t.status === "cancelled" && due === 0) patch.payStatus = "refunded";
    }
    tx.update(tRef, patch);
  });
  return { refunded: total, needBank: !!needBank, error: total > 0 && !error ? null : error };
}

function signedIn(req) {
  if (!req.auth || req.auth.token.firebase.sign_in_provider === "anonymous") throw new HttpsError("unauthenticated", "Sign in first.");
  return req.auth.uid;
}
function tripIdOf(req) {
  const id = String((req.data && req.data.tripId) || "");
  if (!/^[A-Za-z0-9_-]{5,60}$/.test(id)) throw new HttpsError("invalid-argument", "Unknown trip.");
  return id;
}
const heldOf = (t) => round2((Number(t.amountPaid) || 0) - (Number(t.refunded) || 0));

// ---------- Ring nearby drivers' phones about a new trip ----------
// Each online driver's phone keeps pushTokens/{driverId} up to date: its push token, rough position,
// seats in their vehicle and whether they have a PrDP. Only drivers within 30 km of the pick-up
// (by road, roughly), with a big enough vehicle, are rung. A trip offered to one driver rings only them.
const RING_KM = 30, SEATS = { seven: 6, quantum: 14, sprinter: 22, midibus: 35, coach: 60 };
function kmBetween(a, b) {
  const R = 6371, toR = Math.PI / 180, dLat = (b[0] - a[0]) * toR, dLon = (b[1] - a[1]) * toR;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const pickupOf = (t) => [t.routeFrom, t.addressLL, t.pickupLL].find((x) => Array.isArray(x) && x.length === 2) || null;
function whenLabel(t) {
  if (!t.when || t.when === "now") return "Now";
  const d = new Date(t.when + (/[zZ]|[+-]\d\d:?\d\d$/.test(t.when) ? "" : "+02:00"));
  return isNaN(d) ? "Scheduled" : "Scheduled " + d.toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
// Who should be rung, and how far each is from the pick-up. Kept separate so it can be tested.
function driversToRing(t, tokens, now) {
  const from = pickupOf(t), need = t.vehicles > 1 ? 0 : (SEATS[t.vehicle] || 14);
  return tokens.filter((d) => d.token && d.online && now - (Number(d.updatedAt) || 0) < 12 * 3600e3 && d.id !== t.requesterId)
    .filter((d) => (t.offerTo ? d.id === t.offerTo : true))
    .filter((d) => !(t.type === "long" && !d.pdp) && (Number(d.seats) || 99) >= need)
    .map((d) => ({ ...d, km: from && typeof d.lat === "number" ? Math.round(kmBetween([d.lat, d.lng], from) * 1.25) : null }))
    .filter((d) => t.offerTo || (d.km != null && d.km <= RING_KM));
}
async function notifyDrivers(tripId) {
  const tRef = db.doc("requests/" + tripId);
  const t = await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef); if (!s.exists) return null;
    const d = s.data();
    if (d.status !== "open" || d.payStatus !== "held" || (d.ringAt && (!d.offerTo || d.ringOfferTo === d.offerTo))) return null;
    tx.update(tRef, { ringAt: Date.now(), ringOfferTo: d.offerTo || FieldValue.delete() });
    return d;
  });
  if (!t) return { rung: 0 };
  const now = Date.now();
  const tokens = (await db.collection("pushTokens").where("online", "==", true).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const ring = driversToRing(t, tokens, now);
  if (!ring.length) return { rung: 0 };
  const when = whenLabel(t), fare = "R " + Math.round(Number(t.fare) || 0).toLocaleString("en-ZA");
  const messages = ring.map((d) => ({
    token: d.token,
    data: { kind: "trip", tripId, fare, when, km: d.km == null ? "" : String(d.km), pickup: String(t.pickup || ""), dropoff: String(t.dropoff || ""),
      pax: String(t.pax || ""), tripKm: String(t.km || ""), long: t.type === "long" ? "1" : "", sentAt: String(now) },
    webpush: { headers: { Urgency: "high", TTL: "120" } },
    android: { priority: "high", ttl: 120000 }
  }));
  let sent = 0;
  try {
    const res = await admin.messaging().sendEach(messages);
    sent = res.successCount;
    await Promise.all(res.responses.map((r, i) => {
      const code = r.error && r.error.code;
      return code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token"
        ? db.doc("pushTokens/" + ring[i].id).delete().catch(() => {}) : null;
    }));
  } catch (e) { logger.error("Ringing drivers failed", tripId, e); }
  logger.info("Rang drivers", tripId, sent, "of", ring.length);
  return { rung: sent };
}
// Wallet trips (and trips the owner sends to drivers by hand) become open in the app; the app then asks us to ring.
exports.tripNotify = onCall({ region: REGION }, async (req) => {
  signedIn(req);
  const tripId = tripIdOf(req);
  return notifyDrivers(tripId);
});

// ---------- A passenger cancels a card trip ----------
// Free until the driver says they're on their way: the full amount goes back automatically.
exports.tripCancel = onCall({ region: REGION, secrets: [PASSPHRASE] }, async (req) => {
  const uid = signedIn(req), tripId = tripIdOf(req), tRef = db.doc("requests/" + tripId);
  const outcome = await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef);
    if (!s.exists) throw new HttpsError("not-found", "Unknown trip.");
    const t = s.data();
    if (t.requesterId !== uid) throw new HttpsError("permission-denied", "This isn't your trip.");
    if (t.payMode !== "card") throw new HttpsError("failed-precondition", "This trip isn't paid by card.");
    if (t.status === "cancelled") return "already";
    if (!["unpaid", "open", "accepted"].includes(t.status)) throw new HttpsError("failed-precondition", "Your driver is already on the way, so the trip can't be cancelled here. Use Report a problem on the trip.");
    const now = Date.now(), held = t.status === "unpaid" ? 0 : heldOf(t);
    tx.update(tRef, { status: "cancelled", cancelledAt: now, cancelledBy: "passenger", updatedAt: now,
      ...(held > 0 ? { payStatus: "refund_due", refundDue: held } : {}) });
    return held > 0 ? "refund" : "none";
  });
  if (outcome !== "refund") return { cancelled: true, refunded: 0 };
  const r = await refundDue(tripId, "Trip cancelled before the driver set off");
  return { cancelled: true, ...r };
});

// ---------- A passenger takes a driver's price, or goes back to the original ----------
exports.tripChoosePrice = onCall({ region: REGION, secrets: [PASSPHRASE] }, async (req) => {
  const uid = signedIn(req), tripId = tripIdOf(req), tRef = db.doc("requests/" + tripId);
  const driverId = String((req.data && req.data.driverId) || "");
  const outcome = await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef);
    if (!s.exists) throw new HttpsError("not-found", "Unknown trip.");
    const t = s.data();
    if (t.requesterId !== uid) throw new HttpsError("permission-denied", "This isn't your trip.");
    if (t.payMode !== "card" || t.status !== "open" || t.payStatus !== "held") throw new HttpsError("failed-precondition", "This trip can't change price now.");
    let target;
    if (driverId) {
      const off = await tx.get(db.doc("requests/" + tripId + "/offers/" + driverId));
      if (!off.exists) throw new HttpsError("not-found", "That offer is no longer there.");
      target = round2(off.data().amount);
    } else {
      if (!t.originalFare) return { same: true };
      target = round2(t.originalFare);
    }
    const held = heldOf(t);
    if (target > held + 0.005) return { needPayment: true, amount: round2(target - held) };
    const now = Date.now();
    tx.update(tRef, { fare: target, offerTo: driverId, offerAt: now, originalFare: t.originalFare || t.fare, refundDue: round2(held - target), updatedAt: now });
    return { changed: true, refund: round2(held - target) };
  });
  if (!outcome.changed || !(outcome.refund > 0)) return outcome;
  const r = await refundDue(tripId, "Lower price chosen for the trip");
  return { ...outcome, ...r };
});

// ---------- Instant EFT refunds: the passenger gives a bank account ----------
const ACCOUNT_TYPES = ["current", "savings"];
exports.tripRefundBank = onCall({ region: REGION, secrets: [PASSPHRASE] }, async (req) => {
  const uid = signedIn(req), tripId = tripIdOf(req);
  const t = (await db.doc("requests/" + tripId).get()).data();
  if (!t || t.requesterId !== uid) throw new HttpsError("permission-denied", "This isn't your trip.");
  if (!(Number(t.refundDue) > 0)) return { refunded: 0 };
  const d = req.data || {};
  const bank = { holder: String(d.holder || "").trim().slice(0, 100), bankName: String(d.bankName || "").trim(), branch: String(d.branch || "").replace(/\D/g, ""),
    account: String(d.account || "").replace(/\D/g, ""), type: String(d.type || "").toLowerCase() };
  const names = (t.refundBankNames || []).map((b) => b.value);
  if (bank.holder.length < 2 || !bank.bankName || (names.length && !names.includes(bank.bankName)) || !/^\d{4,6}$/.test(bank.branch) || !/^\d{5,12}$/.test(bank.account) || !ACCOUNT_TYPES.includes(bank.type))
    throw new HttpsError("invalid-argument", "Check the bank details: account holder, bank, branch code (up to 6 digits), account number (up to 12 digits) and account type.");
  return refundDue(tripId, "Siyahamba trip refund", bank);   // The bank details are passed to PayFast only, never stored.
});

// ---------- An owner refunds a trip (for example after a problem) ----------
exports.ownerRefund = onCall({ region: REGION, secrets: [PASSPHRASE] }, async (req) => {
  const uid = signedIn(req), tripId = tripIdOf(req), tRef = db.doc("requests/" + tripId);
  if (!(await db.doc("admins/" + uid).get()).exists) throw new HttpsError("permission-denied", "Owners only.");
  if (req.data && req.data.retry) return refundDue(tripId, "Siyahamba trip refund");   // try a failed refund again
  const amount = round2((req.data && req.data.amount) || 0);
  await db.runTransaction(async (tx) => {
    const s = await tx.get(tRef); if (!s.exists) throw new HttpsError("not-found", "Unknown trip.");
    const t = s.data(), room = round2(heldOf(t) - (Number(t.refundDue) || 0));
    if (t.payMode !== "card") throw new HttpsError("failed-precondition", "Only card trips are refunded through PayFast.");
    if (!(amount > 0) || amount > room + 0.005) throw new HttpsError("invalid-argument", "You can refund up to R" + room.toFixed(2) + " on this trip.");
    tx.update(tRef, { refundDue: round2((Number(t.refundDue) || 0) + amount), refundBy: uid, updatedAt: Date.now() });
  });
  return refundDue(tripId, String((req.data && req.data.reason) || "Refund from Siyahamba").slice(0, 200));
});

// For tests.
exports._test = { pfEncode, paramString, signature, itnParamString, itnSignatureOk, apiSignature, sastTimestamp, driversToRing, whenLabel };
