# Echelon Ride

**Live app: https://rockowang.github.io/echelon-ride/** (open it in Chrome)

A single-file web app that connects to an **Echelon Connect Sport / Sport 2** bike over Bluetooth LE and runs guided training programs.

## Run it

1. Open `index.html` in **Chrome** or **Edge** (Windows, macOS, Android or ChromeOS). On iPhone or iPad, use the **Bluefy** browser.
   - If the browser blocks Bluetooth on `file://`, serve the folder locally and open `http://localhost:8000`:
     `python -m http.server 8000`
2. Wake the bike by pedaling a few strokes. **Close the Echelon Fit app** on your phone, because the bike accepts only one connection at a time.
3. Click **Connect bike** and choose the device whose name starts with `ECH`.
4. (Optional) Click **Connect HR strap** to add any standard Bluetooth heart-rate monitor.
5. Pick a program and press **Start**. To try it without the bike, use **Demo mode**.

## Install on an Android tablet (Samsung Galaxy Tab, etc.)

The app is a PWA, an installable web app. In Chrome on Android you get a home-screen icon and a full-screen window,
it works offline after the first load, and it uses the tablet's Bluetooth directly.

- **Use Chrome, not Samsung Internet.** Samsung Internet doesn't support Web Bluetooth.
- Chrome allows Bluetooth only on **HTTPS** pages (or `localhost`), so the files need an HTTPS address:
  - **Easiest:** drag this folder onto https://app.netlify.com/drop, or push it to a GitHub repository and turn on GitHub Pages.
    Then open that HTTPS URL in Chrome on the tablet.
  - **For testing over home Wi‑Fi:** run `python -m http.server 8000` on your PC. On the tablet, open
    `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add `http://<PC-IP>:8000`, enable it, then relaunch Chrome.
- Then use the **Install app** button in the header, or Chrome menu ⋮ → **Add to Home screen / Install app**.
- **Android 8 or older (for example, Galaxy Tab A SM-T580):** don't use *Install*. The app shell Chrome builds needs Android 9 or newer
  and crashes with "keeps stopping". Use ⋮ → **Add to Home screen → Create shortcut** instead, and tap **Full screen** in the app.
- The first time you connect, allow Chrome the **Nearby devices** permission (on older Android versions, **Location**), and make sure Bluetooth is on.

## Features
- Live cadence, resistance, estimated power and speed, distance, calories and heart rate
- Automatic resistance control for each interval (you can turn this off). Manual control works with the − / + buttons or the ↑ / ↓ keys
- Cadence target zones with color feedback, voice cues and 3‑2‑1 countdown beeps
- A difficulty offset (±6 levels) that shifts the resistance of every interval in a program
- Ride history and summary, saved in the browser's localStorage
- Space bar to start and pause; the screen is kept awake during a ride

## Virtual ride view
Ride a made-up scenic road with 7 computer-controlled riders who adjust to your effort and stay near you.
- Routes: **Lakeside Loop** (flat, lake shore), **Valley Rollers** (rolling farmland), **Summit Climb** (mountain pass). Pick one with the 🗺 menu on the view; you can switch mid-ride.
- Your speed comes from your estimated power and the road's gradient. Hills count half, because the knob is manual. Riding behind someone ("drafting") saves effort.
- **One source of resistance advice:** during a training program, the program sets the target and the road is scenery. On a **Free Ride**, the road sets the target: flat is 8 plus the difficulty offset, and climbs and descents raise or lower it.

## Programs
| Program | Length | Focus |
|---|---|---|
| Free Ride | open | no targets |
| Easy Spin | 20 min | beginner aerobic |
| 30/30 Intervals | 20 min | 10 × 30 s hard / 30 s easy |
| Hill Pyramid | 24 min | strength, resistance 10 → 20 → 10 |
| Endurance Builder | 49 min | 3 × 10 min tempo |
| Tabata Blast | 22 min | 2 × 8 × (20 s all-out / 10 s rest) |

To add your own programs, edit the `PROGRAMS` array in `index.html`. Each interval is written as
`S(name, minutes, resistance, cadenceLow, cadenceHigh, kind)`.

## Protocol notes
- Service `0bf669f1-45f2-11e7-9598-0800200c9a66`, write `…f2`, notify `…f3` / `…f4`
- Frame format: `F0 cmd len payload… checksum`, where the checksum is the sum of the bytes & 0xFF
- `B1 r` sets resistance (1–32). `D1` frames carry cadence in byte 10. `D2` frames report resistance in byte 3
- The bike does not report power. Power and speed are estimates from community-derived formulas, so use them for trends, not lab-accurate numbers.
