# Stamp Sheets

**A personalised photo stamp sheet for every runner in an event.** It imports the registration spreadsheet, downloads each runner's photo, crops it into the stamp windows, prints a serial number in the runner's race colour and lets the client review every sheet. The output is print-ready PDFs.

<p>
  <img src="docs/sheets.jpg" width="100%" alt="Three generated sheets: 10K (red serial, 4-up), 5K (navy, 4-up), 2.5K (grey, tall photo → 2 tall stamps)">
</p>

Built for a real race in Thailand in 2026. It produced **about 3,400 sheets across two events** in a few weeks, including several rounds of client review and reprints. Everything runs as one Node process with **a single npm dependency (`sharp`)**. The `.xlsx` reader, ZIP writer and PDF writer are small hand-written modules.

> The client's artwork isn't included. [`tools/make_demo_assets.py`](tools/make_demo_assets.py) draws a neutral template with the same geometry, so the code runs as-is. All photos and names in this repo are AI-generated or made up.

---

## The workflow

```
registration .xlsx ──► import ──► fetch photos ──► scan (size / orientation) ──► render sheet ──► client review ──► export PDF
                       │                                                         ▲      │            │
                       │  serial per race series, flags bad rows                 │      ▼            ▼
                       └─ national-ID stored as HMAC only            fix / re-crop ◄── "fail" + note    20 sheets per PDF,
                                                                     (per sheet)                         split by race, ZIP
```

| Page | Who | What |
|---|---|---|
| `/admin` | organiser staff | import, run jobs, filter by state / race / group, pass or fail each sheet with a note, export batches |
| `/check` | client reviewer | fast review grid: one tap for "head cut off", "chin missing", "write a note", "pass" |
| `/` | runners | log in with ID / passport number, see your sheet, swap the photo **once** (TH / EN) |
| `/bib` | client | gallery of photo-only PNGs named `<bib>.png`, streamed as one ZIP |
| `/reprint` | client | sheets that failed at the printer, fixed and bundled for a second print run |
| `/demo` | anyone | self-serve editor: upload, frame each stamp, pick a theme and side band, export a PDF |

<p>
  <img src="docs/admin.jpg" width="100%" alt="Admin review page (demo data)">
</p>

## The parts worth reading

**[`stamp.js`](stamp.js): compositing one sheet.**
- **Layout per photo.** Anything narrower than 7:10 becomes 2 tall stamps. Everything else becomes a 4-up grid. Very tall photos in a tall cell get a blurred copy of themselves behind them instead of a crop that cuts off the head.
- **Cropping** uses `sharp`'s attention strategy rather than a fixed anchor. A fixed "north" anchor kept the sky and cut off foreheads on portrait phone photos.
- **Per-sheet overrides from the review.** Each one is stored as a short string on the row:
  - `contain` shows the whole photo
  - `crop:x,y,w,h` is a manual crop in 0–1 units after EXIF rotation
  - `;contain` and `;grid` are modifiers
  - `cells:a|b|c|d` sets a different crop for each stamp
- **Serial colour per race.** The template word "EMS" is red in the artwork. For other races it's recoloured in place. The code separates the red ink from the translucent grey bar behind it using alpha, so anti-aliased edges keep the right mix. The same trick erases or shifts the word when a long custom name needs the room.
- **Rows of different heights.** The real paper's perforation puts the top row 2 mm shorter. Every stamp is rendered from one 2× master at the shortest aspect and then widened, so all four stamps show the same framing.

**[`xlsx.js`](xlsx.js), [`zip.js`](zip.js), [`pdf.js`](pdf.js): no libraries.**
- **xlsx.js** reads ZIP central directories and shared strings with `zlib` and regex. It can unpack only the tabs you ask for, because the client's file had tabs formatted down to row 1,000,000.
- **zip.js** streams stored (uncompressed) entries straight to the HTTP response. A 3 GB photo ZIP never sits in memory, and it waits for `drain`.
- **pdf.js** embeds the JPEG sheets directly with `DCTDecode`, one per page, centred on A5 or A4.

**[`server.js`](server.js): the production server**, on plain `http` and `node:sqlite`.
- **Background jobs** with a concurrency limit and a progress log the admin page polls.
- **Exports are tracked per sheet.** "Ready to print" means passed and changed since the last export, so a fix after printing is never forgotten.
- **Passed sheets are locked.** Re-rendering can't silently overwrite something the client approved.
- **Replacement photos** can be dropped into a shared Drive folder as `<bib>.jpg`. The server previews them next to the current sheet before anything is replaced.

**[`tools/`](tools)** contains the operator scripts that grew out of real incidents:
- `import_tabs.js --dry`, because the original import silently dropped duplicate bibs
- `run_pipeline.js` runs fetch → render unattended with a short-lived signed token
- `face_frame.py` uses OpenCV faces to propose crops for sheets the client marked "head cut off"
- `make_cells.js` warms the photo-only PNG cache

<p>
  <img src="docs/check.jpg" width="100%" alt="Client review page (demo data)">
</p>

## Run it

```bash
npm install
python3 tools/make_demo_assets.py           # neutral template + digit glyphs (needs Pillow)
node stamp.js samples/r1.jpg sheet.jpg 10201 auto 10K     # render one sheet

cp .env.example .env
node set-password.js "staff password"       # paste the line into .env, set SESSION_SECRET
npm start                                   # http://localhost:3030/admin
```

Import a spreadsheet with at least `first_name` and `image_url` columns; `race`, `bib`, `email`, `phone` and `national_id` are picked up when present, and Thai headers work too. `name_glyphs.py` and `tools/face_frame.py` need Python with Pillow, plus OpenCV for the face tool.

## Stack

Node 22 · `sharp` (libvips) · `node:sqlite` · plain `http` · vanilla HTML/JS pages · Python + Pillow / OpenCV for operator tools · systemd on an ARM VM behind Caddy

The UI and code comments are in Thai, because the client and operators are Thai.

---

<sub>Demo template, fonts (Kanit, SIL OFL) and AI-generated sample photos only; no client artwork or runner data. Source published for portfolio review; all rights reserved.</sub>
