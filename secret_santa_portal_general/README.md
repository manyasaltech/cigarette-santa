# North Pole Secret Santa Portal

A festive, mobile-optimized two-page Secret Santa web application with:
- **Public User Page (`/`)**: Lightweight, phone-friendly festive interface with inline vector holiday artwork and smooth throttled snowfall. Guests submit their Secret Santa profile (name, contact, interests, gift vibe, wish list, allergies/dislikes, sizing, favorite treat/color, pairing avoid note, and a secret note). Participants **never** see anyone else's entries or Secret Santa pairings, and the User Page contains no link to `/admin`.
- **Restricted Admin Page (`/admin`)**: Strictly limited to **5 people maximum** (`MAX_ADMINS = 5`) with role separation, CSRF tokens, same-origin checks, `SameSite=Strict` `HttpOnly` session cookies, brute-force account lockout, and a **Secret Reveal Code** protecting the assigned pairs:
  - **Main / Head Admin (Seat 1)**: Full control—can add Sub-Moderators directly, dismiss Sub-Moderators (instantly revoking their session), rotate or disable the Invite Code, run/lock draws, **unlock assigned pairs by entering the Secret Reveal Code**, customize that Secret Reveal Code, edit event settings, and inspect the Security Audit Log.
  - **Sub-Moderators (up to 4 seats)**: Only see **Entries & Junk Cleaner**—they can view entry counts and remove/restore/purge junk entries, while strictly blocked (`403`) from viewing/revealing pairings, running draws, adding/dismissing admins, rotating invite codes, or changing settings.

## Requirements
- Node.js `>= 22.5.0` (uses built-in `node:sqlite` locally, or `@neondatabase/serverless` for PostgreSQL when `DATABASE_URL` / `POSTGRES_URL` is set).

## Deploying Anywhere (Render, Netlify, Docker, or Any Node Host)

### Option 1: Render (Node Web Service or Docker)
- **Git / Render Web Service**: Connect the folder to Render, use `npm install` as the build command and `npm start` (`node server.js`) as the start command (or deploy with `render.yaml` + `Dockerfile`).
- **Persistence**: Set `DATABASE_URL` (e.g., PostgreSQL / Neon) in Render's environment variables so entries and admin sessions persist across restarts and redeploys (especially on the Free plan).
- **Recommended Environment Variables**:
  - `ADMIN_INVITE_CODE` — Initial Head Admin setup code
  - `SUB_ADMIN_INVITE_CODE` — Initial Sub-Admin invite code
  - `PAIRINGS_SECRET_CODE` — Initial Secret Reveal Code to unlock pairings
  - `DATABASE_URL` — PostgreSQL connection string for persistent cloud storage

### Option 2: Netlify (Full-Stack via Git or Netlify CLI)
- This folder includes `netlify.toml` (`publish = "public"`) and `netlify/functions/api.mjs` (routing `/api/*` and `/health` to the backend).
- Deploy by connecting your Git repository to Netlify or running `npx netlify-cli deploy --prod`.
- **Important**:
  - Set `DATABASE_URL` (e.g., free Neon PostgreSQL) plus `ADMIN_INVITE_CODE`, `SUB_ADMIN_INVITE_CODE`, and `PAIRINGS_SECRET_CODE` in **Netlify Site Configuration → Environment variables** (serverless storage is ephemeral without `DATABASE_URL`).
  - **Netlify Drop note**: Dragging and dropping in the browser UI only serves static files (it does not run Netlify Functions or a database). Use Git import or Netlify CLI so `/api/*` and `/admin` work.

### Option 3: Docker
```bash
docker build -t secret-santa-portal .
docker run -p 3000:3000 -v santa_data:/app/data secret-santa-portal
```

### Option 4: Local Node.js
```bash
npm install
npm start
```
On first local start (without `DATABASE_URL`), a Head Admin Setup Code, Sub-Admin Invite Code, and Pairings Secret Reveal Code are generated, printed in the terminal, and saved to `data/admin-invite.txt`.

## Environment Variables
- `PORT` — HTTP port (default `3000`)
- `HOST` — Bind address (default `0.0.0.0`)
- `TRUST_PROXY` — Set to `1` behind a reverse proxy (auto-enabled on Render/Netlify)
- `DATABASE_URL` / `POSTGRES_URL` — PostgreSQL / Neon connection URL (recommended for cloud deploys)
- `DB_PATH` — Custom SQLite database path (default `data/santa.db`, or `/tmp/santa.db` in serverless)
- `ADMIN_INVITE_CODE` — Custom initial Head Admin invite code
- `SUB_ADMIN_INVITE_CODE` — Custom initial Sub-Admin invite code
- `PAIRINGS_SECRET_CODE` — Custom initial Secret Reveal Code
