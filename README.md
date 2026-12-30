# FieldPilot — MVP

**From case file to a conflict-free route — and back to a filed report.**

FieldPilot is a field document-run copilot for people who spend their day chasing paperwork across
offices — claims adjusters, insurance investigators, auditors, home-visit nurses, social workers.
Paste a case note; FieldPilot extracts structured visit tasks, schedules them around opening hours,
lunch breaks, last-acceptance times and document-ready times, re-plans in one tap when a counter is
closed or a queue is long, and turns the day's visits into a report ready to file.

> **BeyondTomorrow Summit — Chapter 02** entry · Track: **Future of Work**
> Author: 신비 (solo, Gwangju, Republic of Korea)
> This repository is the working prototype behind the submission — not a mock-up.

**Live demo:** https://tlsql1184-cpu.github.io/fieldpilot-mvp/ · **Demo video (79 s, captioned):** https://youtu.be/_Zj9ETyN5fg · **Devpost:** BeyondTomorrow Summit Chapter 02

---

## 1. Try it in 30 seconds

No build step, no install, no API key, no network.

1. Open `index.html` in any modern browser (double-click it), **or** serve it locally:
   ```bash
   python3 -m http.server 8080      # then open http://localhost:8080
   ```
   (Over `http(s)://` the app registers a service worker and works offline after the first load.)
2. Click the **7곳 하루 외근** sample chip → tasks are extracted from the note.
3. **모두 확인** → **② 일정 계산** → see the map, timeline and the "why" behind every stop.
4. **③ 현장 모드 시작** → tap **정상 처리 / 대기 김 (+20분) / 창구 닫힘 / 서류 미준비**
   and watch the rest of the day re-order itself (with an undo button).
5. **④ 보고서** → copy the case-system narrative, export JSON, or print to PDF.

Unit tests: open `test/tests.html` (16 assertions, all green — see `screenshots/06-tests.png`).
Re-capture the submission screenshots: `python3 tools/capture_screenshots.py` (Playwright).

---

## 2. What the prototype actually does

| Step | What works today |
|---|---|
| **1 · Intake** | A deterministic Korean case-note rule engine (`js/core.js`) turns free-form numbered notes into visit tasks: facility, address, documents to collect, opening/closing time, lunch break, last-acceptance time, document ready-from time, priority, fee, service duration, and whether the note defers the visit to tomorrow. Every field carries a **confidence score**; every task must be **confirmed by a human** (checkboxes + inline editing) before it can enter a plan. Personal identifiers (resident numbers, phones, account numbers, e-mails) are **masked before parsing**. |
| **2 · Plan** | A time-window scheduler (`optimize`) searches stop orders and subsets exhaustively (≤ 10 stops) and maximises: stops served → priority → earliest return to the office → least waiting. It honours opening/closing windows, **lunch breaks** (a service never straddles lunch), **last-acceptance times** (접수 마감), **ready-from times** (e.g. a doctor's note available at 14:00), service durations and travel times. Every stop gets a one-line **"왜?" reason** (earliest deadline, ready-from wait, lunch avoidance, priority). Stops that cannot fit are never silently dropped — they are listed with **alternative suggestions** (tomorrow's opening, call first, another branch). The map is an offline SVG schematic (no tiles, no keys). |
| **3 · Live re-plan** | On the current stop: **정상 처리** (with per-document checkboxes and an editable fee), **대기 김 (+20분)** (adds the delay, keeps the stop if windows still hold, otherwise drops it), **창구 닫힘** (drops the stop, logs it, re-plans the rest), **서류 미준비** (re-inserts the same stop 45 minutes later with a new ready-from time and re-optimises everything). Re-planning starts from the current location and time, includes the drive back to the office, marks changed stops as **재계획**, records a timestamped event log, and supports **undo**. |
| **4 · Report** | Builds a visit report from the live log: visit table (arrival–departure, status, collected vs missing documents, fees, notes), summary metrics, **next actions** (revisit / call / reorder), and a copy-ready narrative for the case system. Exports **JSON** and prints to **PDF** through a dedicated print stylesheet. |

Also included: large-text mode (가+), responsive layout down to 390 px phones, semantic labels and
visible keyboard focus, `manifest.json` + `sw.js` (installable PWA, offline after first load).

---

## 3. Demo scenario (Sample A)

Synthetic case note built on a real Gwangju field run from the author's claims-adjusting work
(public facility desk hours collected in Dec 2026 — re-check before any real visit). No patient or
employer data is present: names, identifiers and fees in the memo are made up.

| # | Facility | Window | Why it lands there |
|---|---|---|---|
| 1 | 김용욱정형외과 | 09:00–17:30, last acceptance 17:00, lunch 12:30–14:00 | first leg from the office |
| 2 | 광주기독병원 | 09:00–17:00, lunch 12:30–13:30 | earliest closing among the eastern cluster |
| 3 | 광주보훈병원 | 08:30–17:30, last acceptance 17:00, lunch 12:30–13:30, **priority** | flagged urgent in the note |
| 4 | 전남대학교병원 | 08:30–17:30, lunch 12:30–14:00 | neighbouring stop |
| 5 | 조선대학교병원 | 09:00–17:00, lunch 12:30–13:30 | eastern cluster |
| 6 | KS병원 | 17:00 close, lunch 12:30–13:30 | arrives 13:04 during lunch → waits to 13:30 |
| 7 | 서울휴병원 | 09:00–18:00, **소견서 ready 14:00** | 14:00 ready-from, then 5 min from the office |

Result from the committed engine (`test/tests.html` reproduces every number):
**7/7 stops · 09:00 → 14:25 · 5 h 25 min · 30 min waiting · 50.9 km · 0 window violations · ~20 ms
(10,593 search nodes).**

Live demo path used for the screenshots:
1. 김용욱정형외과 → **정상 처리** (09:17–09:37)
2. 광주기독병원 → **대기 김 (+20분)** → 10:08–10:28, remaining stops re-computed
3. 전남대학교병원 → **창구 닫힘** → dropped with alternatives (tomorrow 08:30), rest re-ordered
4. 조선대 → 광주보훈 → KS → 서울휴 → **정상 처리**
5. Report: 6/7 visited, 7 documents collected, ₩14,000 fees, 1 next action (revisit 전남대).

Two more samples ship with the app: **오후 4곳 + 내일 건** (a stop deferred to tomorrow and shown
with alternatives; lunch waits) and **급건 3곳** (a 12:00 close forcing its stop to the front).

---

## 4. Architecture

```
[사건 메모] ──► maskPII() ──► parseMemo()  (rule engine)  ──► tasks[] + confidence
                                     ▲ optional FPLLM.extract() (Gemini, JSON schema)
                                     │
                            [사람 확인 · 값 수정]
                                     ▼
[출발지·출발시각] ──► optimize(tasks, start, depart)  ──► visits[] + reasons + unscheduled alternatives
                                     │  (exhaustive DFS: count → priority → return time → wait)
                          한탭 돌발 ──► replanRemaining(rest, loc, now) ──► new visits[] + event log
                                     ▼
                        buildReport() ──► table · next actions · narrative · JSON · PDF(print)
```

| File | Role |
|---|---|
| `index.html` | App shell — 4 step views, LLM settings dialog |
| `css/styles.css` | Design system, responsive breakpoints, large-text mode, print stylesheet |
| `js/core.js` | **Pure logic**: PII masking, Korean note parser, facility KB, travel estimate, `scheduleVisit`, `optimize`, `replanRemaining`, `applyQueueDelay`, `buildReport` (no DOM) |
| `js/samples.js` | Three synthetic demo case notes |
| `js/llm-adapter.js` | Optional Gemini adapter (strict JSON schema, masked text only, 20 s timeout) |
| `js/app.js` | State, rendering (views, SVG map, timeline, report), interactions, exports |
| `manifest.json`, `sw.js`, `icons/icon.svg` | PWA manifest, app-shell cache, icon |
| `test/tests.html` | 16 assertions over core.js: masking, parsing, windows, lunch, ready-from, last acceptance, infeasibility, re-plan, report |
| `tools/capture_screenshots.py` | Reproduces every screenshot + the sample PDF/JSON with Playwright |
| `screenshots/` | Submission images, PDF and JSON sample |

**Stack:** vanilla JavaScript (ES2017+, no dependencies), HTML5, CSS3, inline SVG, Service Worker/PWA.
Optional: Gemini API via `fetch`. Tooling only: Python + Playwright for screenshots/tests.

### Why no framework / no tiles in the MVP
The brief asks for a working prototype on a low-end Android phone, offline, with zero budget.
A zero-dependency app loads from a file or any static host, runs on old browsers and cannot be
broken by a CDN outage. The map is a schematic SVG of real Gwangju coordinates — it stays useful
offline, while the routing layer is isolated behind `travelInfo()` so OSRM (and Leaflet tiles when
online) can be dropped in without touching the scheduler. Same idea for the LLM: it is one optional
adapter in front of a deterministic rule engine, so the app never depends on a model to work.

---

## 5. Privacy & responsible AI

- **Masking before anything else:** resident numbers, mobile/landline numbers, bank accounts and
  e-mails become `[주민번호]`, `[전화번호]`, `[계좌번호]`, `[이메일]` before parsing or any LLM call.
- **Local-only:** no server, no analytics, no cookies. State lives in the browser; exports are local
  files. The optional LLM key is stored only in this browser's `localStorage`.
- **Human in the loop:** nothing extracted enters the plan until the person ticks it; edits mark the
  field as human-confirmed (100 %).
- **Scope of AI:** documents, time windows and order only. FieldPilot makes **no** judgment about
  claims, fault, diagnosis or coverage.
- **Honest data:** facility hours are public listings from Dec 2026 and change often — the UI and
  README say to re-verify. Memo text is synthetic; no real patient or company record is included.

---

## 6. MVP scope, limitations and what's next

This is a deliberately honest boundary of what is built and verified:

- Travel times are an **offline estimate** (haversine × 1.3 road factor at 22 km/h + 2 min parking).
  OSRM live routing is the next integration; the scheduler already consumes a minutes matrix.
- The map is a **schematic SVG** (no OSM tiles) so the demo works with no network.
- **Persistence:** state is kept in memory for the session; the visit log is saved via JSON export.
  IndexedDB/Dexie persistence and PWA install prompts are next.
- **Knowledge base:** 20 Gwangju facilities have coordinates and default hours; a facility that is
  not in the KB is still extracted by name but needs manual confirmation (and has no map pin).
- **Optimizer:** exhaustive permutation/subset search up to 10 stops (exact); larger days need the
  insertion heuristic + 2-opt / simulated-annealing stage described in the concept.
- **LLM path:** optional Gemini adapter (default `gemini-2.0-flash`, JSON schema, temperature 0.1).
  It is off by default and every failure falls back to the rule engine; demo flows and screenshots
  are produced by the deterministic engine with no API key.

**What's next**
1. OSRM routing + Leaflet/OSM tiles when online (offline estimate kept as fallback).
2. Crowd-sourced facility document-desk hours built from consented visit logs (the data moat).
3. IndexedDB persistence, installable PWA, voice input, OCR of faxes/photos.
4. Case-system integrations (webhook / Excel export) and team seats.
5. Pilot with small claims-adjusting offices in Gwangju, then home-care and audit teams.

---

## 7. Screenshots

| File | What it shows |
|---|---|
| `screenshots/01-intake.png` | Case note masked (3 PII items) and 7 tasks extracted with confidence badges |
| `screenshots/02-plan.png` | Time-window plan: metrics, schematic route map, timeline with "why" reasons, 0 violations |
| `screenshots/03-replan.png` | Live re-plan after queue (+20 min) and a closed counter: re-ordered stops, event log |
| `screenshots/04-report.png` | Filed report: visit table, missing/collected docs, fees, next actions, narrative |
| `screenshots/05-mobile-intake.png`, `05-mobile-plan.png` | Responsive phone layout (390 px) |
| `screenshots/06-tests.png` | `test/tests.html` — 16/16 passing |
| `screenshots/FieldPilot_Visit_Report_Sample.pdf` | The report printed through the print stylesheet (A4) |
| `screenshots/FieldPilot_Report_Sample.json` | Machine-readable export of the same visit log |

---

## 8. License

MIT — see `LICENSE`.
