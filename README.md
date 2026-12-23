# RoadGuard India

A mobile-first Progressive Web App (PWA) for two-wheeler riders in India to automatically detect **potholes (*pallam*)**, **speed breakers (*medu*)**, and manually log **road debris/stones** — with hands-free voice alerts, an interactive hazard map, Crowd Verify deduplication, and CSV export for highway reporting.

Everything runs locally in your browser with **`localStorage`** — no backend server, account, or API key required.

---

## Features

1. **Live Ride Dashboard**
   - Large, glove-friendly **Start Ride / Stop Ride** toggle button.
   - Live telemetry readouts: **Speed (km/h)**, **Vertical Z-Axis Acceleration (m/s²)**, **Ride Hazards**, and **GPS Coordinates**.
   - Real-time HTML5 `<canvas>` waveform chart showing vertical acceleration spikes, dynamic threshold lines, and color-coded detected bumps.
   - Optional **Screen Wake Lock** to keep the screen awake during an active ride on supported mobile browsers.

2. **Automatic Bump & Pothole Detection**
   - Monitors vertical acceleration via the browser **`DeviceMotionEvent`** API (uses gravity-removed `acceleration.z` when available, with a high-pass filter fallback on `accelerationIncludingGravity.z`).
   - **Sensitivity Slider** (`Low` / `Medium` / `High`) to filter out normal two-wheeler engine vibration and adapt to rough city roads vs. smooth highways.
     - **Low** (`9.0 m/s²`): Best for rough/village roads.
     - **Medium** (`6.5 m/s²`): Balanced default for city riding.
     - **High** (`4.5 m/s²`): Best for smooth highways.
   - Automatic classification by spike direction and magnitude:
     - Sharp **negative** drop → **`Pothole (Pallam)`**
     - Sharp **positive** surge → **`Speed Breaker (Medu)`**
   - Severity levels: **Low**, **Medium**, or **High**, saved with exact GPS coordinates and timestamp.
   - **Crowd Verify Counter**: If a new hazard occurs within **15 meters** of an existing pin, its confirmation count (`×2`, `×3`, …) increments instead of creating a duplicate pin (and severity escalates if the new hit is stronger).

3. **Hands-Free Voice Alerts**
   - Uses the Web Speech API (`speechSynthesis`).
   - While riding (or simulating), approaching within **50 meters** of a previously saved hazard automatically announces:
     - `"Warning, pothole ahead"`
     - `"Speed breaker ahead"`
     - `"Warning, road debris ahead"`
   - Includes a mute/unmute toggle in the header and a high-contrast visual warning banner.

4. **Interactive Hazard Map**
   - Built with **Leaflet.js** and free **OpenStreetMap** tiles (no API key needed).
   - High-contrast **Dark Map** by default (with a **Day Map** toggle for harsh sunlight).
   - Color-coded pins:
     - **Red** — High severity Pothole (*Pallam*)
     - **Coral / Pink** — Low / Medium severity Pothole
     - **Orange** — Speed Breaker (*Medu*)
     - **Yellow** — Stone / Debris
     - **Pulsing Blue Dot** — Your live location
   - Tap any pin to see hazard type, severity, timestamp, GPS coordinates, confirmation count, peak Z-accel, and a **Delete** button.

5. **Quick Manual Log & Laptop Demo Mode**
   - Big **Log Stone / Debris** button for passengers or stopped riders to pin debris manually.
   - **Simulate Ride & Bump** button generates realistic fake GPS movement along a Chennai road loop (Anna Salai / Teynampet), simulated engine vibration, periodic pothole and speed breaker spikes, sample hazards ahead on the route (so voice alerts fire within seconds), and manual spike trigger buttons (`Trigger Pothole`, `Trigger Medu`, `Test Voice`).

6. **Export for Highway Reporting**
   - **Export Hazards (CSV)** downloads a spreadsheet-ready UTF-8 CSV containing `ID`, `Type`, `Severity`, `Latitude`, `Longitude`, `Timestamp_ISO`, `Local_Time`, `Confirmations`, `Peak_Z_ms2`, `Source`, and a clickable **`Google_Maps_Link`** column ready to attach to complaints or reports (e.g., NHAI / municipal portals).

---

## File Structure

```text
ai road dector/
├── index.html          # Main app shell, header cloud badge & Cloud Config modal
├── style.css           # High-contrast dark-mode mobile-first styles
├── config.js           # Optional hardcoded SUPABASE_URL & SUPABASE_ANON_KEY
├── app.js              # Sensors, detection, Crowd Verify, voice, map, demo mode, cloud sync, CSV export
├── supabase_schema.sql # Copy-paste SQL schema + RLS policies for Supabase
├── manifest.json       # PWA manifest for Home Screen installation
├── sw.js               # Service worker for offline app shell caching
├── icons/
│   ├── icon.svg
│   ├── icon-192.png
│   └── icon-512.png
├── vision/             # Phase 2 Python/YOLOv8 obstacle detector (optional)
└── README.md
```

---

## Running Locally on Your Laptop

Because browsers enable Service Workers and `localStorage` cleanly over `http://localhost`, serve the folder with any lightweight static server:

### Option 1: Python (recommended)
```powershell
cd "d:\projects\ai road dector"
python -m http.server 8080
```
Open **http://localhost:8080** in Chrome, Edge, or Firefox.

### Option 2: Node.js
```powershell
cd "d:\projects\ai road dector"
npx serve -l 8080 .
```

### Option 3: VS Code Live Server
Open the folder in VS Code, right-click `index.html`, and select **Open with Live Server**.

### Testing on Laptop (Demo Mode)
1. Click **Simulate Ride & Bump**.
2. Watch the blue rider marker move along the route, the live waveform animate, and bumps automatically drop red/orange pins.
3. Within a few seconds you should hear the browser announce `"Warning, pothole ahead"` for the sample pothole ahead on the loop (make sure your laptop volume is on and voice toggle in the header is `🔊`).
4. Use **Trigger Pothole**, **Trigger Medu**, or **Test Voice** to test spikes on demand.
5. Click **Log Stone / Debris** to test manual pinning and **Crowd Verify** (tapping again within 15 m increments `×2`, `×3`, …).
6. Click **Export Hazards (CSV)** to verify the downloaded spreadsheet.

---

## Testing on a Phone (Android / iOS)

> **Important (HTTPS Required):** Mobile browsers block `Geolocation`, `DeviceMotionEvent`, and PWA Service Workers on plain `http://192.168.x.x` LAN addresses. To test sensors on your phone, serve the app over **HTTPS**.

### Quickest Ways to Open Over HTTPS

1. **Free Tunnel (instant testing from your laptop)**
   - Run `python -m http.server 8080` in one terminal.
   - In another terminal, run either:
     - **Cloudflare Tunnel**: `cloudflared tunnel --url http://localhost:8080`
     - **ngrok**: `ngrok http 8080`
   - Open the generated `https://...` URL on your phone.

2. **GitHub Pages / Netlify / Vercel (permanent free hosting)**
   - Push this folder to a GitHub repository and enable **GitHub Pages** (or drag-and-drop the folder into Netlify Drop).
   - Open the `https://` URL on your phone.

### Installing as a PWA & Granting Permissions
- **Android (Chrome):** Tap the **Install** button in the app header (or browser menu → *Add to Home screen*). Tap **START RIDE** and allow **Location** permission.
- **iOS (Safari):** Tap **Share → Add to Home Screen**. When you tap **START RIDE**, Safari will prompt for both **Location** and **Motion & Orientation Access** — tap **Allow** on both so bump detection works.

---

## Phase 3: Optional Cloud Sync with Supabase (Multi-Rider Shared Map)

RoadGuard India is **100% offline-first**. If you skip this section, the app runs smoothly in **`Offline (Local Mode)`** using `localStorage` with zero errors.

If you want hazards logged by one rider to automatically appear on other riders' maps (with shared Crowd Verify counts and an automatic offline sync queue), follow these 4 easy steps:

### Step 1: Create a Free Supabase Project
1. Go to **https://supabase.com** and sign in (free tier is plenty).
2. Click **New project**, pick a project name (e.g., `roadguard-india`), choose a strong database password, and select the closest region (e.g., **Mumbai / ap-south-1**).
3. Wait ~1 minute for the project to finish provisioning.

### Step 2: Run `supabase_schema.sql`
1. In your Supabase dashboard sidebar, click **SQL Editor** → **New query**.
2. Open [`supabase_schema.sql`](supabase_schema.sql) from this project folder, copy everything, and paste it into the SQL Editor.
3. Click **Run**.
4. You should see `Success. No rows returned` — this creates the `hazards` table (`id`, `type`, `severity`, `lat`, `lng`, `peak_z`, `confirmations`, `source`, `created_at`, `last_confirmed_at`), indexes, and demo-friendly Row Level Security (RLS) policies allowing public read, insert, and update.

### Step 3: Copy Your Two Project Keys
1. In Supabase, go to **Project Settings** (gear icon) → **API** (or **Data API / API Keys**).
2. Copy these two values:
   - **Project URL** (`https://xxxxxxxxxxxx.supabase.co`)
   - **`anon` `public` key** (starts with `eyJ...` or `sb_publishable_...`)

> **Security note:** Never paste your `service_role` secret key into a frontend app. Only use the public **`anon`** key.

### Step 4: Paste the Keys Into RoadGuard India
Choose either option:

- **Option A — In-App Modal (easiest for testing on phone/laptop):**
  1. Open RoadGuard India and click the **`Offline (Local Mode)`** badge in the top header.
  2. Paste your `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
  3. Tap **Save & Connect**.
  4. The badge turns green and switches to **`Cloud: Connected`**!

- **Option B — `config.js` (best when deploying to GitHub Pages / Netlify):**
  Open `config.js` and paste your two keys inside `window.ROADGUARD_CLOUD_CONFIG` so every rider who opens your link connects automatically.

### How Offline Sync Queue & Multi-Rider Testing Work
- **Offline-first:** If your phone loses mobile signal while riding, new pins and Crowd Verify updates save immediately to `localStorage` and display a **`⏳ Queued`** badge.
- **Auto-sync:** As soon as internet returns (or every 30 seconds during an active ride), queued items upload automatically to Supabase and nearby riders' pins merge onto your map with a **`☁ Cloud`** badge.
- **Testing from a laptop:** Simulated Demo Mode pins stay **local only** so they don't pollute your shared database. To test cloud sync right from your laptop, click **Log Stone / Debris** in one browser tab/device, then click **Sync Now** (or reload) in another browser window — the pin appears on both maps!

---

## Deploy to Your Phone (GitHub Pages)

All asset paths in `index.html`, `manifest.json`, and `sw.js` use relative `./` paths, so RoadGuard India deploys cleanly to **GitHub Pages** over free **HTTPS** (required by mobile browsers for GPS, Motion Sensors, Voice Alerts, and PWA installation).

1. **Create a new GitHub repository** (e.g., `roadguard-india`) at https://github.com/new.
2. **Upload your project files** (`index.html`, `style.css`, `app.js`, `config.js`, `manifest.json`, `sw.js`, and the `icons/` folder):
   - *Easy way (no Git needed):* Click **Add file → Upload files**, drag those files in, and click **Commit changes**.
   - *Git way (PowerShell):*
     ```powershell
     cd "d:\projects\ai road dector"
     git init
     git add index.html style.css app.js config.js manifest.json sw.js icons/ README.md
     git commit -m "Deploy RoadGuard India PWA"
     git branch -M main
     git remote add origin https://github.com/<your-username>/roadguard-india.git
     git push -u origin main
     ```
3. **Enable GitHub Pages:**
   - Open your repo → **Settings** → **Pages** (left menu).
   - Under **Build and deployment**, set **Source** to **Deploy from a branch**.
   - Select Branch: **`main`**, Folder: **`/ (root)`** → click **Save**.
4. **Wait ~1 minute** and open the live HTTPS URL shown at the top:
   ```text
   https://<your-username>.github.io/roadguard-india/
   ```
5. **Install on your phone:**
   - **Android (Chrome):** Tap **Install** in the header (or menu → *Add to Home screen*).
   - **iOS (Safari):** Tap **Share → Add to Home Screen**.
   - *(Tip: Add your Supabase `SUPABASE_URL` and `sb_publishable_...` key either inside `config.js` before uploading or via the in-app **Offline (Local Mode)** badge after opening.)*

---

## Calibration & Tips

- **Mount position:** Secure your phone tightly in a handlebar or stem mount. Loose mounts amplify vibration and can trigger false positives.
- **Start on `Medium`:** If normal road chatter causes false alerts, slide sensitivity to **Low** (`9.0 m/s²`). On smooth expressways, slide to **High** (`4.5 m/s²`).
- **Audio tips:** Pair a Bluetooth helmet intercom or wired earpiece safely inside your helmet for clear voice warnings over wind noise.
- **Data storage:** Hazards are stored in your browser's `localStorage`. Clearing browser site data will remove saved pins, so use **Export Hazards (CSV)** periodically to back up important reports.

---

## Safety Disclaimer

**Always prioritize safe riding.** Set up the app, adjust sensitivity, and tap **Start Ride** only while parked. Do not look at or tap your phone screen while moving — rely on hands-free voice alerts and pull over safely before using manual logging controls.
