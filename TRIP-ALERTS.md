# Trip alerts for drivers

New paid trips ring drivers' phones, like Uber, Bolt and inDrive.

## How it works

**When Siyahamba Driver is open**, a new trip fills the screen. The phone rings and vibrates until the driver taps **Accept** or **Ignore**, or the timer runs out: 25 seconds for trips that need a driver now, 40 seconds for scheduled trips. The card shows:

- how far away the pick-up is, and roughly how long it takes to get there
- the pick-up and destination addresses, plus the trip's distance and driving time
- **Now** (green) or **Scheduled · date and time** (blue), plus "Long trip" when it is one
- the fare, what the driver receives after fees, and that it's already paid by card
- group size, vehicle, luggage, reason for the trip, return trip and nights, the group leader's rating and any note

Only drivers who could actually do the trip are rung:

- they're online and approved
- the pick-up is within 30 km
- their vehicle has enough seats
- they have a PrDP, for long trips

A trip offered to one driver (their price) rings only them. Ignored trips stay on the Job board in case the driver changes their mind. If another driver accepts first, the ringing stops and the screen says so.

**When the app is closed or the phone is locked**, the server sends a notification:

- It vibrates, stays on screen and has two buttons: **View & accept** and **Ignore**.
- **View & accept** opens the app with that trip ringing.
- Android plays its normal notification sound once. A web app can't ring continuously like a phone call. Only Uber's and Bolt's own native apps can do that.

## Setting it up (once)

### 1. Get the Web Push key from Firebase
1. Open **console.firebase.google.com**, then your project **siyahamba-group-taxi**.
2. Go to the gear icon, then **Project settings**, then **Cloud Messaging**.
3. Scroll to **Web configuration** and find **Web Push certificates**. Tap **Generate key pair**.
4. Copy the long key that appears. It starts with `B…`.

### 2. Add it to `config.js` on GitHub
Add this line at the end of `config.js`, with your key:

```js
window.SIYAHAMBA_VAPID_KEY = "Bxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
```

This key is safe to publish.

### 3. Upload the files from the update zip to GitHub
`index.html`, `sw.js`, `firestore.rules` and `functions/index.js`.

### 4. Deploy in Cloud Shell
```bash
cd Siyahamba-Group-Taxi-Hire && git pull
```
```bash
npx firebase-tools@latest deploy --only functions,firestore:rules --project siyahamba-group-taxi
```

### 5. Upload the new driver app to Play
Upload **`siyahamba-driver-1.0.2.aab`** to the driver app's testing track. It replaces 1.0.1. This version is allowed to show notifications. Older versions can't show alerts when the app is closed.

### 6. Each driver, once
1. Open Siyahamba Driver.
2. Tap **Go online**.
3. Allow notifications and location when the phone asks.

The Availability card then says *"Your phone rings for new trips near you, even when Siyahamba is closed."*

Tip for drivers: in the phone's **Settings → Apps → Siyahamba Driver → Battery**, choose **Unrestricted**. Some phones (Samsung, Huawei, Xiaomi) delay alerts to save battery.

## If alerts don't arrive
- Check the Availability card. If it says alerts are blocked, allow notifications for Siyahamba Driver in the phone's settings.
- Check that the driver is **online**. Offline drivers aren't rung.
- In Google Cloud's **Logs Explorer**, look for "Rang drivers". It shows how many phones were rung for each trip.
- If the logs mention the messaging API, open **console.cloud.google.com**, then **APIs & Services**, and enable **Firebase Cloud Messaging API**.
