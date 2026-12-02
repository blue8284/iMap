# iMap v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a standalone, multi-user, global personal & group map web application (`iMap v2`) separated from `portfolio`, backed by Shared PostgreSQL (`main`, schema `imap`), FastAPI (`imap-api`), and a zero-build Vanilla JS + Leaflet frontend (`imap-web`).

**Architecture:** `imap-web` (`nginx:alpine` on `127.0.0.1:8767:80` for Cloudflare Tunnel) serves static HTML/CSS/JS + Leaflet and proxies `/api/*` to `imap-api` (FastAPI on port `8000`). `imap-api` connects via `postgres_internal` to `postgres:5432` (`main` database, schema `imap`), using `HttpOnly` cookie sessions (`imap_sid`), scrypt passcode auth (with schema hooks ready for Google OAuth), tag/unaccent search, flexible origin/destination layers, friendships by `user_id`/`username`, and Trips.

**Tech Stack:** PostgreSQL 16 (`pgcrypto`, `unaccent`, `pg_trgm`), Python 3.12 + FastAPI + `psycopg2-binary` + `pytest`, Nginx Alpine, Vanilla HTML/CSS/JS + Leaflet.

## Global Constraints

- Completely separate from `/home/ubuntu/docker/webs/portfolio/` (lives in `/home/ubuntu/docker/imap/`, exposed on `127.0.0.1:8767:80`).
- Use Shared PostgreSQL container `postgres` (`postgres:5432`, DB `main`, user `admin`, network `postgres_internal`); DDL migration saved under `/home/ubuntu/docker/postgres/initdb/005_imap_schema.sql`.
- Global coordinates (`lat BETWEEN -90 AND 90`, `lng BETWEEN -180 AND 180`), no hardcoded city or venue-type restrictions.
- Cookie session auth (`HttpOnly; SameSite=Lax`), seed `admin`, `guest1`, `guest2`, schema supports future `google_sub` + `password_hash`.
- Unified `PlaceInput` contract + `POST /api/places/batch` + `GET /api/places/export` (`json`/`csv`).

---

## File Structure

- `/home/ubuntu/docker/postgres/initdb/005_imap_schema.sql` — Idempotent DDL for `imap` schema, extensions, `immutable_unaccent`, tables, constraints, triggers, and indexes.
- `/home/ubuntu/docker/imap/docker-compose.yml` — `imap-api` + `imap-web` services on `imap_default` and `postgres_internal`.
- `/home/ubuntu/docker/imap/.env` & `.env.example` — PostgreSQL credentials, cookie config, seed passcodes.
- `/home/ubuntu/docker/imap/nginx/default.conf` — Static site serving + `/api/` proxy.
- `/home/ubuntu/docker/imap/api/Dockerfile` & `requirements.txt` — Python 3.12 FastAPI container.
- `/home/ubuntu/docker/imap/api/app/config.py` — Environment settings.
- `/home/ubuntu/docker/imap/api/app/db.py` — Connection helper and dict row mappers.
- `/home/ubuntu/docker/imap/api/app/auth.py` — Scrypt hashing, token hashing, cookie session lookup & dependencies.
- `/home/ubuntu/docker/imap/api/app/seed.py` — Idempotent seeding for `admin`, `guest1`, `guest2`, friendship, system tags, 18 global demo places, saved layers, and sample Trip `"Đà Lạt Cuối Tuần"`.
- `/home/ubuntu/docker/imap/api/app/routers/{auth,places,tags,layers,friends,trips}.py` — REST API endpoints.
- `/home/ubuntu/docker/imap/api/app/main.py` — FastAPI app, startup seed, `no-store` API middleware, router mounting.
- `/home/ubuntu/docker/imap/api/tests/` — Automated pytest suite for auth, places/tags/search, batch/export, friends, and trips.
- `/home/ubuntu/docker/imap/public/` — `index.html`, `css/style.css`, `vendor/leaflet.*`, `js/{api,auth,state,layers,search,map,trips,main}.js`.

---

### Task 1: Database Schema Migration (`005_imap_schema.sql`)
- [ ] Write idempotent `/home/ubuntu/docker/postgres/initdb/005_imap_schema.sql` enabling `pgcrypto`, `unaccent`, `pg_trgm`, creating `imap` schema, `imap.immutable_unaccent`, all 11 tables (`users`, `user_sessions`, `friendships`, `places`, `tags`, `place_tags`, `map_layers`, `trips`, `trip_members`, `trip_origins`, `trip_stops`), `updated_at` triggers, and GIN/BTREE indexes.
- [ ] Apply to `postgres` (`docker exec -i postgres psql -U admin -d main < ...`) and verify table & index creation.

### Task 2: Backend Scaffold, Auth & Seeding (`imap-api`)
- [ ] Create `api/requirements.txt`, `api/Dockerfile`, `api/app/config.py`, `api/app/db.py`, `api/app/auth.py`.
- [ ] Write tests in `api/tests/test_auth_and_seed.py` for scrypt verification, login cookie issuance, `/api/auth/me`, and logout.
- [ ] Implement `api/app/seed.py` and `api/app/routers/auth.py`.
- [ ] Run pytest to confirm auth & seed tests pass.

### Task 3: Places, Tags & Layers API
- [ ] Write tests in `api/tests/test_places_tags_layers.py` covering global coordinates, Vietnamese unaccent + `#tag` search, `AND`/`OR` tag filtering, visibility (`private`/`friends`/`public`), `POST /api/places/batch`, `GET /api/places/export` (`csv` & `json`), and saved `map_layers`.
- [ ] Implement `api/app/routers/places.py`, `tags.py`, `layers.py` and wire into `main.py`.
- [ ] Run pytest and verify all assertions pass.

### Task 4: Friendships & Trips API
- [ ] Write tests in `api/tests/test_friends_and_trips.py` covering user lookup by `user_id`/`username`, friend request + accept, adding friends by `user_id` to a Trip, sharing member origins, adding Trip origins & stops, and authorization checks.
- [ ] Implement `api/app/routers/friends.py` and `trips.py`.
- [ ] Run full pytest suite and verify 100% pass.

### Task 5: Frontend Show Data UI/UX (`imap-web`)
- [ ] Fetch Leaflet vendor assets into `public/vendor/` and build `public/index.html`, `public/css/style.css`, and modular `public/js/*.js`.
- [ ] Implement: Auth modal (with demo account hints), Context Switcher (`Personal` ↔ `Trip`), Smart Search (`#tag` + unaccent), Destination Layers (source, status, country/city, tag chips AND/OR, saved layers), Origin Layers (GPS, map pin, saved landmarks, place-as-origin, Trip members/hotels, Single Anchor vs Group Max/Avg + OSRM/Air), Quick Add Modal (3 core fields + Google Maps URL coordinate parser), Friends & Trip drawer, and Export Template.
- [ ] Verify JS syntax (`node --check`) across all frontend modules.

### Task 6: Docker Stack & End-to-End Verification
- [ ] Create `/home/ubuntu/docker/imap/nginx/default.conf`, `.env.example`, `.env`, and `docker-compose.yml`.
- [ ] Build & start `imap-api` and `imap-web` (`docker compose up -d --build`).
- [ ] Verify `/api/health`, login cookie flow, seeded places/tags/layers/trips through `http://127.0.0.1:8767`, static asset serving, and confirm `portfolio-web-1` is untouched.
