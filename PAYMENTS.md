# Card payments with PayFast: setup

Passengers pay each trip by **card or instant EFT** with PayFast when they tap **Request taxi**. Drivers only see a trip once PayFast has confirmed the payment, and the money goes to your PayFast account. Nothing goes into a wallet as credit.

How it works:

1. The passenger taps **Request taxi**. The trip is saved as **Waiting for payment**; drivers can't see it.
2. The app takes them to PayFast's secure page. They pay by card or instant EFT, and PayFast sends them back to the app.
3. PayFast tells Siyahamba's server the payment went through. The server checks it really came from PayFast and is for the right amount, marks the trip **paid** and records PayFast's fee. Drivers (all, or nearby) see it straight away.
4. **Cancellations and lower driver prices are refunded automatically** through PayFast's refund system. Card payments go back to the card. For instant EFT payments, the passenger is asked for a bank account in the app, and the refund goes there. Passengers can cancel free of charge until the driver says they're on their way.
5. **Drivers are paid weekly.** All trips completed from Sunday to Saturday are paid on the Tuesday after. Each payout is the fares, less Siyahamba's 10% and PayFast's fees. Drivers never pay anything upfront; there's no driver credit any more.

What's left for you to do by hand:

- **Every Tuesday:** open the owner dashboard, then **Driver payouts**. Each driver's line shows their bank details, trips, fares, Siyahamba's 10%, PayFast's fees and the payout. Pay each driver from your bank account, then tap **Paid** (or **All paid**).
- **Rarely:** if PayFast refuses a refund (for example, a payment that's too new to refund), it shows under **Payments that need attention** with the reason, and a **Try the refund again** button.

The server part is in the `functions` folder. It runs on Firebase, which needs the pay-as-you-go **Blaze** plan. At Siyahamba's size it should stay within Firebase's free monthly allowance.

---

## Step 0: Google Maps (one more switch)

The app now draws every map with Google Maps. In Google Cloud (project **siyahamba-maps**):

1. Search for **Maps JavaScript API** and press **Enable**.
2. Go to **Keys & Credentials**, open your key, and under **API restrictions** also tick **Maps JavaScript API**. You can untick **Maps Embed API**: it's no longer used. Then **Save**.

## Step 1: PayFast account

1. Sign up at **payfast.io**. Individuals and sole traders can sign up. Verify your account with your ID and bank details, so PayFast can pay the money out to you.
2. In the PayFast dashboard go to **Settings → Developer settings**:
   - Copy your **Merchant ID** and **Merchant Key**.
   - Set a **Passphrase** (a long secret phrase). Keep it private, like a password.

To test first, you can use PayFast's public **sandbox** account instead. No real money moves:

| Setting | Sandbox value |
|---|---|
| Merchant ID | `10000100` |
| Merchant Key | `46f0cd694581a` |
| Passphrase | `jt7NOE43FZPn` |

## Step 2: Switch Firebase to Blaze

1. Open **console.firebase.google.com**, then the project **siyahamba-group-taxi**.
2. Bottom left, next to **Spark**, press **Upgrade**, choose **Blaze**, and pick your billing account (the one with the free trial).
3. When asked, set a **budget alert**, for example $10 a month, so you get an email if costs ever appear.

## Step 3: Install the payment check (from your browser)

1. Open **shell.cloud.google.com** (Google Cloud Shell, a free terminal in the browser). Sign in with the Google account that owns the Firebase project.
2. Paste these one at a time. Each one waits until it's finished.

```bash
git clone https://github.com/Sbugzoh2/Siyahamba-Group-Taxi-Hire.git
```

```bash
cd Siyahamba-Group-Taxi-Hire && npm install --prefix functions
```

```bash
npx firebase-tools@latest login --no-localhost
```

The login gives you a link: open it, sign in, and paste the code back.

```bash
npx firebase-tools@latest functions:secrets:set PAYFAST_PASSPHRASE --project siyahamba-group-taxi
```

Type the PayFast **passphrase** and press Enter (for the sandbox: `jt7NOE43FZPn`). Nothing shows while you type. That's normal.

```bash
npx firebase-tools@latest deploy --only functions,firestore:rules --project siyahamba-group-taxi
```

During this step:
- It asks for **PAYFAST_MERCHANT_ID** and **PAYFAST_MERCHANT_KEY**. Type yours, or the sandbox ones.
- For **PAYFAST_SANDBOX** and **APP_URL**, press Enter to keep the suggested value.
- If it asks about a **cleanup policy** for container images, answer `y` and keep the suggested number of days.
- The first install takes about 5 minutes. It ends with **Deploy complete!**

## Step 4: Switch it on in the app

On GitHub, edit `config.js` and add this line at the bottom:

```js
window.SIYAHAMBA_CARD_PAYMENTS = true;
```

Commit. Then open the app and book a trip:

- **Payment** now shows **Card or instant EFT (PayFast)**.
- Tapping **Request taxi** takes you to PayFast. In the sandbox, complete the payment with the test options PayFast shows.
- Back in the app, the trip changes from **Waiting for payment** to **Waiting for a driver** within a few seconds.

## Updating the payment code later

When an update changes the `functions` folder or `firestore.rules`, upload the files to GitHub, then in Cloud Shell:

```bash
cd ~/Siyahamba-Group-Taxi-Hire
```

```bash
git pull
```

```bash
npx firebase-tools@latest deploy --only functions,firestore:rules --project siyahamba-group-taxi
```

## Step 5: Go live

When the sandbox test works, switch to your real PayFast account. In Cloud Shell:

```bash
cd ~/Siyahamba-Group-Taxi-Hire
```

```bash
npx firebase-tools@latest functions:secrets:set PAYFAST_PASSPHRASE --project siyahamba-group-taxi
```

Type your **real** passphrase. Then open the settings file with the command below and change the values to your real Merchant ID and Key, with `PAYFAST_SANDBOX=false`. Save with Ctrl+O, Enter, and close with Ctrl+X.

```bash
nano functions/.env.siyahamba-group-taxi
```

```
PAYFAST_MERCHANT_ID=your merchant id
PAYFAST_MERCHANT_KEY=your merchant key
PAYFAST_SANDBOX=false
APP_URL=https://sbugzoh2.github.io/Siyahamba-Group-Taxi-Hire/
```

```bash
npx firebase-tools@latest deploy --only functions --project siyahamba-group-taxi
```

Then make a small real booking to check, and refund it in PayFast.

---

## Day to day

- **Refunds:** automatic. Cancelling (before the driver is on the way) or choosing a lower driver price refunds the passenger through PayFast. You can also refund part of a trip from **Issues** on the owner dashboard, with **Refund to the passenger**.
- **Driver payouts:** every Tuesday, under **Driver payouts** on the owner dashboard (trips from Sunday to Saturday). PayFast pays the trip money into your bank; you pay each driver their payout from there.
- **Fees:** Siyahamba keeps 10% of each completed trip. PayFast's fee for each payment is taken from the driver's payout, not from your 10%. If a trip is cancelled and refunded, PayFast usually keeps its fee, and that one comes from your account.
- **Wallets:** passengers can no longer top up a wallet. Any money already in a wallet (refunds or credit you gave) can still pay for a trip, and the app offers it at booking when there's money in it.

## If something goes wrong

- **The trip stays on "Waiting for payment" after paying:** in Firebase, open **Functions → payfastNotify → Logs**. A "bad signature" warning means the passphrase in PayFast and in Step 3 don't match: set it again and redeploy.
- **"We couldn't open PayFast":** check that Step 3 finished with **Deploy complete!** and that `config.js` has the line from Step 4.
- **To turn card payments off,** remove the line from `config.js`. The app goes back to wallet payments.
