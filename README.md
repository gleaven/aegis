# AEGIS — Counter-UAS AI Defense System

> Adaptive Engagement & Guided Intercept System: a real-time
> classify → predict → score ML pipeline plus an LLM tactical advisor,
> defending a simulated forward operating base against five waves of
> drones whose composition adapts to how you fight them.

---

## What this demo is

AEGIS is a counter-unmanned-aerial-system (C-UAS) demonstration that
runs three trained scikit-learn models in a **sequential decision
pipeline** and pairs them with an LLM that narrates engagements,
analyses the swarm in real time, answers tactical questions, and writes
the after-action report. Everything runs locally in one container; the
LLM call goes out over OpenAI-compatible HTTP to whatever model you
serve (Ollama by default).

The scenario is **OPERATION HIVE STORM**, a five-wave attack on a
notional FOB at Fort Irwin NTC:

| Wave | t+ | Composition | What it tests |
|---|---|---|---|
| 1 | 0 s | 5× commercial recon (high, slow, north) | Baseline classification + tracking |
| 2 | 30 s | 8× FPV attack (low, fast, evasive, east) | Time-to-intercept under speed |
| 3 | 65 s | 4× EW jammers (mid, southwest) | Sensor degradation (radar 65 %, RF 40 %) |
| 4 | 95 s | 8× **adaptive** swarm | Adversary picks composition based on your engagement history |
| 5 | 130 s | 4× **adaptive** advanced threats (fiber-optic, autonomous, RF-silent) | Doubles down on what worked against you |

Waves 4 and 5 read your `engagement_history` (kinetic vs electronic
counts, decoys engaged, kills) and choose drone mixes designed to
exhaust whichever resource you're leaning on. Lean on kinetic and you
get more decoys. Lean on EW and you get fiber-optic and autonomous
drones with no RF link to jam.

Each tick (every 500 ms) the server runs three ML inferences per drone
— classification, 30-step trajectory prediction, threat score — and
broadcasts the full tactical state over a single WebSocket. The
browser renders a radar PPI, an airspace map, a launcher panel, an ML
inference feed, and a chat-style tactical advisor.

There are seven simulated drone types (commercial recon, FPV attack, EW
drone, decoy, unknown, fiber-optic, autonomous), four sensor modalities
(radar, RF, optical, acoustic) with degradation modelling, four
launchers (two Coyote kinetic batteries, two MADIS EW vehicles) with
finite ammunition and reload timers, configurable Rules of Engagement,
and an operator-stress model that degrades classifier accuracy when
you're overloaded.

### What's actually ML vs scripted

- **Classifier (RandomForest, 150 trees, depth 15):** trained on
  startup against 3,500 synthetic samples (500 per drone type) drawn
  from per-type sensor profiles. Predicts drone type from
  `[speed, altitude, RCS, RF emissions, acoustic signature]`. The
  feature importances are surfaced in the UI as per-sensor
  contribution percentages.
- **Trajectory (two GradientBoosting regressors, 80 estimators each):**
  trained against 5,000 synthetic 6-step tracks with curvature noise,
  using *relative* positions so the model generalises across the map.
  Predicts the next 5 positions auto-regressively, then extends to 30
  steps via the average observed velocity.
- **Threat scorer (DecisionTree, depth 10):** trained on 2,000
  synthetic samples mapping `[confidence, proximity, speed,
  heading-toward-base]` to a 0–100 score.

The scenario timing, drone profiles, sensor degradation curves,
launcher timers, and adaptive-adversary logic are scripted. The
classification, trajectory, and threat decisions are real model output.

---

## Capabilities (at a glance)

- 3-stage scikit-learn pipeline (classify → predict → score) at 2 Hz
  per drone, sub-millisecond per stage in practice.
- 7 drone types with distinct radar / RF / acoustic profiles.
- 4 sensor modalities (radar, RF, optical, acoustic) with realistic
  degradation under jamming and acoustic clutter.
- 4 launchers with per-unit ammunition, reload, and cooldown timers
  (Coyote × 2 kinetic, MADIS × 2 electronic).
- 5-wave HIVE STORM scenario with phase progression and an **adaptive
  adversary** that re-composes waves 4–5 based on your tactics.
- Three engagement methods (KINETIC, ELECTRONIC, COMBINED) each with a
  multi-phase pipeline (TRACK → LOCK → FIRE → INTERCEPT → BDA, etc.).
- Configurable **Rules of Engagement** (min confidence, min threat
  score, no-engage-decoy, force-kinetic-on-low-TTI, EW-only-for-recon,
  conserve-last-salvo).
- **AI auto-engage** mode (priority-queued by threat score, ROE-aware).
- **LLM tactical narrator** for engagement decisions, swarm analysis,
  free-form Q&A, and after-action reports — falls back gracefully when
  the LLM is unavailable.
- Operator-stress model that degrades classifier inputs above
  thresholds (40 = degraded, 70 = overwhelmed).
- Cost tracking with per-engagement and aggregate exchange ratio.
- Mobile blue-force assets (MADIS, patrol UAVs) that move along
  waypoint routes.
- Live WebSocket broadcast of every drone, launcher, sensor, cost, and
  ML metric on a 500 ms tick.
- PostgreSQL persistence of every drone, engagement, attack wave,
  sensor reading, and LLM analysis.
- Bundled Postgres; optional Caddy reverse proxy with HTTPS.

---

## Reference build platform

This demo was built and tested on a **Dell Pro Max GB10** (NVIDIA Grace
Blackwell, **ARM / aarch64** architecture). It is CPU-only — no GPU is
used inside the container — so it runs unchanged on any modern x86_64
or aarch64 Linux host. Docker Desktop on macOS or Windows (WSL2) also
works for everything except the `host.docker.internal` shortcut to a
host-side Ollama (see Configuration).

---

## Requirements

| Requirement | Minimum | Notes |
|---|---|---|
| OS | Linux, macOS, or Windows (WSL2) | Linux is the reference platform. |
| Docker | 24.x or newer | With Compose **v2** (`docker compose`, not `docker-compose`). |
| RAM | 2 GB free | Container is capped at `mem_limit: 2g`. |
| Disk | ~2 GB | Image (~1 GB Python + sklearn) + Postgres volume. |
| LLM endpoint | Any OpenAI-compatible chat completions API | Ollama running on the host is the default pattern. The container hits `${OLLAMA_BASE_URL}/v1/chat/completions`. Cloud APIs that speak OpenAI's protocol also work. |
| GPU | None | Models are scikit-learn; no CUDA needed. |
| API key | None for Ollama | Bring one if you point at a paid endpoint. |

---

## Installation (step-by-step)

If you already have Docker + an Ollama instance running, skip to step 3.

### 1. Install Docker Engine + Compose v2

Ubuntu / Debian:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"   # let your user run docker without sudo
newgrp docker                      # apply the new group in this shell
docker compose version             # should print "Docker Compose version v2.x.x"
```

If `docker compose version` reports "command not found":

```bash
sudo apt install docker-compose-plugin
```

### 2. Install and warm up an LLM

The simplest path is host-side Ollama:

```bash
curl -fsSL https://ollama.com/install.sh | sh
ollama pull llama3.1                  # or qwen2.5:7b, gpt-oss:20b, etc.
ollama run llama3.1 "say hi"          # warm the model into memory once
curl http://localhost:11434/v1/models # confirm the OpenAI-compatible endpoint is up
```

Any other OpenAI-compatible endpoint works too — vLLM, llama.cpp's
server, LiteLLM proxy, OpenAI itself. Whatever you use, the container
needs to reach it over HTTP.

### 3. Clone the repo

```bash
git clone https://github.com/gleaven/aegis.git
cd aegis
```

### 4. Create the environment file

```bash
cp .env.example .env
$EDITOR .env
```

Two variables are **required**; compose will refuse to start without
them:

| Variable | Set to |
|---|---|
| `OLLAMA_BASE_URL` | Your endpoint, e.g. `http://host.docker.internal:11434/v1` (Docker Desktop or Linux with `host-gateway`) or `http://192.168.1.10:11434/v1` (LAN IP). |
| `LLM_MODEL` | The model name your endpoint serves, e.g. `llama3.1`, `qwen2.5:7b`. Must already be pulled. |

### 5. Build and start

```bash
docker compose up -d --build
```

First build: 1–3 minutes (pip-installs scikit-learn, FastAPI,
asyncpg). Subsequent starts: ~10 seconds plus 5–8 s of model training
on the very first request after a cold start.

### 6. Verify it's healthy

```bash
docker compose ps
# both demo-aegis and demo-postgres should be Up; demo-postgres "(healthy)"

curl -s http://localhost:8080/api/status | python3 -m json.tool
```

Expected output (idle):

```json
{
  "scenario_active": false,
  "defense_status": "NORMAL",
  "sensors":   { "radar": {...}, "rf": {...}, "optical": {...}, "acoustic": {...} },
  "resources": { "interceptors": 12, "jammer_cycles": 8, "combined_salvos": 4 },
  "wave": 0,
  "total_waves": 5,
  "active_drones": 0,
  "database": "connected",
  "ml_metrics": { ... }
}
```

There is no separate `/health` endpoint — `/api/status` is the
liveness check.

### 7. Open the UI

<http://localhost:8080/>

Click **START SCENARIO** to launch HIVE STORM. The dashboard updates
at 2 Hz. The first few seconds may pause briefly while the LLM
processes the first narration request.

### 8. (Optional) Tail the logs

```bash
docker compose logs -f aegis
```

You should see lines like:

```
Training drone classifier (RandomForestClassifier)...
Classifier trained — training accuracy: 0.998 (7 classes, 3500 samples)
Training trajectory prediction models (GBR)...
Training threat scoring model (DecisionTree)...
PostgreSQL initialized — pool ready (min=2, max=10)
AEGIS Counter-UAS system online
```

---

## Configuration

All variables can live in `.env` or be exported in your shell.

| Variable | Default | What it controls |
|---|---|---|
| `OLLAMA_BASE_URL` | _(required)_ | OpenAI-compatible base URL. Internally exposed to the app as `LITELLM_BASE_URL`. The app POSTs to `${URL}/v1/chat/completions`, so do **not** include `/v1/chat/completions` in this value — `/v1` is correct. |
| `LLM_MODEL` | _(required)_ | Model name passed in the request body. |
| `LITELLM_API_KEY` | `not-used` | Bearer token sent to the endpoint. Ollama ignores it; cloud endpoints need a real key. |
| `APP_PORT` | `8080` | Host port for the web UI and the WebSocket. |
| `POSTGRES_URL` | `postgresql://demo:demo_password@demo-postgres:5432/aegis` | Connection string the app uses. Override when you BYO Postgres. |
| `POSTGRES_USER` | `demo` | Bundled Postgres superuser. |
| `POSTGRES_PASSWORD` | `demo_password` | Bundled Postgres password. |
| `POSTGRES_DB` | `aegis` | Bundled Postgres database name. |
| `POSTGRES_HOST_PORT` | `5432` | Where the bundled Postgres is exposed on the host. |
| `DEMO_HOSTNAME` | `localhost` | Hostname Caddy serves under (proxy profile only). |
| `HTTP_PORT` | `8081` | Caddy HTTP port (proxy profile only). |
| `HTTPS_PORT` | `8443` | Caddy HTTPS port (proxy profile only). |

The container always uses `extra_hosts: host.docker.internal:host-gateway`,
so `http://host.docker.internal:11434/v1` works on Linux as well as
Docker Desktop.

---

## Live controls (in the browser)

The single-page dashboard exposes:

- **START SCENARIO / RESET** — kick off HIVE STORM or wipe all state.
- **AUTO-ENGAGE** — toggle AI auto-engagement. Picks the
  highest-threat unengaged drone every 2.5 s, runs ROE checks, and
  fires the recommended method (falling back through KINETIC →
  COMBINED → ELECTRONIC if the recommended one is unavailable).
- **Drone click → engagement modal** — manually authorise KINETIC,
  ELECTRONIC, or COMBINED against a specific contact. The modal shows
  per-method success estimates adjusted for sensor degradation,
  evasiveness, and target type (e.g. ELECTRONIC = 0 % vs fiber-optic).
- **Rules of Engagement panel** — sliders and toggles for:
  - `min_confidence` — skip targets below classifier confidence threshold
  - `min_threat_score` — skip targets below numeric threat threshold
  - `no_engage_decoy` — skip drones classified as decoys
  - `kinetic_tti_threshold` — force kinetic when time-to-impact < N s
  - `electronic_only_recon` — force EW for commercial recon
  - `conserve_last_salvo` — keep one of each weapon in reserve
- **Tactical Advisor (chat)** — free-form questions to the LLM,
  pre-loaded with full tactical context (active drones, launchers,
  resources, sensors, costs). Four preset buttons: Threat Assessment,
  Resource Status, Priority Targets, Vulnerabilities.
- **Request Swarm Analysis** — LLM analyses the current airspace
  using quantitative swarm metrics (density, attack vectors,
  saturation ratio, min TTI, RF-silent count).
- **Generate AAR** — appears after the scenario completes; pulls
  engagement history from Postgres and asks the LLM for a markdown
  after-action report.

The same actions are exposed as REST endpoints — open DevTools' Network
panel to see them.

### Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` | Single-page dashboard. |
| `WS`  | `/ws` | Live tactical state, 2 Hz. |
| `POST`| `/api/start` | Start HIVE STORM. |
| `POST`| `/api/reset` | Stop and wipe all state. |
| `POST`| `/api/engage/{drone_id}?method=KINETIC|ELECTRONIC|COMBINED` | Manual engagement. |
| `POST`| `/api/auto-engage` | Toggle auto-engage. |
| `GET` / `POST` | `/api/roe` | Read / update Rules of Engagement. |
| `GET` | `/api/recommendation/{drone_id}` | Recommended method + success estimates. |
| `GET` | `/api/scenario` | Scenario state + wave list (from DB). |
| `GET` | `/api/drones` | Active drones (memory) or last 100 (DB). |
| `POST`| `/api/advisor` | LLM Q&A with tactical context. Body: `{"question": "..."}`. |
| `GET` | `/api/swarm-analysis` | LLM swarm assessment + metrics. |
| `GET` | `/api/after-action` | LLM after-action report + stats. |
| `GET` | `/api/ml-metrics` | Per-stage inference counts and timings. |
| `GET` | `/api/status` | Health + summary. |

---

## External services (BYO)

If you'd rather use your own Postgres, set `POSTGRES_URL` in `.env` and
start with the BYO override:

```bash
docker compose -f docker-compose.yml -f docker-compose.byo.yml up -d
```

`docker-compose.byo.yml` scales the bundled `postgres` service to zero
replicas and clears the `aegis` service's `depends_on`, so only the
`aegis` container actually runs.

| Variable | Example |
|---|---|
| `POSTGRES_URL` | `postgresql://user:pass@db.example.com:5432/aegis` |

The app will create the `aegis` database (connecting to the default
`postgres` DB first) and all tables on startup if they don't exist.
The user in the URL therefore needs `CREATEDB` privileges on first
boot, or you can pre-create the DB and grant only that DB.

Persistence is **not required** for the demo to function: every DB
helper catches and logs failures rather than aborting. The scenario
will still run if Postgres is unreachable — it just won't store
history.

---

## Optional HTTPS reverse proxy

Caddy is bundled as an opt-in profile. It auto-provisions Let's
Encrypt certs when `DEMO_HOSTNAME` is a real DNS name pointing at this
host:

```bash
DEMO_HOSTNAME=aegis.example.com docker compose --profile proxy up -d
```

For local testing keep `DEMO_HOSTNAME=localhost` and Caddy will issue
a self-signed cert on `https://localhost:8443`.

---

## Authentication

AEGIS runs **without authentication** by default. The simulation is
self-contained — no real systems are touched and no live geographic
data is transmitted — but the LLM prompts include doctrinal language,
named platforms (Coyote, MADIS, AN/TPS-80 G/ATOR), and a real
geographic anchor (Fort Irwin NTC). For shared deployments put one of
these in front of it:

- **Caddy `basic_auth`** — add a `basic_auth` block to the Caddyfile.
- **oauth2-proxy in front of Caddy** — for SSO-style auth.
- **Cloudflare Tunnel + Access policies** — easiest if you're already
  on Cloudflare.

---

## Architecture (file map)

| File | Purpose |
|---|---|
| `server.py` | Single-file FastAPI app: training, simulation loop, scenario script, ROE engine, auto-engage, LLM calls, REST + WebSocket endpoints, Postgres persistence. |
| `requirements.txt` | FastAPI 0.115, scikit-learn 1.6, asyncpg 0.30, httpx 0.28, websockets 14. |
| `Dockerfile` | `python:3.11-slim`, pip install, uvicorn on 8080. |
| `docker-compose.yml` | `aegis` + bundled `postgres` + opt-in `caddy` proxy. |
| `docker-compose.byo.yml` | Override that disables bundled Postgres. |
| `Caddyfile` | Reverse-proxy config (`{$DEMO_HOSTNAME} → aegis:8080`). |
| `.env.example` | Documented environment template. |
| `templates/index.html` | Dashboard layout (radar, RF strip, airspace map, ML pipeline, advisor, ROE panel, AAR modal). |
| `static/js/app.js` | WebSocket client, UI state, REST calls, advisor, ROE editor. |
| `static/js/radar.js` | Canvas-based radar PPI and RF spectrum strip. |
| `static/css/styles.css` | Cyber-tactical theme. |
| `docs/DEMO-GUIDE.md` | Long-form briefing on the real-world C-UAS context the demo simulates. |

---

## Troubleshooting

- **`OLLAMA_BASE_URL ... required` on `docker compose up`** — the
  compose file uses `:?` guards. Set both `OLLAMA_BASE_URL` and
  `LLM_MODEL` in `.env`. Sanity-check the URL with
  `curl ${OLLAMA_BASE_URL}/models` from the host first.
- **Dashboard loads but never leaves "starting…"** — model training
  runs at the first request after startup (5–8 s). If it sticks longer,
  check `docker compose logs aegis` for scikit-learn errors.
- **All LLM panels show `[AI analysis unavailable — …]`** — the
  endpoint is unreachable or returning a non-200. The HTTP timeout is
  30 s. Common causes: model not pulled, wrong base URL (missing
  `/v1`), Ollama bound to `127.0.0.1` only and the container can't
  reach it via `host.docker.internal`. On Linux without Docker Desktop,
  bind Ollama to `0.0.0.0` or use a LAN IP.
- **`host.docker.internal` doesn't resolve** — the compose file already
  adds `host-gateway`, but very old Docker Engines (< 20.10) don't
  honour it. Upgrade Docker, or use the host's LAN IP in
  `OLLAMA_BASE_URL`.
- **Postgres never goes healthy** — port 5432 is already in use on the
  host. Set `POSTGRES_HOST_PORT` to something free, or stop your local
  Postgres.
- **`could not connect to … demo-postgres:5432` in app logs** — the
  app started before Postgres was ready. The `service_healthy`
  depends-on usually covers this; if it doesn't, `docker compose
  restart aegis`.
- **WebSocket disconnects every minute behind a proxy** — your reverse
  proxy is idling out long-lived connections. Bump idle timeout (Caddy
  defaults are fine; nginx defaults to 60 s and needs
  `proxy_read_timeout 3600;`).
- **Wave 4/5 keep showing "decoys"** — that's the adaptive adversary
  reacting to your kinetic-heavy engagements. Mix in ELECTRONIC and
  COMBINED, or toggle `no_engage_decoy` in the ROE panel.
- **Container restarts in a loop** — almost always a Postgres URL
  issue. Check `docker compose logs aegis` for `asyncpg` errors.

---

## FAQ

**Q: Does it use a GPU?** No. The three sklearn models train and infer
on CPU in milliseconds. The LLM runs wherever you're hosting it — if
that's host-side Ollama on a GPU box, that's where the GPU work
happens.

**Q: How long is one HIVE STORM run?** Roughly 3–4 minutes from START
to AAR — wave spawns total ~135 s plus the time it takes the last
contacts to either reach the FOB or escape.

**Q: Why does the LLM sometimes return `[AI analysis unavailable]`
mid-scenario?** The 30 s HTTP timeout fires when the model is cold or
the host is overloaded. The simulation never blocks on the LLM —
narration is best-effort. Warm the model with one prompt before
starting.

**Q: Can I change the wave script?** Yes — `SEED_ATTACK_WAVES` and the
`run_scenario()` function in `server.py` are the source of truth. Wave
4 and 5 compositions are computed from `engagement_history` at
spawn-time.

**Q: Does anything actually use Fort Irwin coordinates?** Only the
narrative. Drone positions are local Cartesian metres from the FOB
centre; `lat`/`lon` columns in Postgres store `y`/`x` as a placeholder
so the schema looks geographic.

---

## Credits

Built by Andrew Meinecke.

## Components & Licensing

This demo is released under Apache License 2.0. It wraps the following
third-party components, each retaining its own license:

| Component | License | Use in this demo |
|---|---|---|
| [scikit-learn](https://github.com/scikit-learn/scikit-learn) | BSD-3 | RandomForest classifier, GradientBoosting trajectory regressors, DecisionTree threat scorer |
| [NumPy](https://github.com/numpy/numpy) | BSD-3 | Numerical work across the ML pipeline |
| [FastAPI](https://github.com/fastapi/fastapi) | MIT | HTTP + WebSocket server |
| [Uvicorn](https://github.com/encode/uvicorn) | BSD-3 | ASGI server |
| [Jinja2](https://github.com/pallets/jinja) | BSD-3 | Dashboard templating |
| [httpx](https://github.com/encode/httpx) | BSD-3 | Outbound LLM client |
| [asyncpg](https://github.com/MagicStack/asyncpg) | Apache 2.0 | Async Postgres driver |
| [PostgreSQL 16](https://www.postgresql.org/) (bundled `postgres:16-alpine`) | PostgreSQL License | AAR + engagement-history persistence |
| [Caddy](https://github.com/caddyserver/caddy) (optional `--profile proxy`) | Apache 2.0 | HTTPS termination |
| LLM served over OpenAI-compatible HTTP (default: [Ollama](https://github.com/ollama/ollama), MIT) | per chosen model | Tactical narrator, swarm analysis, free-form Q&A, after-action report |

All bundled dependencies are under permissive licenses. The LLM
weights you point AEGIS at carry their own license — accept them on
first use.
