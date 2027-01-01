# SHIV · Academic Excellence

> **Live Portal:** [https://shiv-academic-sem4.vercel.app](https://shiv-academic-sem4.vercel.app)  
> **Source:** [github.com/kartik-cs-redefine](https://github.com/kartik-cs-redefine)

**SHIV · Academic Excellence** is a student-first exam preparation, syllabus tracking, AI tutoring, and coding streak portal designed to scale across colleges, branches, and semesters—starting with **PSIT Kanpur (Autonomous)** B.Tech CSE Semester 4 (**6 subjects**, **43 past exam papers**, **1,012 cropped question images**, and **12 downloadable PDFs**).

---

## Subjects & Archive Coverage

| Code | Subject | Papers | PYQs | Combined Papers PDF | Unit-Wise PYQ Bank PDF |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **CS302 / CS402** | Computer Organization & Architecture | 7 | 166 | `COA_All_Original_PYQ_Papers_Combined.pdf` | `COA_PYQ_Unitwise_Questions.pdf` |
| **CS401** | Design & Analysis of Algorithms | 8 | 188 | `DA_All_Original_PYQ_Papers_Combined.pdf` | `DA_PYQ_Unitwise_Questions.pdf` |
| **CS404** | Database Management System | 6 | 144 | `DBMS_All_Original_PYQ_Papers_Combined.pdf` | `DBMS_PYQ_Unitwise_Questions.pdf` |
| **BVE-301 / BVE-401** | Universal Human Values & Ethics | 8 | 188 | `HumanValues_All_Original_PYQ_Papers_Combined.pdf` | `HumanValues_PYQ_Unitwise_Questions.pdf` |
| **VA303 / VA403** | Python Programming | 7 | 160 | `Python_All_Original_PYQ_Papers_Combined.pdf` | `Python_PYQ_Unitwise_Questions.pdf` |
| **BS303** | Statistics & Linear Programming Problems | 7 | 166 | `Statistics_All_Original_PYQ_Papers_Combined.pdf` | `Statistics_PYQ_Unitwise_Questions.pdf` |

> **Curriculum Scope:** Mapped specifically for **PSIT Kanpur (Autonomous)** Core and Specialization tracks (`DB/DBMS` & `DA` selectable from the Hub bar), with out-of-syllabus legacy questions separated cleanly into **Extra Topics** per subject.

---

## Platform Features & Access Tiers

### Available Immediately in Guest Mode (Saved Locally)
- **College / Semester / Branch Selector:** Switch between Core and Specialization tracks dynamically in the Hub bar.
- **Unit-Wise Syllabus Tracker:** Per-topic **Done (`✓`)** checkboxes, **Priority (`★`)** highlights, Undo/Redo history, and unit completion controls.
- **Verified Cropped PYQ Bank:** Searchable past exam questions (`2017–2026`), mark-weight & status filters, repeated-concept paper switchers, lightbox zoom, and streaming PDF downloads.
- **Study Notes & Notebook:** Topic, question, and subject notes with tags (`Note`, `Formula`, `Imp`, `Trick`, `Doubt`) and local browser/on-device voice dictation.
- **My To-Do & Focus Timer:** Calendar-aware task planner plus a persistent Pomodoro Focus Timer HUD (`15m`, `25m`, `50m`, or custom).
- **2D Coding Lab:** Live GitHub & LeetCode streak cards, UTC activity skyline toggle, 10–12 week interactive heatmaps, difficulty breakdown, and daily LeetCode challenge.
- **Live Streak Check, Interactive Tour, Feedback & Syllabus Requests:** Instant streak checks (`check_now`), Light/Dark interactive walkthrough, non-blocking background feedback, and multi-college syllabus pack requests.

### Unlocked When Signed In (Supabase Auth + JWT Security)
- **Cloud Cross-Device Sync:** Merge guest progress on first sign-in and synchronize syllabus state, PYQs, notes, To-Dos, and Coding Lab handles across devices (`user_progress` table with RLS).
- **Shiv AI Tutor (Split-Screen + Vision + Voice):** Context-aware exam answers tailored to mark weight (`2M / 7M / 10M`) and **Exam English / Hinglish Tutor / Both** modes using Gemini Vision (with PYQ image analysis) + Groq fast failover, plus cloud audio transcription fallback. Guests see a friendly Sign-In gate that preserves their active subject and question across authentication.
- **Scheduled Email & Telegram Deadline Alerts:** Automated 6-hour/1-hour coding streak warnings, evening My To-Do reminders, Gmail SMTP auto-replies, and QR-linked Telegram Bot notifications (`alert_subscriptions` table + cron endpoint).

---

## UI & Visual Architecture

- **Boxy Liquid-Glass Dual Theme:** Clean `2px–4px` geometric surfaces in crisp slate Light Mode and OLED obsidian-red Dark Mode with radial theme-transition energy sweep and WebGL2 Dark Mode backdrop.
- **Responsive Navigation:** 3-zone vertical quick rail on desktop (`>= 1024px`) and slide-out hamburger drawer on tablets & mobile devices (`< 1024px`), zero bottom-bar clutter.

---

## Local Development & Environment Setup

### Prerequisites
- Node.js 18+ (`vercel dev` or static + serverless runner)
- Supabase project (`user_progress` & `alert_subscriptions` from [supabase_schema.sql](file:///D:/MYTH_Academic_Excellence_Sem4/supabase_schema.sql))
- Vercel project environment variables (never commit `.env.local`)

### Environment Variables

| Variable | Required For | Notes |
| :--- | :--- | :--- |
| `SUPABASE_URL` | Auth & Cloud Sync | Project REST URL (`NEXT_PUBLIC_SUPABASE_URL` fallback) |
| `SUPABASE_ANON_KEY` | Auth & Client Config | Public publishable / anon key (`SUPABASE_PUBLISHABLE_KEY` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` fallback) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server Alerts & Cron | Secret key (`sb_secret_...` / `SUPABASE_SECRET_KEY` fallback) |
| `GEMINI_API_KEY` | Shiv AI Tutor (Vision + Text) | Primary multimodal tutor (`GEMINI_MODEL` override optional) |
| `GROQ_API_KEY` | Shiv AI Fast Failover | High-speed text failover |
| `TELEGRAM_BOT_TOKEN` | Feedback, Requests & Alert Bot | BotFather token (`TELEGRAM_ALERTS_BOT_TOKEN` / `TELEGRAM_REQUEST_BOT_TOKEN` optional overrides) |
| `TELEGRAM_CHAT_ID` | Admin Inbox | Numeric chat ID for feedback & syllabus requests (`TELEGRAM_REQUEST_CHAT_ID` override optional) |
| `TELEGRAM_WEBHOOK_SECRET` | Optional Webhook Security | Required (`403` fail-closed if unset) only when registering a Telegram `setWebhook` URL |
| `GMAIL_SMTP_USER`, `GMAIL_SMTP_APP_PASSWORD`, `GMAIL_FROM_NAME` | Email Alerts & Auto-Replies | Gmail App Password TLS mailer (`GMAIL_SMTP_HOST` / `GMAIL_SMTP_PORT` overrides optional; supports `465` TLS and `587` STARTTLS) |
| `CRON_SECRET` | Scheduled Keepalive & Alerts | Passed via `Authorization: Bearer <secret>` |
| `GITHUB_TOKEN` | Optional Rate-Limit Boost | Increases GitHub public calendar/profile lookup rate limit |

### Verification Commands

```bash
node --check api/ai.js api/alerts.js api/coding-profile.js api/config.js api/cron-keepalive.js api/feedback.js api/request-content.js progress-sync.js sem4-data.js
```
