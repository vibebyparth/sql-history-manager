# SQL HawkEye

Version history, audit trail, and visual diff UI for SQL Server stored procedures, tables, views, functions, and triggers.

Reads `audit.DdlHistory` populated in real-time by a database-level DDL trigger.

---

## Highlights

- **Visual Diff Engine**: Word-level intra-line highlighting, side-by-side or unified split view, changes-only context folding, and whitespace toggle.
- **Theme Support**: Seamless Dark Mode, Light Mode, and System auto-detection.
- **History & Comparison Navigation**:
  - **Activity** tab: Global change feed with author, object type, date range, and text filters.
  - **Objects** tab: Browse database objects and their version revision timelines.
  - **Inline Diff**: Click any version to diff against its previous revision.
  - **Arbitrary Compare**: Tick any two versions across the database to compare side by side.
- **Export & Utility**: One-click SQL code copy with feedback toast and `.sql` file download.
- **Production Standard**: Health checks with DB latency telemetry, graceful shutdown (`SIGINT`/`SIGTERM`), Docker multi-stage build, container orchestration, and automated test suite.

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <strong>Database Selector</strong><br/>
      <img src="docs/screenshots/database-selector.png" alt="Database Selector" />
    </td>
    <td width="50%">
      <strong>DDL History & Objects</strong><br/>
      <img src="docs/screenshots/ddl-diff.png" alt="DDL History" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Activity Feed (Dark Mode — Masala Chai)</strong><br/>
      <img src="docs/screenshots/activity-feed-dark.png" alt="Activity Feed Dark Mode" />
    </td>
    <td width="50%">
      <strong>SQL Query Console</strong><br/>
      <img src="docs/screenshots/query-console.png" alt="SQL Query Console" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Prod → DEV/QA Schema Compare</strong><br/>
      <img src="docs/screenshots/schema-compare.png" alt="Schema Compare" />
    </td>
    <td width="50%">
      <strong>Schema Compare Diff & Sync</strong><br/>
      <img src="docs/screenshots/schema-compare-diff.png" alt="Schema Compare Diff" />
    </td>
  </tr>
</table>

---

## Architecture

```
[SQL Server 2017+]
  │  audit.DdlHistory (Populated via trg_DdlHistory trigger)
  │  Stored Procedures: usp_ListObjects, usp_GetTimeline, usp_GetActivity, usp_GetEntry
  ▼
[Backend: Node.js + Express + TypeScript]
  │  Connection Pool (mssql) + Health Check Ping
  │  historyRepository -> historyService -> historyController
  │  GET /api/health, /api/objects, /api/activity, /api/entries/:id
  ▼
[Frontend: React 18 + TypeScript + Vite]
  │  Diff Engine (Word-level highlighting via diffWordsWithSpace)
  │  ObjectList, ActivityFeed, EntryList, DiffView
  │  Design Tokens (CSS Variables: Dark & Light mode)
```

---

## Quick Start

### 1. Database Setup
Run the SQL scripts in each database you want tracked:
1. `DdlHistory.sql` (Creates schema `audit`, table `audit.DdlHistory`, and DDL trigger `trg_DdlHistory`).
2. `sql/02_viewer_procs.sql` (Creates query stored procedures).

### 2. Configure Environment
Copy the example environment file and set your database credentials:
```bash
cp .env.example server/.env
```

Edit `server/.env`:
```env
DB_SERVER=localhost
DB_PORT=1433
DB_NAME=YourDatabaseName
DB_USER=sa
DB_PASSWORD=YourPassword123!
DB_ENCRYPT=false
DB_TRUST_CERT=true
PORT=4000
```

### 3. Run in Development
From the root workspace:

```bash
# Terminal 1: Backend API
npm run dev:server     # Runs on http://localhost:4000

# Terminal 2: Frontend Client
npm run dev:client     # Runs on http://localhost:5174 (proxies /api -> :4000)
```

### 4. Run with Docker Compose
To run containerized:
```bash
docker compose up -d --build
```
Access the application on `http://localhost:4000`.

---

## Desktop & PWA (Run Like Native Software)

You can run and install SQL HawkEye as standalone desktop software:

1. **Install as PWA in Browser**:
   - Open `http://localhost:4000` in Chrome, Edge, or Brave.
   - Click the **"Install App"** button in the header (or the install icon in your browser address bar).
   - The app installs to your desktop/start menu and runs in its own window without browser tabs or URL bars.

2. **Silent Desktop Launcher (Windows)**:
   - Double-click `launch-app.vbs` to start the backend silently in the background (no black terminal window) and launch the app immediately.
   - Alternatively, run `launch-app.bat`.

---

## Production Build

```bash
# Build both client and server
npm run build

# Start production server (serves built client directly on :4000)
npm run start
```

---

## Testing

Run the automated test suite verifying diff row computation, word-level chunking, unchanged line folding, and service parameter validations:

```bash
npm test
```

---

## API Reference

| Endpoint | Description |
|---|---|
| `GET /api/health` | Service & database connectivity check with latency telemetry |
| `GET /api/objects?search=&type=&top=` | List distinct tracked objects with revision counts |
| `GET /api/objects/:schema/:name/timeline` | Get version timeline for a specific database object |
| `GET /api/activity?login=&type=&search=&from=&to=&top=` | Global activity feed across all database changes |
| `GET /api/entries/:id` | Full DDL snapshot & definition of a specific history ID |
| `GET /api/logins` | List distinct database user logins for filtering |

---

## Notes & Security

- **Authentication**: No authentication is included by default. Put this application behind your company VPN, reverse proxy (Nginx, Traefik), or SSO before exposing it, as history contains full SQL source code.
- **Coverage**: Changes are tracked from the moment `DdlHistory.sql` is installed (plus the baseline snapshot captured during initialization).
