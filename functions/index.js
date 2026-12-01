// Siyahamba card payments with PayFast.
//
// payfastStart:  the app asks for a payment form for a trip (or for the difference on a driver's
//                higher price). We sign it here, because the PayFast passphrase must stay secret.
// payfastNotify: PayFast tells us a payment went through (its "ITN"). We check it really came from
//                PayFast and is for the right amount, then mark the trip as paid so drivers can see it.
//
// Settings (see PAYMENTS.md): PAYFAST_MERCHANT_ID, PAYFAST_MERCHANT_KEY, PAYFAST_SANDBOX, APP_URL,
// and the secret PAYFAST_PASSPHRASE.

const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineString, defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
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
      const record = { pfPaymentId: data.pf_payment_id || "", pfStatus: data.payment_status || "", amountGross: paid, itnAt: Date.now() };
      if (data.payment_status !== "COMPLETE") { tx.set(payRef, { ...record, status: String(data.payment_status || "unknown").toLowerCase() }, { merge: true }); return; }
      if (Math.abs(paid - p.amount) > 0.01) { tx.set(payRef, { ...record, status: "amount_mismatch" }, { merge: true }); logger.error("Paid amount differs", data.m_payment_id, paid, p.amount); return; }
      const tripRef = db.doc("requests/" + p.tripId);
      const ts = await tx.get(tripRef);
      if (!ts.exists) { tx.set(payRef, { ...record, status: "complete_no_trip" }, { merge: true }); return; }
      const t = ts.data(), now = Date.now();
      if (p.kind === "trip") {
        if (t.status === "unpaid") {
          tx.update(tripRef, { status: "open", payStatus: "held", amountPaid: paid, paidAt: now, heldAt: now, pfPaymentId: record.pfPaymentId, updatedAt: now });
        } else {
          // Paid after the trip was cancelled: refund it.
          tx.update(tripRef, { amountPaid: (Number(t.amountPaid) || 0) + paid, refundDue: (Number(t.refundDue) || 0) + paid, pfPaymentId: record.pfPaymentId, updatedAt: now,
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
            amountPaid: Number(t.amountPaid || t.fare) + paid, refundDue: 0, updatedAt: now });
        } else {
          tx.update(tripRef, { amountPaid: Number(t.amountPaid || t.fare) + paid, refundDue: (Number(t.refundDue) || 0) + paid, updatedAt: now });
        }
      }
      tx.set(payRef, { ...record, status: "complete" }, { merge: true });
    });
    logger.info("ITN processed", data.m_payment_id, data.payment_status);
    reply(200, "OK");
  } catch (e) {
    logger.error("ITN failed", e);
    reply(500, "Try again");
  }
});

// For tests.
exports._test = { pfEncode, paramString, signature, itnParamString, itnSignatureOk };
