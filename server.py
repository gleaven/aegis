"""AEGIS Counter-UAS — Adaptive Engagement & Guided Intercept System.

FastAPI server with real scikit-learn ML models for drone classification,
trajectory prediction, and threat scoring. WebSocket pushes real-time
drone positions during the HIVE STORM attack scenario. LiteLLM provides
engagement narration, swarm analysis, and after-action reports.

PostgreSQL persistent storage for drones, engagements, attack waves,
sensor readings, threat analysis, and scenario state.
"""

import asyncio
import json
import logging
import math
import os
import random
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import asyncpg
import httpx
import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from sklearn.ensemble import (
    GradientBoostingRegressor,
    RandomForestClassifier,
)
from sklearn.tree import DecisionTreeRegressor
from starlette.requests import Request

# ── Configuration ─────────────────────────────────────────────────

LITELLM_BASE_URL = os.getenv("LITELLM_BASE_URL", "http://demo-litellm:4000")
LITELLM_API_KEY = os.getenv("LITELLM_API_KEY", "sk-demo")
LITELLM_MODEL = os.getenv("LITELLM_MODEL", "gpt-oss:20b")
POSTGRES_URL = os.getenv("POSTGRES_URL", "postgresql://demo:demo_password@demo-postgres:5432/aegis")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s %(message)s",
)
logger = logging.getLogger("aegis")

STATIC_DIR = Path(__file__).parent / "static"
TEMPLATE_DIR = Path(__file__).parent / "templates"

# ── Database ──────────────────────────────────────────────────────

db_pool: asyncpg.Pool | None = None

# ── Drone Type Definitions ────────────────────────────────────────

DRONE_TYPES = [
    "commercial_recon", "fpv_attack", "ew_drone", "decoy", "unknown",
    "fiber_optic", "autonomous",
]
DRONE_TYPE_IDX = {name: i for i, name in enumerate(DRONE_TYPES)}

DRONE_PROFILES = {
    "commercial_recon": {
        "speed": (8, 18),       # m/s — slow loiter for ISR
        "altitude": (120, 200), # m AGL — high altitude surveillance
        "rcs": (0.05, 0.15),   # m² radar cross section
        "rf_sig": (0.6, 0.85), # RF emission — video downlink
        "acoustic": (0.3, 0.5),  # quiet brushless motors
    },
    "fpv_attack": {
        "speed": (30, 55),      # fast dive attack
        "altitude": (2, 25),    # nap-of-earth
        "rcs": (0.01, 0.04),
        "rf_sig": (0.8, 1.0),  # strong FPV video link
        "acoustic": (0.7, 0.95),  # loud high-RPM props
    },
    "ew_drone": {
        "speed": (10, 20),      # slow orbit for sustained jamming
        "altitude": (40, 90),   # mid-altitude — below recon, above FPV
        "rcs": (0.12, 0.25),   # larger — carries jamming payload
        "rf_sig": (0.92, 1.0), # very strong RF (active jamming)
        "acoustic": (0.15, 0.35),  # quiet — stealth approach before jamming
    },
    "decoy": {
        "speed": (5, 18),       # slow, expendable
        "altitude": (60, 170),
        "rcs": (0.25, 0.50),   # deliberately large RCS to mimic bigger aircraft
        "rf_sig": (0.5, 0.75),
        "acoustic": (0.05, 0.2),  # lightweight, minimal motors
    },
    "unknown": {
        "speed": (12, 28),
        "altitude": (35, 80),
        "rcs": (0.06, 0.12),
        "rf_sig": (0.35, 0.55),
        "acoustic": (0.35, 0.55),
    },
    "fiber_optic": {
        "speed": (25, 45),      # fast precision strike (fiber unspools)
        "altitude": (3, 25),    # low altitude like FPV
        "rcs": (0.02, 0.07),
        "rf_sig": (0.0, 0.08), # nearly RF-silent (fiber C2)
        "acoustic": (0.6, 0.85),  # loud — heavy payload + fast
    },
    "autonomous": {
        "speed": (12, 28),      # moderate — AI path planning
        "altitude": (30, 70),   # mid-altitude — above FPV/fiber
        "rcs": (0.01, 0.05),   # small stealth airframe
        "rf_sig": (0.0, 0.05), # no C2 link at all
        "acoustic": (0.2, 0.45),  # quiet — designed for stealth
    },
}

# ── RF Fingerprints ───────────────────────────────────────────────

RF_FINGERPRINTS = {
    "commercial_recon": [
        "DJI Mavic 3 (OcuSync 3.0)",
        "DJI Matrice 300 RTK",
        "Autel EVO II Pro",
        "Skydio 2+ (WiFi 6)",
    ],
    "fpv_attack": [
        'Custom FPV 5" (Betaflight/ELRS)',
        'Custom FPV 7" (INAV/Crossfire)',
        "Modified Cinewhoop (Analog VTX)",
        'Racing Quad 5" (TBS Tracer)',
    ],
    "ew_drone": [
        "Modified DJI M600 (Jammer Payload)",
        "Custom Hex (Broadband EW Suite)",
    ],
    "decoy": [
        "Radar Reflector Quad (Corner Reflectors)",
        "Modified Toy Drone (Enhanced RCS)",
    ],
    "unknown": [
        "Unidentified Platform (No RF Match)",
    ],
    "fiber_optic": [
        "Fiber-Guided FPV (Spool C2, Unknown Origin)",
        "Fiber-Optic Kamikaze (Russian-pattern)",
    ],
    "autonomous": [
        "Visual Nav Drone (Neural Net Guidance)",
        "Autonomous Strike UAS (Onboard AI)",
    ],
}

# ── Engagement Recommendations ────────────────────────────────────

ENGAGEMENT_RECOMMENDATIONS = {
    "commercial_recon": {
        "method": "ELECTRONIC",
        "rationale": "GPS-dependent, susceptible to jamming/spoofing. Slow target — electronic defeat is reliable.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.70, "COMBINED": 0.92},
    },
    "fpv_attack": {
        "method": "KINETIC",
        "rationale": "Too fast for reliable jamming (24s engagement window). Over 50% evade EW in Ukraine. Kinetic intercept required.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.45, "COMBINED": 0.92},
    },
    "ew_drone": {
        "method": "KINETIC",
        "rationale": "Cannot jam a jammer — EW drones are designed to resist electronic attack. Kinetic intercept mandatory.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.30, "COMBINED": 0.88},
    },
    "decoy": {
        "method": "NONE",
        "rationale": "DECOY — do not engage. Wastes limited engagement resources. ML classifier identified radar reflector pattern.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.70, "COMBINED": 0.92},
    },
    "unknown": {
        "method": "COMBINED",
        "rationale": "Unknown type warrants maximum effects. Combined EW + kinetic covers all contingencies.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.60, "COMBINED": 0.92},
    },
    "fiber_optic": {
        "method": "KINETIC",
        "rationale": "Fiber-optic C2 link is unjammable. Electronic warfare ineffective. Physical intercept is the ONLY option.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.0, "COMBINED": 0.85},
    },
    "autonomous": {
        "method": "KINETIC",
        "rationale": "Autonomous visual navigation — no RF link to jam, no GPS to spoof. Kinetic intercept required.",
        "alt_methods": {"KINETIC": 0.85, "ELECTRONIC": 0.15, "COMBINED": 0.86},
    },
}

# ── Cost Constants (C-UAS Economics) ─────────────────────────────
# Realistic cost per drone type and engagement method.

DRONE_COSTS = {
    "commercial_recon": 2500,
    "fpv_attack": 500,
    "ew_drone": 15000,
    "decoy": 150,
    "unknown": 1000,
    "fiber_optic": 3000,
    "autonomous": 25000,
}

ENGAGEMENT_COSTS = {
    "KINETIC": 72000,        # Coyote Block 3+ interceptor
    "ELECTRONIC": 5,         # Directed EW — ~5kW RF for 10s, just generator fuel
    "COMBINED": 72005,       # Interceptor + jammer cycle
}

# ── Per-Launcher Ammunition Configs ──────────────────────────────

LAUNCHER_CONFIGS = {
    "COYOTE-N": {"type": "kinetic", "max_rounds": 6, "reload_time": 45.0, "cost_per_round": 72000},
    "COYOTE-E": {"type": "kinetic", "max_rounds": 6, "reload_time": 45.0, "cost_per_round": 72000},
    "MADIS-01": {"type": "electronic", "max_cycles": 4, "cooldown_time": 12.0, "cost_per_cycle": 5},
    "MADIS-02": {"type": "electronic", "max_cycles": 4, "cooldown_time": 12.0, "cost_per_cycle": 5},
}

# ── Engagement Phase Pipeline ────────────────────────────────────
# Each engagement follows a multi-phase procedure.
# BDA (Battle Damage Assessment) introduces fog-of-war uncertainty.

ENGAGEMENT_PHASES = {
    "KINETIC": [
        {"phase": "TRACK", "duration": 1.5, "fail_chance": 0.05},
        {"phase": "LOCK", "duration": 1.0, "fail_chance": 0.08},
        {"phase": "FIRE", "duration": 0.5, "fail_chance": 0.0},
        {"phase": "INTERCEPT", "duration": 2.0, "fail_chance": 0.0},
        {"phase": "BDA", "duration": 3.0, "fail_chance": 0.0},
    ],
    "ELECTRONIC": [
        {"phase": "SCAN", "duration": 1.0, "fail_chance": 0.03},
        {"phase": "LOCK_FREQ", "duration": 2.0, "fail_chance": 0.10},
        {"phase": "JAM", "duration": 3.0, "fail_chance": 0.0},
        {"phase": "BDA", "duration": 2.5, "fail_chance": 0.0},
    ],
    "COMBINED": [
        {"phase": "TRACK", "duration": 1.5, "fail_chance": 0.05},
        {"phase": "JAM", "duration": 2.0, "fail_chance": 0.05},
        {"phase": "FIRE", "duration": 0.5, "fail_chance": 0.0},
        {"phase": "INTERCEPT", "duration": 2.5, "fail_chance": 0.0},
        {"phase": "BDA", "duration": 3.5, "fail_chance": 0.0},
    ],
}

# ── Operator Stress Weights ──────────────────────────────────────

STRESS_WEIGHTS = {
    "active_threats": 3.0,
    "alert_rate": 2.0,
    "queue_depth": 5.0,
    "recent_misses": 8.0,
    "recent_impacts": 15.0,
}
STRESS_THRESHOLD_DEGRADED = 40
STRESS_THRESHOLD_OVERWHELMED = 70

# ── Blue Force Asset Definitions ──────────────────────────────────
# Real-world C-UAS systems positioned around FOB at Fort Irwin NTC.
# Ground-mobile assets patrol along road waypoints (x/y in meters from FOB).

BLUE_FORCE_DEFS = [
    # AN/TPS-80 G/ATOR — primary ground/air surveillance radar
    {
        "id": "GATOR-01", "type": "radar", "name": "AN/TPS-80 G/ATOR",
        "x": -280, "y": 720, "mobile": False, "status": "ACTIVE",
    },
    # LIDS Coyote Block 3+ batteries — kinetic interceptor launchers
    {
        "id": "COYOTE-N", "type": "coyote_battery", "name": "LIDS North",
        "x": 80, "y": 480, "mobile": False, "status": "READY",
    },
    {
        "id": "COYOTE-E", "type": "coyote_battery", "name": "LIDS East",
        "x": 520, "y": -60, "mobile": False, "status": "READY",
    },
    # MADIS on JLTV — mobile EW jammer + Stinger missile
    # Waypoints follow internal road segments at Fort Irwin NTC
    {
        "id": "MADIS-01", "type": "ew_vehicle", "name": "MADIS-1",
        "x": 600, "y": 300, "mobile": True, "speed": 4.5,
        "waypoints": [
            (600, 300), (750, 50), (650, -350), (400, -550),
            (650, -350), (750, 50),
        ],
        "waypoint_idx": 0, "status": "PATROLLING",
    },
    {
        "id": "MADIS-02", "type": "ew_vehicle", "name": "MADIS-2",
        "x": -550, "y": 250, "mobile": True, "speed": 4.5,
        "waypoints": [
            (-550, 250), (-680, -50), (-600, -380), (-400, -520),
            (-600, -380), (-680, -50),
        ],
        "waypoint_idx": 0, "status": "PATROLLING",
    },
    # Observation Posts — static early warning positions
    {
        "id": "OP-N", "type": "observation_post", "name": "OP North",
        "x": 40, "y": 1400, "mobile": False, "status": "ACTIVE",
    },
    {
        "id": "OP-E", "type": "observation_post", "name": "OP East",
        "x": 1350, "y": -150, "mobile": False, "status": "ACTIVE",
    },
    {
        "id": "OP-SW", "type": "observation_post", "name": "OP Southwest",
        "x": -1100, "y": -900, "mobile": False, "status": "ACTIVE",
    },
    # Counter-UAS patrol drones — airborne ISR orbits
    {
        "id": "CUAV-01", "type": "patrol_uav", "name": "Scout-1",
        "x": 900, "y": 900, "mobile": True, "speed": 14.0, "airborne": True,
        "waypoints": [
            (900, 900), (1300, 0), (900, -900), (0, -1300),
            (-900, -900), (-1300, 0), (-900, 900), (0, 1300),
        ],
        "waypoint_idx": 0, "status": "PATROLLING",
    },
    {
        "id": "CUAV-02", "type": "patrol_uav", "name": "Scout-2",
        "x": -900, "y": -900, "mobile": True, "speed": 14.0, "airborne": True,
        "waypoints": [
            (-900, -900), (-1300, 0), (-900, 900), (0, 1300),
            (900, 900), (1300, 0), (900, -900), (0, -1300),
        ],
        "waypoint_idx": 0, "status": "PATROLLING",
    },
]


# ── FOB Target Structures ────────────────────────────────────────
# Named structures that drones can target.  Each has (x,y) from FOB center,
# a name, and a list of drone types that would prioritize this target.

FOB_TARGETS = [
    {"id": "CP",   "name": "Command Post",       "x": 0,    "y": 0,    "types": ["fpv_attack", "autonomous"]},
    {"id": "COMMS","name": "Comms Tower",         "x": 120,  "y": -80,  "types": ["fpv_attack", "ew_drone"]},
    {"id": "GEN",  "name": "Generator Farm",      "x": -150, "y": 50,   "types": ["fpv_attack", "fiber_optic"]},
    {"id": "MOTOR","name": "Motor Pool",          "x": 200,  "y": 160,  "types": ["fpv_attack", "autonomous"]},
    {"id": "AMMO", "name": "Ammo Supply Point",   "x": -100, "y": -180, "types": ["fpv_attack", "fiber_optic"]},
    {"id": "MED",  "name": "Aid Station",         "x": 60,   "y": 200,  "types": ["autonomous"]},
    {"id": "RADAR","name": "Radar Site",          "x": -280, "y": 720,  "types": ["ew_drone"]},
]

# Drone type → mission objective descriptions
DRONE_MISSIONS = {
    "fpv_attack": "Strike assigned target structure",
    "commercial_recon": "Overfly FOB and exfiltrate ISR data",
    "ew_drone": "Jam radar and communications",
    "decoy": "Saturate air defense sensors",
    "fiber_optic": "Precision strike on critical infrastructure",
    "autonomous": "Autonomous target acquisition and strike",
}


# ── Seed Data Constants ───────────────────────────────────────────

SEED_ATTACK_WAVES = [
    {
        "wave_number": 1,
        "drone_count": 5,
        "status": "PLANNED",
        "description": "5x Commercial Recon — High Altitude Surveillance",
        "direction": "north",
        "drone_types": "commercial_recon",
    },
    {
        "wave_number": 2,
        "drone_count": 8,
        "status": "PLANNED",
        "description": "8x FPV Attack — Low & Fast Approach",
        "direction": "east",
        "drone_types": "fpv_attack",
    },
    {
        "wave_number": 3,
        "drone_count": 4,
        "status": "PLANNED",
        "description": "4x EW Drones — Active Radar Jamming",
        "direction": "southwest",
        "drone_types": "ew_drone",
    },
    {
        "wave_number": 4,
        "drone_count": 8,
        "status": "PLANNED",
        "description": "8x Coordinated Swarm — Multi-Vector Attack",
        "direction": "all",
        "drone_types": "fpv_attack,commercial_recon,decoy,ew_drone",
    },
    {
        "wave_number": 5,
        "drone_count": 4,
        "status": "PLANNED",
        "description": "4x Advanced Threats — Fiber-Optic & Autonomous",
        "direction": "all",
        "drone_types": "fiber_optic,autonomous",
    },
]

# Seed drones representing pre-known intel about expected threats
SEED_DRONES = [
    {"drone_id": "INTEL-RECON-01", "classification": "commercial_recon", "threat_level": "MEDIUM",
     "lat": 34.052, "lon": -118.243, "altitude": 150.0, "speed": 12.0, "heading": 180.0,
     "status": "INTEL", "radar_cross_section": 0.10, "infrared_sig": 0.3, "rf_emissions": 0.85,
     "payload_weight": 0.5},
    {"drone_id": "INTEL-FPV-01", "classification": "fpv_attack", "threat_level": "HIGH",
     "lat": 34.055, "lon": -118.240, "altitude": 15.0, "speed": 40.0, "heading": 225.0,
     "status": "INTEL", "radar_cross_section": 0.03, "infrared_sig": 0.7, "rf_emissions": 0.90,
     "payload_weight": 1.2},
    {"drone_id": "INTEL-FPV-02", "classification": "fpv_attack", "threat_level": "HIGH",
     "lat": 34.058, "lon": -118.237, "altitude": 8.0, "speed": 45.0, "heading": 200.0,
     "status": "INTEL", "radar_cross_section": 0.02, "infrared_sig": 0.8, "rf_emissions": 0.92,
     "payload_weight": 1.5},
    {"drone_id": "INTEL-EW-01", "classification": "ew_drone", "threat_level": "CRITICAL",
     "lat": 34.048, "lon": -118.250, "altitude": 80.0, "speed": 18.0, "heading": 45.0,
     "status": "INTEL", "radar_cross_section": 0.15, "infrared_sig": 0.4, "rf_emissions": 0.98,
     "payload_weight": 2.0},
    {"drone_id": "INTEL-DECOY-01", "classification": "decoy", "threat_level": "LOW",
     "lat": 34.060, "lon": -118.245, "altitude": 120.0, "speed": 10.0, "heading": 270.0,
     "status": "INTEL", "radar_cross_section": 0.30, "infrared_sig": 0.5, "rf_emissions": 0.60,
     "payload_weight": 0.2},
]


# ── PostgreSQL Init ───────────────────────────────────────────────

async def _init_postgres():
    """Create database if needed, create tables, seed data."""
    global db_pool

    # Connect to default 'postgres' DB to create our database
    base_url = POSTGRES_URL.rsplit("/", 1)[0] + "/postgres"
    try:
        conn = await asyncpg.connect(base_url)
        exists = await conn.fetchval(
            "SELECT 1 FROM pg_database WHERE datname = 'aegis'")
        if not exists:
            await conn.execute('CREATE DATABASE aegis')
            logger.info("Created 'aegis' database")
        await conn.close()
    except Exception as e:
        logger.warning("Could not create database: %s", e)

    # Create connection pool
    try:
        db_pool = await asyncpg.create_pool(POSTGRES_URL, min_size=2, max_size=10)
    except Exception as e:
        logger.error("Failed to create DB pool: %s", e)
        return

    async with db_pool.acquire() as conn:
        # Create tables
        await conn.execute("""
            CREATE TABLE IF NOT EXISTS drones (
                id              SERIAL PRIMARY KEY,
                drone_id        TEXT UNIQUE NOT NULL,
                classification  TEXT NOT NULL,
                threat_level    TEXT NOT NULL DEFAULT 'UNKNOWN',
                lat             DOUBLE PRECISION,
                lon             DOUBLE PRECISION,
                altitude        DOUBLE PRECISION,
                speed           DOUBLE PRECISION,
                heading         DOUBLE PRECISION,
                first_detected  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_updated    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                status          TEXT NOT NULL DEFAULT 'TRACKING',
                radar_cross_section  DOUBLE PRECISION,
                infrared_sig    DOUBLE PRECISION,
                rf_emissions    DOUBLE PRECISION,
                payload_weight  DOUBLE PRECISION
            )
        """)

        await conn.execute("""
            CREATE TABLE IF NOT EXISTS engagements (
                id              SERIAL PRIMARY KEY,
                timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                drone_id        TEXT NOT NULL,
                weapon_system   TEXT NOT NULL,
                result          TEXT NOT NULL,
                operator        TEXT NOT NULL DEFAULT 'AEGIS-AUTO',
                engagement_range DOUBLE PRECISION,
                details_json    JSONB
            )
        """)

        await conn.execute("""
            CREATE TABLE IF NOT EXISTS attack_waves (
                id              SERIAL PRIMARY KEY,
                wave_number     INTEGER UNIQUE NOT NULL,
                start_time      TIMESTAMPTZ,
                end_time        TIMESTAMPTZ,
                drone_count     INTEGER NOT NULL DEFAULT 0,
                drones_neutralized INTEGER NOT NULL DEFAULT 0,
                status          TEXT NOT NULL DEFAULT 'PLANNED'
            )
        """)

        await conn.execute("""
            CREATE TABLE IF NOT EXISTS sensor_readings (
                id              SERIAL PRIMARY KEY,
                timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                sensor_type     TEXT NOT NULL,
                drone_id        TEXT,
                reading_json    JSONB
            )
        """)

        await conn.execute("""
            CREATE TABLE IF NOT EXISTS threat_analysis (
                id              SERIAL PRIMARY KEY,
                timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                analysis_type   TEXT NOT NULL,
                content         TEXT NOT NULL,
                model_used      TEXT,
                confidence      DOUBLE PRECISION
            )
        """)

        await conn.execute("""
            CREATE TABLE IF NOT EXISTS scenario_state (
                id              SERIAL PRIMARY KEY,
                scenario_name   TEXT UNIQUE NOT NULL,
                current_wave    INTEGER NOT NULL DEFAULT 0,
                phase           TEXT NOT NULL DEFAULT 'IDLE',
                start_time      TIMESTAMPTZ,
                last_updated    TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        """)

        logger.info("Database tables created/verified")

        # Seed attack waves if empty
        wave_count = await conn.fetchval("SELECT COUNT(*) FROM attack_waves")
        if wave_count == 0:
            logger.info("Seeding attack waves...")
            for w in SEED_ATTACK_WAVES:
                await conn.execute("""
                    INSERT INTO attack_waves (wave_number, drone_count, status)
                    VALUES ($1, $2, $3)
                    ON CONFLICT (wave_number) DO NOTHING
                """, w["wave_number"], w["drone_count"], w["status"])

        # Seed drones if empty
        drone_count = await conn.fetchval("SELECT COUNT(*) FROM drones")
        if drone_count == 0:
            logger.info("Seeding intel drones...")
            for d in SEED_DRONES:
                await conn.execute("""
                    INSERT INTO drones (drone_id, classification, threat_level,
                        lat, lon, altitude, speed, heading, status,
                        radar_cross_section, infrared_sig, rf_emissions, payload_weight)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                    ON CONFLICT (drone_id) DO NOTHING
                """, d["drone_id"], d["classification"], d["threat_level"],
                    d["lat"], d["lon"], d["altitude"], d["speed"], d["heading"],
                    d["status"], d["radar_cross_section"], d["infrared_sig"],
                    d["rf_emissions"], d["payload_weight"])

        # Seed scenario state if empty
        scenario_count = await conn.fetchval("SELECT COUNT(*) FROM scenario_state")
        if scenario_count == 0:
            await conn.execute("""
                INSERT INTO scenario_state (scenario_name, current_wave, phase)
                VALUES ('HIVE STORM', 0, 'IDLE')
                ON CONFLICT (scenario_name) DO NOTHING
            """)

    logger.info("PostgreSQL initialized — pool ready (min=2, max=10)")


# ── DB Helper Functions ───────────────────────────────────────────

async def db_save_drone(drone: dict):
    """Persist a drone to the database."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO drones (drone_id, classification, threat_level,
                    lat, lon, altitude, speed, heading, status,
                    radar_cross_section, infrared_sig, rf_emissions, payload_weight)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                ON CONFLICT (drone_id) DO UPDATE SET
                    classification = EXCLUDED.classification,
                    threat_level = EXCLUDED.threat_level,
                    lat = EXCLUDED.lat,
                    lon = EXCLUDED.lon,
                    altitude = EXCLUDED.altitude,
                    speed = EXCLUDED.speed,
                    heading = EXCLUDED.heading,
                    status = EXCLUDED.status,
                    radar_cross_section = EXCLUDED.radar_cross_section,
                    infrared_sig = EXCLUDED.infrared_sig,
                    rf_emissions = EXCLUDED.rf_emissions,
                    payload_weight = EXCLUDED.payload_weight,
                    last_updated = NOW()
            """, drone["id"], drone["classified_type"],
                _threat_level(drone["threat_score"]),
                float(drone["y"]), float(drone["x"]),  # y=lat, x=lon approximation
                drone["altitude"],
                math.sqrt(drone["vx"] ** 2 + drone["vy"] ** 2),
                math.degrees(math.atan2(drone["vy"], drone["vx"])) % 360,
                drone["status"],
                drone.get("rcs", 0.0),
                drone.get("acoustic", 0.0),
                drone.get("rf_sig", 0.0),
                0.0)  # payload_weight unknown at runtime
    except Exception as e:
        logger.warning("db_save_drone failed: %s", e)


async def db_update_drone_status(drone_id: str, status: str):
    """Update drone status in the database."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            await conn.execute("""
                UPDATE drones SET status = $1, last_updated = NOW()
                WHERE drone_id = $2
            """, status, drone_id)
    except Exception as e:
        logger.warning("db_update_drone_status failed: %s", e)


async def db_log_engagement(drone_id: str, weapon_system: str, result: str,
                            engagement_range: float, details: dict | None = None):
    """Log an engagement result to the database."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO engagements (drone_id, weapon_system, result,
                    engagement_range, details_json)
                VALUES ($1, $2, $3, $4, $5)
            """, drone_id, weapon_system, result, engagement_range,
                json.dumps(details) if details else None)
    except Exception as e:
        logger.warning("db_log_engagement failed: %s", e)


async def db_update_wave(wave_number: int, status: str,
                         start_time: datetime | None = None,
                         drones_neutralized: int | None = None):
    """Update attack wave status."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            if start_time and status == "ACTIVE":
                await conn.execute("""
                    UPDATE attack_waves SET status = $1, start_time = $2
                    WHERE wave_number = $3
                """, status, start_time, wave_number)
            elif drones_neutralized is not None:
                await conn.execute("""
                    UPDATE attack_waves SET status = $1, drones_neutralized = $2,
                        end_time = NOW()
                    WHERE wave_number = $3
                """, status, drones_neutralized, wave_number)
            else:
                await conn.execute("""
                    UPDATE attack_waves SET status = $1 WHERE wave_number = $2
                """, status, wave_number)
    except Exception as e:
        logger.warning("db_update_wave failed: %s", e)


async def db_save_sensor_reading(sensor_type: str, drone_id: str | None,
                                 reading: dict):
    """Log a sensor reading to the database."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO sensor_readings (sensor_type, drone_id, reading_json)
                VALUES ($1, $2, $3)
            """, sensor_type, drone_id, json.dumps(reading))
    except Exception as e:
        logger.warning("db_save_sensor_reading failed: %s", e)


async def db_save_threat_analysis(analysis_type: str, content: str,
                                  model_used: str | None = None,
                                  confidence: float | None = None):
    """Save a threat analysis result to the database."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO threat_analysis (analysis_type, content, model_used, confidence)
                VALUES ($1, $2, $3, $4)
            """, analysis_type, content, model_used, confidence)
    except Exception as e:
        logger.warning("db_save_threat_analysis failed: %s", e)


async def db_update_scenario_state(wave: int, phase: str,
                                   start_time: datetime | None = None):
    """Update scenario state in the database."""
    if not db_pool:
        return
    try:
        async with db_pool.acquire() as conn:
            if start_time:
                await conn.execute("""
                    UPDATE scenario_state
                    SET current_wave = $1, phase = $2, start_time = $3, last_updated = NOW()
                    WHERE scenario_name = 'HIVE STORM'
                """, wave, phase, start_time)
            else:
                await conn.execute("""
                    UPDATE scenario_state
                    SET current_wave = $1, phase = $2, last_updated = NOW()
                    WHERE scenario_name = 'HIVE STORM'
                """, wave, phase)
    except Exception as e:
        logger.warning("db_update_scenario_state failed: %s", e)


def _threat_level(score: float) -> str:
    """Convert numeric threat score to categorical level."""
    if score >= 75:
        return "CRITICAL"
    elif score >= 50:
        return "HIGH"
    elif score >= 25:
        return "MEDIUM"
    return "LOW"


# ── Periodic DB Persistence ──────────────────────────────────────

_persist_counter = 0


async def persist_drone_positions():
    """Batch-persist active drone positions to DB every N ticks."""
    global _persist_counter
    _persist_counter += 1
    if _persist_counter % 10 != 0:  # every 5 seconds (10 ticks * 0.5s)
        return
    if not db_pool or not active_drones:
        return
    try:
        async with db_pool.acquire() as conn:
            for drone_id, d in active_drones.items():
                if d["status"] in ("TRACKING", "ENGAGED"):
                    await conn.execute("""
                        UPDATE drones SET
                            lat = $1, lon = $2, altitude = $3,
                            speed = $4, heading = $5, status = $6,
                            last_updated = NOW()
                        WHERE drone_id = $7
                    """, float(d["y"]), float(d["x"]), d["altitude"],
                        math.sqrt(d["vx"] ** 2 + d["vy"] ** 2),
                        math.degrees(math.atan2(d["vy"], d["vx"])) % 360,
                        d["status"], drone_id)
    except Exception as e:
        logger.warning("persist_drone_positions failed: %s", e)


# ── ML Models ─────────────────────────────────────────────────────

classifier: RandomForestClassifier | None = None
trajectory_model_x: GradientBoostingRegressor | None = None
trajectory_model_y: GradientBoostingRegressor | None = None
threat_scorer: DecisionTreeRegressor | None = None


def _gen_features(drone_type: str, n: int) -> np.ndarray:
    """Generate synthetic sensor features for a drone type."""
    profile = DRONE_PROFILES[drone_type]
    data = np.zeros((n, 5))
    for i in range(n):
        data[i, 0] = random.uniform(*profile["speed"])
        data[i, 1] = random.uniform(*profile["altitude"])
        data[i, 2] = random.uniform(*profile["rcs"])
        data[i, 3] = random.uniform(*profile["rf_sig"])
        data[i, 4] = random.uniform(*profile["acoustic"])
    return data


def train_classifier() -> RandomForestClassifier:
    """Train RandomForest on synthetic drone sensor features."""
    logger.info("Training drone classifier (RandomForestClassifier)...")
    samples_per_class = 500
    X_parts, y_parts = [], []
    for dtype in DRONE_TYPES:
        X_parts.append(_gen_features(dtype, samples_per_class))
        y_parts.append(np.full(samples_per_class, DRONE_TYPE_IDX[dtype]))
    X = np.vstack(X_parts)
    y = np.concatenate(y_parts)
    # Shuffle
    idx = np.arange(len(y))
    np.random.shuffle(idx)
    X, y = X[idx], y[idx]
    clf = RandomForestClassifier(
        n_estimators=150,
        max_depth=15,
        random_state=42,
        n_jobs=-1,
    )
    clf.fit(X, y)
    # Quick accuracy check
    acc = clf.score(X, y)
    logger.info("Classifier trained — training accuracy: %.3f (%d classes, %d samples)",
                acc, len(DRONE_TYPES), len(y))
    return clf


def train_trajectory_models():
    """Train GradientBoosting regressors for trajectory prediction.

    Features are RELATIVE positions (normalized to first position in the
    window = origin) so the model learns motion patterns independent of
    absolute map coordinates.  Targets are the per-step delta (dx, dy).
    """
    logger.info("Training trajectory prediction models (GBR)...")
    n_samples = 5000
    X = np.zeros((n_samples, 10))  # 5 relative positions x 2 coords
    y_dx = np.zeros(n_samples)
    y_dy = np.zeros(n_samples)

    for i in range(n_samples):
        # Realistic C-UAS velocities: 5-60 m/s with curvature for evasion
        speed = random.uniform(5, 60)
        angle = random.uniform(0, 2 * math.pi)
        vx = math.cos(angle) * speed
        vy = math.sin(angle) * speed
        curve_x = random.gauss(0, 3)
        curve_y = random.gauss(0, 3)

        # Generate 6-step trajectory at any absolute position (we normalize)
        x0, y0 = random.uniform(-3000, 3000), random.uniform(-3000, 3000)
        positions = []
        for t in range(6):
            positions.append((x0 + vx * t + curve_x * t * t * 0.3,
                              y0 + vy * t + curve_y * t * t * 0.3))

        # Normalize: subtract first position so features are relative
        ref_x, ref_y = positions[0]
        for j in range(5):
            X[i, j * 2] = positions[j][0] - ref_x + random.gauss(0, 0.5)
            X[i, j * 2 + 1] = positions[j][1] - ref_y + random.gauss(0, 0.5)
        y_dx[i] = positions[5][0] - positions[4][0]
        y_dy[i] = positions[5][1] - positions[4][1]

    model_x = GradientBoostingRegressor(
        n_estimators=80, max_depth=5, learning_rate=0.1, random_state=42
    )
    model_y = GradientBoostingRegressor(
        n_estimators=80, max_depth=5, learning_rate=0.1, random_state=42
    )
    model_x.fit(X, y_dx)
    model_y.fit(X, y_dy)
    logger.info("Trajectory models trained.")
    return model_x, model_y


def train_threat_scorer() -> DecisionTreeRegressor:
    """Train a decision tree that maps features to a 0-100 threat score."""
    logger.info("Training threat scoring model (DecisionTree)...")
    n = 2000
    X = np.zeros((n, 4))
    y = np.zeros(n)
    for i in range(n):
        confidence = random.uniform(0.3, 1.0)
        proximity = random.uniform(50, 3000)
        speed = random.uniform(2, 60)
        heading_toward = random.uniform(0, 1)

        prox_score = max(0, 100 - (proximity / 30))
        speed_score = min(speed / 60 * 40, 40)
        heading_score = heading_toward * 25
        conf_score = confidence * 15
        score = min(100, max(0, prox_score + speed_score + heading_score + conf_score
                             + random.gauss(0, 5)))

        X[i] = [confidence, proximity, speed, heading_toward]
        y[i] = score

    model = DecisionTreeRegressor(max_depth=10, random_state=42)
    model.fit(X, y)
    logger.info("Threat scorer trained.")
    return model


# ── Scenario Simulation ──────────────────────────────────────────

BASE_X, BASE_Y = 0.0, 0.0
DETECTION_RANGE = 3000  # meters
TRACKING_RANGE = 2000
ENGAGEMENT_RANGE = 1200
KILL_RANGE = 600
ACOUSTIC_RANGE = 1000  # acoustic sensors max range

# Active drones in simulation
active_drones: dict[str, dict] = {}
engaged_drones: dict[str, dict] = {}
kill_log: list[dict] = []
detection_log: list[dict] = []
damaged_targets: set[str] = set()
scenario_active = False
scenario_start_time: float = 0
scenario_wave: int = 0
ws_clients: set[WebSocket] = set()

# Sensor health
sensor_health = {
    "radar": {"status": "ONLINE", "strength": 100},
    "rf": {"status": "ONLINE", "strength": 100},
    "optical": {"status": "ONLINE", "strength": 100},
    "acoustic": {"status": "ONLINE", "strength": 100},
}

# Defense readiness
defense_status = "NORMAL"

# Engagement resources (finite)
engagement_resources = {
    "interceptors": 12,
    "jammer_cycles": 8,
    "combined_salvos": 4,
}
INITIAL_RESOURCES = dict(engagement_resources)

# Track acoustic detections already broadcast
_acoustic_detected: set[str] = set()

# Blue force asset runtime state
blue_force_state: dict[str, dict] = {}

# Per-launcher ammunition state
launcher_state: dict[str, dict] = {}

# Cost tracking
cost_tracker: dict[str, Any] = {
    "defender_total": 0,
    "attacker_total": 0,
    "exchange_ratio": 0.0,
    "engagements": [],
}

# Operator stress
operator_stress: dict[str, Any] = {
    "level": 0.0,
    "alert_timestamps": [],
    "active_threats": 0,
    "alert_rate_60s": 0.0,
    "queue_depth": 0,
    "recent_misses_5m": 0,
    "recent_impacts": 0,
}

# Engagement history (for adaptive adversary)
engagement_history: dict[str, int] = {
    "kinetic_count": 0,
    "electronic_count": 0,
    "combined_count": 0,
    "kinetic_kills": 0,
    "electronic_kills": 0,
    "combined_kills": 0,
    "decoys_engaged": 0,
    "fiber_optic_missed": 0,
}

# Rules of Engagement (ROE)
roe_config: dict[str, Any] = {
    "min_confidence": 0.0,          # Don't engage below this (0-1)
    "min_threat_score": 0,          # Don't engage below this (0-100)
    "no_engage_decoy": True,        # Skip identified decoys
    "kinetic_tti_threshold": 15,    # Force kinetic when TTI < N seconds
    "electronic_only_recon": False, # Use electronic-only for recon drones
    "conserve_last_salvo": False,   # Keep 1 interceptor/jammer in reserve
}

# AI Auto-Engage
auto_engage_enabled = False
_auto_engage_last: float = 0.0
AUTO_ENGAGE_COOLDOWN = 2.5  # seconds between auto-engagements


def _get_sensor_degradation() -> float:
    """Return 0-1 factor representing average sensor degradation.
    1.0 = fully degraded, 0.0 = all sensors nominal."""
    avg = (sensor_health["radar"]["strength"] + sensor_health["rf"]["strength"]) / 2
    return 1.0 - (avg / 100.0)


def _heading_toward_base(x: float, y: float, vx: float, vy: float) -> float:
    """Return 0-1 indicating how directly the drone heads toward base."""
    dist = math.sqrt(x * x + y * y)
    if dist < 1:
        return 1.0
    to_base_x, to_base_y = -x / dist, -y / dist
    speed = math.sqrt(vx * vx + vy * vy)
    if speed < 0.1:
        return 0.5
    vel_x, vel_y = vx / speed, vy / speed
    dot = to_base_x * vel_x + to_base_y * vel_y
    return max(0, (dot + 1) / 2)


# ── ML Inference Metrics ─────────────────────────────────────────

ml_metrics = {
    "classify": {"count": 0, "total_ms": 0.0, "last_ms": 0.0},
    "trajectory": {"count": 0, "total_ms": 0.0, "last_ms": 0.0},
    "threat_score": {"count": 0, "total_ms": 0.0, "last_ms": 0.0},
    "start_time": 0.0,
}

FEATURE_NAMES = ["speed", "altitude", "rcs", "rf_emissions", "acoustic_sig"]


def classify_drone(features: list[float], degraded: bool = False) -> tuple[str, float, dict]:
    """Classify a drone using the trained RandomForest.

    Returns (type, confidence, extras) where extras includes timing,
    feature importance, and per-class probabilities.
    """
    feat = list(features)

    if degraded:
        degradation = _get_sensor_degradation()
        if degradation > 0:
            feat[2] += random.gauss(0, degradation * 0.03)
            feat[3] += random.gauss(0, degradation * 0.08)
            feat[4] += random.gauss(0, degradation * 0.03)
            feat[0] += random.gauss(0, degradation * 1.5)
            feat[1] += random.gauss(0, degradation * 5)

    # Operator stress degrades classification accuracy
    if operator_stress["level"] > STRESS_THRESHOLD_DEGRADED:
        stress_factor = (operator_stress["level"] - STRESS_THRESHOLD_DEGRADED) / 60.0
        feat[0] += random.gauss(0, stress_factor * 2)
        feat[1] += random.gauss(0, stress_factor * 8)
        feat[3] += random.gauss(0, stress_factor * 0.06)

    X = np.array([feat])
    t0 = time.perf_counter()
    pred = classifier.predict(X)[0]
    proba = classifier.predict_proba(X)[0]
    elapsed_ms = (time.perf_counter() - t0) * 1000

    ml_metrics["classify"]["count"] += 1
    ml_metrics["classify"]["total_ms"] += elapsed_ms
    ml_metrics["classify"]["last_ms"] = elapsed_ms

    confidence = float(proba[pred])

    # Feature importance from the trained RandomForest
    importances = classifier.feature_importances_

    # Per-class probabilities
    class_probs = {DRONE_TYPES[i]: round(float(proba[i]), 3) for i in range(len(proba)) if proba[i] > 0.01}

    # Map feature importances to sensor modalities
    feature_to_sensor = {
        "speed": "radar",       # Doppler velocity measurement
        "altitude": "radar",    # 3D tracking / altimetry
        "rcs": "radar",         # Radar cross-section
        "rf_emissions": "rf",   # Passive SIGINT
        "acoustic_sig": "acoustic",  # Microphone array
    }
    sensor_totals = {"radar": 0.0, "rf": 0.0, "optical": 0.05, "acoustic": 0.0}
    for i, fname in enumerate(FEATURE_NAMES):
        sensor = feature_to_sensor.get(fname)
        if sensor:
            sensor_totals[sensor] += float(importances[i])
    sensor_sum = sum(sensor_totals.values())
    sensor_contributions = {k: round(v / sensor_sum, 3) if sensor_sum > 0 else 0.0
                            for k, v in sensor_totals.items()}

    extras = {
        "classify_ms": round(elapsed_ms, 2),
        "feature_importance": {FEATURE_NAMES[i]: round(float(importances[i]), 3) for i in range(len(importances))},
        "class_probabilities": class_probs,
        "sensor_contributions": sensor_contributions,
    }

    return DRONE_TYPES[pred], confidence, extras


def predict_trajectory(positions: list[tuple[float, float]],
                       ml_steps: int = 5, total_steps: int = 30) -> list[tuple[float, float]]:
    """Predict future positions using trained GBR models + velocity extension.

    Uses ML auto-regression for the first ``ml_steps`` (near-term curvature
    prediction), then extends linearly using the average velocity from the
    last several actual positions to reach ``total_steps``.  This avoids
    auto-regressive divergence while keeping the ML contribution real.
    """
    if len(positions) < 5:
        while len(positions) < 5:
            positions = [positions[0]] + positions

    window = positions[-5:]
    ref_x, ref_y = window[0]

    # Build normalized feature vector (relative to reference)
    feat = []
    for px, py in window:
        feat.extend([px - ref_x, py - ref_y])

    t0 = time.perf_counter()
    predictions = []
    current_feat = list(feat)
    last_x, last_y = positions[-1]

    # Phase 1: ML auto-regressive prediction (near-term)
    for _ in range(ml_steps):
        Xc = np.array([current_feat])
        dx = float(trajectory_model_x.predict(Xc)[0])
        dy = float(trajectory_model_y.predict(Xc)[0])
        next_x = last_x + dx
        next_y = last_y + dy
        predictions.append((next_x, next_y))
        current_feat = current_feat[2:] + [next_x - ref_x, next_y - ref_y]
        last_x, last_y = next_x, next_y

    # Phase 2: Velocity-based extension (linear from observed motion)
    n_vel = min(len(positions), 8)
    avg_vx = (positions[-1][0] - positions[-n_vel][0]) / max(n_vel - 1, 1)
    avg_vy = (positions[-1][1] - positions[-n_vel][1]) / max(n_vel - 1, 1)

    for _ in range(total_steps - ml_steps):
        next_x = last_x + avg_vx
        next_y = last_y + avg_vy
        predictions.append((next_x, next_y))
        last_x, last_y = next_x, next_y

    elapsed_ms = (time.perf_counter() - t0) * 1000
    ml_metrics["trajectory"]["count"] += 1
    ml_metrics["trajectory"]["total_ms"] += elapsed_ms
    ml_metrics["trajectory"]["last_ms"] = elapsed_ms

    return predictions


def score_threat(drone: dict) -> tuple[float, list[str]]:
    """Score threat 0-100 using trained decision tree.

    Returns (score, drivers) where drivers is a list of human-readable
    strings explaining the dominant threat factors.
    """
    dist = math.sqrt(drone["x"] ** 2 + drone["y"] ** 2)
    heading = _heading_toward_base(drone["x"], drone["y"], drone["vx"], drone["vy"])
    speed = math.sqrt(drone["vx"] ** 2 + drone["vy"] ** 2)
    features = [drone.get("confidence", 0.5), dist, speed, heading]
    X = np.array([features])

    t0 = time.perf_counter()
    score = float(threat_scorer.predict(X)[0])
    elapsed_ms = (time.perf_counter() - t0) * 1000

    ml_metrics["threat_score"]["count"] += 1
    ml_metrics["threat_score"]["total_ms"] += elapsed_ms
    ml_metrics["threat_score"]["last_ms"] = elapsed_ms

    score = max(0, min(100, score))

    # Operator stress introduces threat score jitter
    if operator_stress["level"] > STRESS_THRESHOLD_OVERWHELMED:
        stress_jitter = (operator_stress["level"] - STRESS_THRESHOLD_OVERWHELMED) / 30.0
        score += random.gauss(0, stress_jitter * 10)
        score = max(0, min(100, score))

    if drone.get("classified_type") == "decoy":
        score *= 0.3

    # Derive human-readable threat drivers
    drivers = []
    if dist < 800:
        drivers.append("CLOSE RANGE")
    elif dist < 1500:
        drivers.append("MED RANGE")
    if speed > 35:
        drivers.append("HIGH SPEED")
    elif speed > 20:
        drivers.append("FAST")
    if heading > 0.8:
        drivers.append("DIRECT APPROACH")
    elif heading > 0.5:
        drivers.append("INBOUND")
    if drone.get("confidence", 0) > 0.85:
        drivers.append("HIGH CONFIDENCE")
    tti = dist / speed if speed > 0.5 else 9999
    if tti < 15:
        drivers.append(f"TTI {tti:.0f}s")
    if drone.get("classified_type") == "decoy":
        drivers.append("DECOY")
    if drone.get("evasive"):
        drivers.append("EVASIVE")

    return score, drivers


def _get_ml_metrics_snapshot() -> dict:
    """Return current ML inference metrics for the frontend."""
    elapsed = time.time() - ml_metrics["start_time"] if ml_metrics["start_time"] > 0 else 1
    total_inferences = (ml_metrics["classify"]["count"]
                        + ml_metrics["trajectory"]["count"]
                        + ml_metrics["threat_score"]["count"])
    throughput = total_inferences / elapsed if elapsed > 0.1 else 0

    def _avg(m):
        return round(m["total_ms"] / m["count"], 2) if m["count"] > 0 else 0

    return {
        "models_active": 4,  # classifier, traj_x, traj_y, threat_scorer
        "total_inferences": total_inferences,
        "throughput_per_sec": round(throughput, 1),
        "classify": {
            "count": ml_metrics["classify"]["count"],
            "avg_ms": _avg(ml_metrics["classify"]),
            "last_ms": round(ml_metrics["classify"]["last_ms"], 2),
        },
        "trajectory": {
            "count": ml_metrics["trajectory"]["count"],
            "avg_ms": _avg(ml_metrics["trajectory"]),
            "last_ms": round(ml_metrics["trajectory"]["last_ms"], 2),
        },
        "threat_score": {
            "count": ml_metrics["threat_score"]["count"],
            "avg_ms": _avg(ml_metrics["threat_score"]),
            "last_ms": round(ml_metrics["threat_score"]["last_ms"], 2),
        },
    }


def get_engagement_recommendation(drone: dict) -> dict:
    """Return recommended engagement method, rationale, and success estimates."""
    dtype = drone.get("classified_type", "unknown")
    rec = ENGAGEMENT_RECOMMENDATIONS.get(dtype, ENGAGEMENT_RECOMMENDATIONS["unknown"])

    # Adjust success estimates for sensor degradation and evasiveness
    degradation = _get_sensor_degradation()
    evasive = drone.get("evasive", False)

    success_estimates = {}
    for method, base_rate in rec["alt_methods"].items():
        rate = base_rate

        # EW degrades engagement success
        if method == "KINETIC":
            rate *= (1.0 - degradation * 0.3)  # radar degradation hurts tracking
        elif method == "ELECTRONIC":
            rf_health = sensor_health["rf"]["strength"] / 100.0
            rate *= rf_health  # RF jamming less effective when our own RF is degraded
        elif method == "COMBINED":
            rate *= (1.0 - degradation * 0.15)

        # Evasive drones harder to hit
        if evasive:
            rate -= 0.15

        # Special rules for fiber_optic and autonomous
        if dtype == "fiber_optic" and method == "ELECTRONIC":
            rate = 0.0  # fiber-optic C2 is unjammable
        elif dtype == "autonomous" and method == "ELECTRONIC":
            rate = max(rate, 0.15)  # minimal chance from broad-spectrum

        success_estimates[method] = round(max(0, min(1.0, rate)), 2)

    # Check resource availability (per-launcher if available, else global)
    available = {}
    if launcher_state:
        kinetic_avail = any(ls["status"] == "READY" and ls.get("rounds", 0) > 0
                            for lid, ls in launcher_state.items()
                            if LAUNCHER_CONFIGS[lid]["type"] == "kinetic")
        ew_avail = any(ls["status"] == "READY" and ls.get("cycles", 0) > 0
                       for lid, ls in launcher_state.items()
                       if LAUNCHER_CONFIGS[lid]["type"] == "electronic")
        available["KINETIC"] = kinetic_avail
        available["ELECTRONIC"] = ew_avail
        available["COMBINED"] = kinetic_avail and ew_avail
    else:
        available["KINETIC"] = engagement_resources["interceptors"] > 0
        available["ELECTRONIC"] = engagement_resources["jammer_cycles"] > 0
        available["COMBINED"] = (engagement_resources["interceptors"] > 0
                                  and engagement_resources["jammer_cycles"] > 0
                                  and engagement_resources["combined_salvos"] > 0)

    return {
        "recommended": rec["method"],
        "rationale": rec["rationale"],
        "success_estimates": success_estimates,
        "available": available,
        "resources": dict(engagement_resources),
    }


def _assign_target(drone_type: str) -> dict:
    """Assign a FOB target structure based on drone type."""
    # Find targets that match this drone type
    matching = [t for t in FOB_TARGETS if drone_type in t["types"]]
    if matching:
        return random.choice(matching)
    # Recon / decoy / EW without specific target → FOB center
    return {"id": "FOB", "name": "FOB Center", "x": 0, "y": 0, "types": []}


def _spawn_drone(
    drone_type: str,
    angle_deg: float,
    distance: float,
    speed: float,
    altitude: float,
    evasive: bool = False,
) -> dict:
    """Create a new drone at a given angle/distance from base."""
    angle_rad = math.radians(angle_deg)
    x = math.cos(angle_rad) * distance
    y = math.sin(angle_rad) * distance

    # Assign a specific target structure
    target = _assign_target(drone_type)
    tx, ty = target["x"], target["y"]

    spread = random.uniform(-0.2, 0.2)
    target_angle = math.atan2(ty - y, tx - x) + spread
    vx = math.cos(target_angle) * speed
    vy = math.sin(target_angle) * speed

    profile = DRONE_PROFILES[drone_type]
    features = [
        speed + random.gauss(0, 1),
        altitude + random.gauss(0, 3),
        random.uniform(*profile["rcs"]),
        random.uniform(*profile["rf_sig"]),
        random.uniform(*profile["acoustic"]),
    ]

    # EW effects degrade classification at spawn time too
    degraded = _get_sensor_degradation() > 0.1
    classified_type, confidence, classify_extras = classify_drone(features, degraded=degraded)

    # RF fingerprint assignment
    fingerprints = RF_FINGERPRINTS.get(drone_type, ["Unknown Platform"])
    rf_fingerprint = random.choice(fingerprints)
    # Fingerprint match confidence (higher for strong RF emitters)
    rf_match_pct = random.uniform(60, 95) if profile["rf_sig"][1] > 0.3 else random.uniform(20, 50)

    drone_id = f"UAS-{uuid.uuid4().hex[:6].upper()}"
    drone = {
        "id": drone_id,
        "true_type": drone_type,
        "classified_type": classified_type,
        "confidence": confidence,
        "classify_extras": classify_extras,
        "x": x,
        "y": y,
        "vx": vx,
        "vy": vy,
        "altitude": altitude,
        "speed": speed,
        "rcs": features[2],
        "rf_sig": features[3],
        "acoustic": features[4],
        "evasive": evasive,
        "threat_score": 0,
        "threat_drivers": [],
        "status": "TRACKING",
        "positions": [(x, y)],
        "predicted_path": [],
        "spawn_time": time.time(),
        "wave": scenario_wave,
        "features": features,
        "rf_fingerprint": rf_fingerprint,
        "rf_match_pct": round(rf_match_pct),
        "acoustic_detected": False,
        "target_id": target["id"],
        "target_name": target["name"],
        "target_x": tx,
        "target_y": ty,
        "spawn_x": x,
        "spawn_y": y,
        "mission": DRONE_MISSIONS.get(drone_type, "Unknown mission"),
        "mission_complete": False,
    }
    drone["threat_score"], drone["threat_drivers"] = score_threat(drone)
    return drone


async def run_scenario():
    """Run the HIVE STORM scenario with 5 waves of drones."""
    global scenario_active, scenario_start_time, scenario_wave
    global defense_status, sensor_health, active_drones

    scenario_active = True
    scenario_start_time = time.time()
    scenario_wave = 0
    active_drones.clear()
    engaged_drones.clear()
    kill_log.clear()
    detection_log.clear()
    _acoustic_detected.clear()
    # Reset ML metrics
    ml_metrics["start_time"] = scenario_start_time
    for k in ("classify", "trajectory", "threat_score"):
        ml_metrics[k] = {"count": 0, "total_ms": 0.0, "last_ms": 0.0}
    defense_status = "NORMAL"
    sensor_health = {
        "radar": {"status": "ONLINE", "strength": 100},
        "rf": {"status": "ONLINE", "strength": 100},
        "optical": {"status": "ONLINE", "strength": 100},
        "acoustic": {"status": "ONLINE", "strength": 100},
    }
    # Reset resources
    engagement_resources.update(INITIAL_RESOURCES)

    # Initialize blue force assets
    blue_force_state.clear()
    for bf_def in BLUE_FORCE_DEFS:
        blue_force_state[bf_def["id"]] = dict(bf_def)
        if "waypoints" in bf_def:
            blue_force_state[bf_def["id"]]["waypoints"] = list(bf_def["waypoints"])

    # Initialize per-launcher ammunition
    launcher_state.clear()
    for lid, cfg in LAUNCHER_CONFIGS.items():
        if cfg["type"] == "kinetic":
            launcher_state[lid] = {
                "rounds": cfg["max_rounds"], "status": "READY",
                "reload_remaining": 0, "reload_time": cfg["reload_time"],
                "kills": 0, "rounds_fired": 0,
            }
        else:
            launcher_state[lid] = {
                "cycles": cfg["max_cycles"], "status": "READY",
                "reload_remaining": 0, "reload_time": cfg["cooldown_time"],
                "kills": 0, "cycles_used": 0,
            }

    # Initialize cost tracker
    cost_tracker.update({
        "defender_total": 0, "attacker_total": 0,
        "exchange_ratio": 0.0, "engagements": [],
    })

    # Initialize operator stress
    operator_stress.update({
        "level": 0.0, "alert_timestamps": [],
        "active_threats": 0, "alert_rate_60s": 0.0,
        "queue_depth": 0, "recent_misses_5m": 0, "recent_impacts": 0,
    })

    # Initialize engagement history (for adaptive adversary)
    engagement_history.update({
        "kinetic_count": 0, "electronic_count": 0, "combined_count": 0,
        "kinetic_kills": 0, "electronic_kills": 0, "combined_kills": 0,
        "decoys_engaged": 0, "fiber_optic_missed": 0,
    })

    logger.info("HIVE STORM scenario initiated")

    await db_update_scenario_state(0, "ACTIVE",
                                   datetime.now(timezone.utc))

    # Wave 1 (t+0): 5 recon drones, high altitude, slow — from north
    scenario_wave = 1
    defense_status = "ELEVATED"
    await db_update_wave(1, "ACTIVE", datetime.now(timezone.utc))
    await db_update_scenario_state(1, "WAVE_1")
    await broadcast({"type": "wave", "wave": 1, "description": "5x Commercial Recon — High Altitude Surveillance",
                     "defense_status": defense_status})
    for i in range(5):
        angle = random.uniform(340, 380) % 360
        d = _spawn_drone("commercial_recon", angle, DETECTION_RANGE + 200,
                         speed=random.uniform(10, 16), altitude=random.uniform(100, 180))
        active_drones[d["id"]] = d
        detection_log.append({"time": time.time(), "id": d["id"], "type": d["classified_type"],
                              "confidence": d["confidence"], "wave": 1})
        operator_stress["alert_timestamps"].append(time.time())
        await broadcast({"type": "detection", "drone": _drone_state(d)})
        await db_save_drone(d)
        await db_save_sensor_reading("RADAR", d["id"], {
            "rcs": d["rcs"], "rf_sig": d["rf_sig"],
            "classification": d["classified_type"],
            "confidence": d["confidence"],
        })
        await asyncio.sleep(random.uniform(0.3, 0.8))

    await asyncio.sleep(25)

    # Wave 2 (~t+30s): 8 FPV attack drones, low/fast/evasive — from east
    scenario_wave = 2
    defense_status = "HIGH"
    # Acoustic sensor degrades slightly from multiple fast drones (ambient noise increase)
    sensor_health["acoustic"]["strength"] = 85
    sensor_health["acoustic"]["status"] = "NOISE"
    await db_update_wave(2, "ACTIVE", datetime.now(timezone.utc))
    await db_update_scenario_state(2, "WAVE_2")
    await broadcast({"type": "wave", "wave": 2, "description": "8x FPV Attack — Low & Fast Approach",
                     "defense_status": defense_status})
    for i in range(8):
        angle = random.uniform(60, 120)
        d = _spawn_drone("fpv_attack", angle, DETECTION_RANGE + 100,
                         speed=random.uniform(30, 50), altitude=random.uniform(3, 25),
                         evasive=True)
        active_drones[d["id"]] = d
        detection_log.append({"time": time.time(), "id": d["id"], "type": d["classified_type"],
                              "confidence": d["confidence"], "wave": 2})
        operator_stress["alert_timestamps"].append(time.time())
        await broadcast({"type": "detection", "drone": _drone_state(d)})
        await db_save_drone(d)
        await db_save_sensor_reading("RADAR", d["id"], {
            "rcs": d["rcs"], "rf_sig": d["rf_sig"],
            "classification": d["classified_type"],
            "confidence": d["confidence"],
        })
        await asyncio.sleep(random.uniform(0.2, 0.5))

    await asyncio.sleep(30)

    # Wave 3 (~t+65s): 4 EW drones, jamming — from southwest
    scenario_wave = 3
    defense_status = "CRITICAL"
    sensor_health["radar"]["strength"] = 65
    sensor_health["radar"]["status"] = "DEGRADED"
    sensor_health["rf"]["strength"] = 40
    sensor_health["rf"]["status"] = "JAMMING DETECTED"
    await db_update_wave(3, "ACTIVE", datetime.now(timezone.utc))
    await db_update_scenario_state(3, "WAVE_3")
    await db_save_sensor_reading("EW_EFFECT", None, {
        "radar_strength": 65, "rf_strength": 40,
        "event": "JAMMING_DETECTED",
    })
    await broadcast({"type": "wave", "wave": 3, "description": "4x EW Drones — Active Radar Jamming",
                     "defense_status": defense_status, "sensors": sensor_health})
    for i in range(4):
        angle = random.uniform(200, 250)
        d = _spawn_drone("ew_drone", angle, DETECTION_RANGE + 150,
                         speed=random.uniform(12, 22), altitude=random.uniform(50, 100))
        active_drones[d["id"]] = d
        detection_log.append({"time": time.time(), "id": d["id"], "type": d["classified_type"],
                              "confidence": d["confidence"], "wave": 3})
        operator_stress["alert_timestamps"].append(time.time())
        await broadcast({"type": "detection", "drone": _drone_state(d)})
        await db_save_drone(d)
        await db_save_sensor_reading("RF", d["id"], {
            "rcs": d["rcs"], "rf_sig": d["rf_sig"],
            "classification": d["classified_type"],
            "confidence": d["confidence"],
            "jamming": True,
        })
        await asyncio.sleep(random.uniform(0.4, 0.7))

    await asyncio.sleep(25)

    # Wave 4 (~t+95s): ADAPTIVE swarm — composition based on defender behavior
    scenario_wave = 4
    await db_update_wave(4, "ACTIVE", datetime.now(timezone.utc))
    await db_update_scenario_state(4, "WAVE_4")

    # Adaptive adversary: adjust composition based on engagement history
    h = engagement_history
    total_eng = h["kinetic_count"] + h["electronic_count"] + h["combined_count"]
    adaptation_detail = ""
    if total_eng > 0:
        kinetic_pct = (h["kinetic_count"] + h["combined_count"]) / total_eng
        electronic_pct = h["electronic_count"] / total_eng
        if kinetic_pct > 0.5:
            mixed = ["fpv_attack"] * 4 + ["decoy"] * 2 + ["ew_drone"] * 2
            adaptation_detail = f"Kinetic-heavy defense detected ({kinetic_pct:.0%}) — deploying fast FPVs and EW to exhaust interceptors"
        elif electronic_pct > 0.5:
            mixed = ["fiber_optic"] * 3 + ["autonomous"] * 2 + ["fpv_attack"] * 2 + ["decoy"]
            adaptation_detail = f"EW-heavy defense detected ({electronic_pct:.0%}) — deploying RF-silent platforms"
        else:
            mixed = ["decoy"] * 3 + ["fpv_attack"] * 2 + ["ew_drone"] * 2 + ["fiber_optic"]
            adaptation_detail = "Balanced defense — deploying decoy saturation to waste resources"
    else:
        mixed = ["fpv_attack"] * 3 + ["commercial_recon"] * 2 + ["decoy"] * 2 + ["ew_drone"]
        adaptation_detail = ""

    is_adaptive = total_eng > 0 and bool(adaptation_detail)
    wave4_desc = f"8x Adaptive Swarm — {adaptation_detail}" if is_adaptive else "8x Coordinated Swarm — Multi-Vector Attack"
    if is_adaptive:
        logger.info("ADAPTIVE ADVERSARY: %s", adaptation_detail)
    await broadcast({"type": "wave", "wave": 4,
                     "description": wave4_desc,
                     "defense_status": defense_status,
                     "adaptive": is_adaptive,
                     "adaptation_detail": adaptation_detail})
    random.shuffle(mixed)
    for i, dtype in enumerate(mixed):
        angle = random.uniform(0, 360)
        speed = random.uniform(15, 45) if dtype == "fpv_attack" else random.uniform(8, 25)
        alt = random.uniform(5, 30) if dtype == "fpv_attack" else random.uniform(30, 150)
        d = _spawn_drone(dtype, angle, DETECTION_RANGE + 100,
                         speed=speed, altitude=alt,
                         evasive=(dtype == "fpv_attack"))
        active_drones[d["id"]] = d
        detection_log.append({"time": time.time(), "id": d["id"], "type": d["classified_type"],
                              "confidence": d["confidence"], "wave": 4})
        operator_stress["alert_timestamps"].append(time.time())
        await broadcast({"type": "detection", "drone": _drone_state(d)})
        await db_save_drone(d)
        await db_save_sensor_reading("MULTI", d["id"], {
            "rcs": d["rcs"], "rf_sig": d["rf_sig"],
            "classification": d["classified_type"],
            "confidence": d["confidence"],
        })
        await asyncio.sleep(random.uniform(0.2, 0.4))

    await asyncio.sleep(30)

    # Wave 5 (~t+130s): ADAPTIVE advanced threats
    scenario_wave = 5
    await db_update_wave(5, "ACTIVE", datetime.now(timezone.utc))
    await db_update_scenario_state(5, "WAVE_5")

    # Adaptive Wave 5: double down on what worked against the defender
    h = engagement_history
    if h["kinetic_kills"] > h["electronic_kills"]:
        advanced = ["autonomous"] * 2 + ["fiber_optic"] * 2
    elif h["decoys_engaged"] > 0:
        advanced = ["decoy"] * 2 + ["fiber_optic"] + ["autonomous"]
    else:
        advanced = ["fiber_optic"] * 2 + ["autonomous"] * 2

    await broadcast({"type": "wave", "wave": 5,
                     "description": "4x Advanced Threats — Fiber-Optic & Autonomous (RF-Silent)",
                     "defense_status": defense_status})
    random.shuffle(advanced)
    for i, dtype in enumerate(advanced):
        angle = random.uniform(0, 360)
        speed = random.uniform(20, 38) if dtype == "fiber_optic" else random.uniform(18, 32)
        alt = random.uniform(5, 35) if dtype == "fiber_optic" else random.uniform(12, 50)
        d = _spawn_drone(dtype, angle, DETECTION_RANGE + 100,
                         speed=speed, altitude=alt,
                         evasive=(dtype == "fiber_optic"))
        active_drones[d["id"]] = d
        detection_log.append({"time": time.time(), "id": d["id"], "type": d["classified_type"],
                              "confidence": d["confidence"], "wave": 5})
        operator_stress["alert_timestamps"].append(time.time())
        await broadcast({"type": "detection", "drone": _drone_state(d)})
        await db_save_drone(d)
        await db_save_sensor_reading("ACOUSTIC", d["id"], {
            "rcs": d["rcs"], "rf_sig": d["rf_sig"],
            "acoustic": d["acoustic"],
            "classification": d["classified_type"],
            "confidence": d["confidence"],
            "note": "RF-silent target — primary detection via acoustic/radar",
        })
        await asyncio.sleep(random.uniform(0.3, 0.6))


def _update_blue_force(dt: float):
    """Move mobile blue force assets along their road waypoints."""
    for asset in blue_force_state.values():
        if not asset.get("mobile"):
            continue
        wp = asset.get("waypoints", [])
        if not wp:
            continue
        idx = asset.get("waypoint_idx", 0)
        tx, ty = wp[idx]
        dx = tx - asset["x"]
        dy = ty - asset["y"]
        dist = math.sqrt(dx * dx + dy * dy)
        spd = asset.get("speed", 4.0)
        step = spd * dt
        if dist < step * 2:
            # Arrived at waypoint — advance to next
            asset["x"], asset["y"] = tx, ty
            asset["waypoint_idx"] = (idx + 1) % len(wp)
        else:
            # Move toward waypoint
            asset["x"] += (dx / dist) * step
            asset["y"] += (dy / dist) * step


def _select_launcher(method: str, target_x: float, target_y: float) -> str | None:
    """Find nearest ready launcher for the given engagement method."""
    candidates = []
    for lid, ls in launcher_state.items():
        if ls["status"] != "READY":
            continue
        bf = blue_force_state.get(lid)
        if not bf:
            continue
        cfg = LAUNCHER_CONFIGS[lid]
        if method == "KINETIC" and cfg["type"] == "kinetic" and ls["rounds"] > 0:
            dx, dy = bf["x"] - target_x, bf["y"] - target_y
            candidates.append((lid, dx * dx + dy * dy))
        elif method == "ELECTRONIC" and cfg["type"] == "electronic" and ls.get("cycles", 0) > 0:
            dx, dy = bf["x"] - target_x, bf["y"] - target_y
            candidates.append((lid, dx * dx + dy * dy))
        elif method == "COMBINED" and cfg["type"] == "kinetic" and ls["rounds"] > 0:
            dx, dy = bf["x"] - target_x, bf["y"] - target_y
            candidates.append((lid, dx * dx + dy * dy))
    if not candidates:
        return None
    candidates.sort(key=lambda c: c[1])
    return candidates[0][0]


def _update_launcher_ticks(dt: float):
    """Tick reload/cooldown timers for all launchers."""
    for lid, ls in launcher_state.items():
        if ls["status"] == "RELOADING":
            ls["reload_remaining"] -= dt
            if ls["reload_remaining"] <= 0:
                cfg = LAUNCHER_CONFIGS[lid]
                if cfg["type"] == "kinetic":
                    ls["rounds"] = cfg["max_rounds"]
                else:
                    ls["cycles"] = cfg["max_cycles"]
                ls["status"] = "READY"
                ls["reload_remaining"] = 0


def _update_operator_stress():
    """Compute operator cognitive load from current tactical situation."""
    now = time.time()
    # Prune old alert timestamps (keep last 60s)
    operator_stress["alert_timestamps"] = [
        t for t in operator_stress["alert_timestamps"] if now - t < 60
    ]

    active = sum(1 for d in active_drones.values() if d["status"] == "TRACKING")
    rate = len(operator_stress["alert_timestamps"])
    queue = len(engaged_drones)
    misses_5m = sum(1 for k in kill_log if k["result"] == "MISS" and now - k["time"] < 300)
    impacts = sum(1 for d in active_drones.values() if d["status"] == "IMPACT")

    target = (
        active * STRESS_WEIGHTS["active_threats"]
        + max(0, rate - 3) * STRESS_WEIGHTS["alert_rate"]
        + queue * STRESS_WEIGHTS["queue_depth"]
        + misses_5m * STRESS_WEIGHTS["recent_misses"]
        + impacts * STRESS_WEIGHTS["recent_impacts"]
    )
    target = min(100, target)

    # Smooth toward target
    operator_stress["level"] += (target - operator_stress["level"]) * 0.15
    operator_stress["active_threats"] = active
    operator_stress["alert_rate_60s"] = rate
    operator_stress["queue_depth"] = queue
    operator_stress["recent_misses_5m"] = misses_5m
    operator_stress["recent_impacts"] = impacts


def _trigger_swarm_reaction(engaged_drone: dict, method: str):
    """Nearby drones in same wave react to an engagement."""
    wave = engaged_drone["wave"]
    ex, ey = engaged_drone["x"], engaged_drone["y"]

    for did, d in active_drones.items():
        if d["wave"] != wave or d["status"] != "TRACKING":
            continue
        if did == engaged_drone.get("id"):
            continue

        dx, dy = d["x"] - ex, d["y"] - ey
        dist = math.sqrt(dx * dx + dy * dy)
        if dist > 500:
            continue

        dtype = d["true_type"]
        if dtype == "decoy":
            angle_to = math.atan2(ey - d["y"], ex - d["x"])
            d["vx"] += math.cos(angle_to) * 8
            d["vy"] += math.sin(angle_to) * 8
        elif dtype == "fpv_attack":
            scatter = math.atan2(dy, dx) + random.uniform(-0.5, 0.5)
            boost = random.uniform(5, 12)
            d["vx"] += math.cos(scatter) * boost
            d["vy"] += math.sin(scatter) * boost
            d["evasive"] = True
        elif dtype in ("fiber_optic", "autonomous"):
            d["vx"] += random.gauss(0, 4)
            d["vy"] += random.gauss(0, 4)
        elif dtype == "commercial_recon":
            d["altitude"] += random.uniform(15, 40)
            speed = math.sqrt(d["vx"] ** 2 + d["vy"] ** 2)
            if speed > 5:
                d["vx"] *= 0.7
                d["vy"] *= 0.7


def _launcher_state_broadcast() -> list[dict]:
    """Serialize launcher state for WebSocket broadcast."""
    result = []
    for lid, ls in launcher_state.items():
        cfg = LAUNCHER_CONFIGS[lid]
        entry = {
            "id": lid,
            "type": cfg["type"],
            "status": ls["status"],
        }
        if cfg["type"] == "kinetic":
            entry["rounds"] = ls["rounds"]
            entry["max_rounds"] = cfg["max_rounds"]
        else:
            entry["cycles"] = ls["cycles"]
            entry["max_cycles"] = cfg["max_cycles"]
        if ls["status"] == "RELOADING":
            entry["reload_remaining"] = round(ls["reload_remaining"], 1)
            entry["reload_time"] = ls.get("reload_time", cfg.get("reload_time", cfg.get("cooldown_time", 0)))
        entry["kills"] = ls.get("kills", 0)
        result.append(entry)
    return result


def _blue_force_state(bf: dict) -> dict:
    """Serialize a blue force asset for WebSocket broadcast."""
    result = {
        "id": bf["id"],
        "type": bf["type"],
        "name": bf["name"],
        "x": round(bf["x"], 1),
        "y": round(bf["y"], 1),
        "status": bf["status"],
        "mobile": bf.get("mobile", False),
    }
    if bf.get("waypoints"):
        result["waypoints"] = [(round(wx, 1), round(wy, 1)) for wx, wy in bf["waypoints"]]
    if bf.get("airborne"):
        result["airborne"] = True
    return result


def _drone_state(d: dict) -> dict:
    """Serialize drone state for WebSocket."""
    dist = math.sqrt(d["x"] ** 2 + d["y"] ** 2)
    spd = math.sqrt(d["vx"] ** 2 + d["vy"] ** 2)
    tti = dist / spd if spd > 0.5 else 9999

    return {
        "id": d["id"],
        "classified_type": d["classified_type"],
        "true_type": d["true_type"],
        "confidence": round(d["confidence"], 3),
        "x": round(d["x"], 1),
        "y": round(d["y"], 1),
        "vx": round(d["vx"], 2),
        "vy": round(d["vy"], 2),
        "altitude": round(d["altitude"], 1),
        "speed": round(spd, 1),
        "threat_score": round(d["threat_score"], 1),
        "status": d["status"],
        "predicted_path": [(round(px, 1), round(py, 1)) for px, py in d.get("predicted_path", [])],
        "wave": d["wave"],
        "rcs": round(d.get("rcs", 0), 4),
        "rf_sig": round(d.get("rf_sig", 0), 2),
        "tti": round(tti, 1),
        "rf_fingerprint": d.get("rf_fingerprint", "Unknown"),
        "rf_match_pct": d.get("rf_match_pct", 0),
        "is_decoy": d.get("classified_type") == "decoy",
        "evasive": d.get("evasive", False),
        "classify_extras": d.get("classify_extras"),
        "threat_drivers": d.get("threat_drivers", []),
        "target_name": d.get("target_name"),
        "target_x": d.get("target_x", 0),
        "target_y": d.get("target_y", 0),
        "mission": d.get("mission"),
    }


async def update_drones():
    """Update drone positions, predictions, sensor recovery, and acoustic detection."""
    global defense_status
    dt = 0.5  # seconds per tick

    # ── Gradual sensor recovery ──
    # If no active EW drones are in play, sensors slowly recover
    active_ew = sum(1 for d in active_drones.values()
                    if d["true_type"] == "ew_drone" and d["status"] in ("TRACKING", "ENGAGED"))
    if active_ew == 0:
        for key in ("radar", "rf", "acoustic"):
            sh = sensor_health[key]
            if sh["strength"] < 100:
                sh["strength"] = min(100, sh["strength"] + 2)  # +2% per tick = +4%/sec
                if sh["strength"] >= 80:
                    sh["status"] = "ONLINE"
                elif sh["strength"] >= 50:
                    sh["status"] = "RECOVERING"

    to_remove = []
    for drone_id, d in active_drones.items():
        if d["status"] in ("NEUTRALIZED", "ESCAPED", "IMPACT"):
            continue

        # ── RTB drones: just move toward spawn and check escape ──
        if d["status"] == "RTB":
            sx, sy = d.get("spawn_x", 0), d.get("spawn_y", 0)
            dx_home = sx - d["x"]
            dy_home = sy - d["y"]
            home_dist = math.sqrt(dx_home ** 2 + dy_home ** 2)
            if home_dist < 100 or math.sqrt(d["x"] ** 2 + d["y"] ** 2) > DETECTION_RANGE + 300:
                d["status"] = "ESCAPED"
                await broadcast({"type": "rtb_escaped", "drone_id": drone_id,
                                 "drone_type": d["true_type"]})
                continue
            # Steer toward spawn
            inv = 1.0 / home_dist
            d["vx"] = dx_home * inv * d["speed"]
            d["vy"] = dy_home * inv * d["speed"]
            d["x"] += d["vx"] * dt
            d["y"] += d["vy"] * dt
            d["positions"].append((d["x"], d["y"]))
            if len(d["positions"]) > 20:
                d["positions"] = d["positions"][-20:]
            continue

        # Evasive maneuvers for FPV and fiber-optic drones
        if d["evasive"] and random.random() < 0.3:
            d["vx"] += random.gauss(0, 3)
            d["vy"] += random.gauss(0, 3)

        # Course correction — gently steer toward assigned target
        tx, ty = d.get("target_x", 0), d.get("target_y", 0)
        dx_to_target = tx - d["x"]
        dy_to_target = ty - d["y"]
        target_dist_sq = dx_to_target ** 2 + dy_to_target ** 2
        if target_dist_sq > 100:  # more than 10m away
            inv_dist = 1.0 / math.sqrt(target_dist_sq)
            # Blend: 10% correction toward target each tick
            correction = 0.10
            d["vx"] += dx_to_target * inv_dist * correction * d["speed"]
            d["vy"] += dy_to_target * inv_dist * correction * d["speed"]

        # Cap speed to 1.3x nominal to prevent runaway acceleration
        current_speed = math.sqrt(d["vx"] ** 2 + d["vy"] ** 2)
        max_speed = d["speed"] * 1.3
        if current_speed > max_speed:
            scale = max_speed / current_speed
            d["vx"] *= scale
            d["vy"] *= scale

        # Move
        d["x"] += d["vx"] * dt
        d["y"] += d["vy"] * dt

        # Record position
        d["positions"].append((d["x"], d["y"]))
        if len(d["positions"]) > 20:
            d["positions"] = d["positions"][-20:]

        # ML: predict trajectory
        if len(d["positions"]) >= 3:
            d["predicted_path"] = predict_trajectory(d["positions"])

        # ML: update threat score (with decoy penalty built in)
        d["threat_score"], d["threat_drivers"] = score_threat(d)

        # ── Acoustic detection ──
        dist = math.sqrt(d["x"] ** 2 + d["y"] ** 2)
        if (dist < ACOUSTIC_RANGE
                and not d.get("acoustic_detected")
                and d["status"] == "TRACKING"):
            d["acoustic_detected"] = True
            if drone_id not in _acoustic_detected:
                _acoustic_detected.add(drone_id)
                await broadcast({
                    "type": "acoustic_detection",
                    "drone_id": drone_id,
                    "classified_type": d["classified_type"],
                    "distance": round(dist),
                    "acoustic_sig": round(d.get("acoustic", 0), 2),
                })

        # Check if drone reached its assigned target
        target_dist = math.sqrt((d["x"] - d["target_x"]) ** 2
                                + (d["y"] - d["target_y"]) ** 2)
        if target_dist < 60:
            target_id = d.get("target_id", "FOB")
            target_name = d.get("target_name", "FOB Center")

            # Non-kamikaze types: recon overflies, EW jams, then RTB
            rtb_types = ("commercial_recon", "ew_drone", "decoy")
            if d["true_type"] in rtb_types and not d.get("mission_complete"):
                d["mission_complete"] = True
                d["status"] = "RTB"
                # Reverse course toward spawn point
                d["target_x"] = d.get("spawn_x", d["x"] + 2000)
                d["target_y"] = d.get("spawn_y", d["y"] + 2000)
                d["vx"] = -d["vx"]
                d["vy"] = -d["vy"]
                await broadcast({
                    "type": "mission_complete",
                    "drone_id": drone_id,
                    "drone_type": d["true_type"],
                    "target_name": target_name,
                    "mission": d.get("mission", ""),
                })
                continue

            # Kamikaze types: self-destruct on impact
            d["status"] = "IMPACT"
            damaged_targets.add(target_id)
            await broadcast({
                "type": "impact",
                "drone_id": drone_id,
                "target_id": target_id,
                "target_name": target_name,
                "target_x": d["target_x"],
                "target_y": d["target_y"],
                "drone_type": d["true_type"],
                "mission": d.get("mission", ""),
            })
            await db_update_drone_status(drone_id, "IMPACT")
            continue


        # Check if drone escaped
        if dist > DETECTION_RANGE + 500 and time.time() - d["spawn_time"] > 10:
            d["status"] = "ESCAPED"
            to_remove.append(drone_id)
            await db_update_drone_status(drone_id, "ESCAPED")
            continue

        # Handle engagement phase progression
        if drone_id in engaged_drones:
            eng = engaged_drones[drone_id]
            eng["phase_time_remaining"] -= dt

            if eng["phase_time_remaining"] <= 0:
                phases = eng["phases"]
                current_phase = phases[eng["current_phase_idx"]]

                # Check for phase failure (track lost, lock broken)
                if current_phase["fail_chance"] > 0 and random.random() < current_phase["fail_chance"]:
                    d["status"] = "TRACKING"
                    del engaged_drones[drone_id]
                    await broadcast({"type": "engage_abort", "drone_id": drone_id,
                                     "phase": current_phase["phase"], "reason": "TRACK LOST"})
                    await db_update_drone_status(drone_id, "TRACKING")
                    continue

                # Advance to next phase
                eng["current_phase_idx"] += 1
                if eng["current_phase_idx"] < len(phases):
                    next_phase = phases[eng["current_phase_idx"]]
                    eng["phase_time_remaining"] = next_phase["duration"]

                    # When entering BDA phase, determine outcome but don't reveal
                    if next_phase["phase"] == "BDA" and not eng.get("outcome_determined"):
                        eng["outcome_determined"] = True
                        # Compute success chance
                        base_rates = {"KINETIC": 0.85, "ELECTRONIC": 0.70, "COMBINED": 0.92}
                        success_chance = base_rates.get(eng["method"], 0.7)
                        degradation = _get_sensor_degradation()
                        if eng["method"] == "KINETIC":
                            radar_factor = sensor_health["radar"]["strength"] / 100.0
                            success_chance *= (0.5 + 0.5 * radar_factor)
                        elif eng["method"] == "ELECTRONIC":
                            rf_factor = sensor_health["rf"]["strength"] / 100.0
                            success_chance *= rf_factor
                        elif eng["method"] == "COMBINED":
                            avg_factor = (sensor_health["radar"]["strength"] + sensor_health["rf"]["strength"]) / 200.0
                            success_chance *= (0.6 + 0.4 * avg_factor)
                        if d["evasive"]:
                            success_chance -= 0.15
                        if d["true_type"] == "fiber_optic" and eng["method"] == "ELECTRONIC":
                            success_chance = 0.0
                        elif d["true_type"] == "autonomous" and eng["method"] == "ELECTRONIC":
                            success_chance = min(success_chance, 0.15)
                        success_chance = max(0, min(1.0, success_chance))
                        eng["outcome"] = "KILL" if random.random() < success_chance else "MISS"
                else:
                    # All phases complete — reveal BDA result
                    result = eng.get("outcome", "MISS")
                    engagement_dist = math.sqrt(d["x"] ** 2 + d["y"] ** 2)
                    degradation = _get_sensor_degradation()
                    method = eng["method"]
                    launcher_id = eng.get("launcher_id")

                    if result == "KILL":
                        d["status"] = "NEUTRALIZED"
                        kill_log.append({
                            "time": time.time(), "drone_id": drone_id,
                            "method": method, "type": d["classified_type"],
                            "threat_score": d["threat_score"], "result": "KILL",
                        })
                        to_remove.append(drone_id)
                        # Update cost tracker
                        drone_cost = DRONE_COSTS.get(d["true_type"], 1000)
                        cost_tracker["attacker_total"] += drone_cost
                        if cost_tracker["attacker_total"] > 0:
                            cost_tracker["exchange_ratio"] = round(
                                cost_tracker["defender_total"] / cost_tracker["attacker_total"], 1)
                        # Update engagement history
                        engagement_history[f"{method.lower()}_kills"] += 1
                        # Update launcher kills
                        if launcher_id and launcher_id in launcher_state:
                            launcher_state[launcher_id]["kills"] += 1
                        # Trigger swarm reaction
                        _trigger_swarm_reaction(d, method)
                        await broadcast({"type": "kill", "drone_id": drone_id,
                                         "method": method, "result": "KILL"})
                        await db_log_engagement(drone_id, method, "KILL",
                                                engagement_dist, {
                                                    "type": d["classified_type"],
                                                    "threat_score": d["threat_score"],
                                                    "evasive": d["evasive"],
                                                    "wave": d["wave"],
                                                    "sensor_degradation": round(degradation, 2),
                                                    "launcher_id": launcher_id,
                                                })
                        await db_update_drone_status(drone_id, "NEUTRALIZED")
                    else:
                        kill_log.append({
                            "time": time.time(), "drone_id": drone_id,
                            "method": method, "type": d["classified_type"],
                            "threat_score": d["threat_score"], "result": "MISS",
                        })
                        del engaged_drones[drone_id]
                        d["status"] = "TRACKING"
                        # Track fiber-optic misses for adaptive adversary
                        if d["true_type"] == "fiber_optic":
                            engagement_history["fiber_optic_missed"] += 1
                        # Trigger swarm reaction on miss too
                        _trigger_swarm_reaction(d, method)
                        await broadcast({"type": "kill", "drone_id": drone_id,
                                         "method": method, "result": "MISS"})
                        await db_log_engagement(drone_id, method, "MISS",
                                                engagement_dist, {
                                                    "type": d["classified_type"],
                                                    "threat_score": d["threat_score"],
                                                    "evasive": d["evasive"],
                                                    "wave": d["wave"],
                                                    "sensor_degradation": round(degradation, 2),
                                                    "launcher_id": launcher_id,
                                                })
                        await db_update_drone_status(drone_id, "TRACKING")

    # Drones in to_remove have terminal status (NEUTRALIZED, ESCAPED, IMPACT)
    # but stay in active_drones for stat counting — skip list prevents re-processing

    # Re-score defense status
    active_count = sum(1 for d in active_drones.values() if d["status"] == "TRACKING")
    close_threats = sum(1 for d in active_drones.values()
                        if d["status"] == "TRACKING"
                        and math.sqrt(d["x"] ** 2 + d["y"] ** 2) < ENGAGEMENT_RANGE)
    if close_threats >= 5:
        defense_status = "CRITICAL"
    elif close_threats >= 2 or active_count >= 8:
        defense_status = "HIGH"
    elif active_count >= 3:
        defense_status = "ELEVATED"
    elif active_count == 0 and scenario_wave >= 5:
        defense_status = "NORMAL"

    # Update blue force mobile assets (MADIS patrols, scout UAVs)
    _update_blue_force(dt)

    # Update launcher reload/cooldown timers
    _update_launcher_ticks(dt)

    # Update operator stress
    _update_operator_stress()

    # AI auto-engage tick
    await _auto_engage_tick()

    # Check for scenario completion (all drones resolved after final wave)
    if scenario_wave >= 5 and scenario_active:
        all_resolved = all(
            d["status"] in ("NEUTRALIZED", "ESCAPED", "IMPACT")
            for d in active_drones.values()
        )
        if all_resolved and active_drones:
            await _complete_scenario()

    await persist_drone_positions()


async def broadcast(msg: dict):
    """Send message to all connected WebSocket clients."""
    global ws_clients
    data = json.dumps(msg)
    disconnected = set()
    for ws in ws_clients:
        try:
            await ws.send_text(data)
        except Exception:
            disconnected.add(ws)
    ws_clients -= disconnected


async def simulation_loop():
    """Main simulation tick loop — runs every 500ms."""
    while True:
        if scenario_active and active_drones:
            await update_drones()
            drones_state = []
            for d in active_drones.values():
                if d["status"] not in ("ESCAPED",):
                    drones_state.append(_drone_state(d))

            kills = len([k for k in kill_log if k["result"] == "KILL"])
            misses = len([k for k in kill_log if k["result"] == "MISS"])
            total_engagements = kills + misses

            await broadcast({
                "type": "state",
                "drones": drones_state,
                "defense_status": defense_status,
                "sensors": sensor_health,
                "resources": engagement_resources,
                "auto_engage": auto_engage_enabled,
                "elapsed": round(time.time() - scenario_start_time, 1) if scenario_start_time else 0,
                "stats": {
                    "active": sum(1 for d in active_drones.values() if d["status"] == "TRACKING"),
                    "engaged": len(engaged_drones),
                    "neutralized": sum(1 for d in active_drones.values() if d["status"] == "NEUTRALIZED"),
                    "escaped": sum(1 for d in active_drones.values() if d["status"] == "ESCAPED"),
                    "impacts": sum(1 for d in active_drones.values() if d["status"] == "IMPACT"),
                    "wave": scenario_wave,
                    "total_waves": 5,
                    "total_spawned": len(active_drones),
                    "kills": kills,
                    "misses": misses,
                    "success_rate": round(kills / total_engagements * 100) if total_engagements > 0 else 0,
                },
                "engagements": {
                    did: {
                        "method": e["method"],
                        "time_remaining": round(e["phase_time_remaining"], 1),
                        "phase": e["phases"][e["current_phase_idx"]]["phase"]
                            if e["current_phase_idx"] < len(e["phases"]) else "COMPLETE",
                        "phase_idx": e["current_phase_idx"],
                        "total_phases": len(e["phases"]),
                        "bda_pending": (e["current_phase_idx"] < len(e["phases"])
                                        and e["phases"][e["current_phase_idx"]]["phase"] == "BDA"),
                    }
                    for did, e in engaged_drones.items()
                },
                "ml_metrics": _get_ml_metrics_snapshot(),
                "blue_force": [_blue_force_state(bf) for bf in blue_force_state.values()],
                "fob_targets": [{"id": t["id"], "name": t["name"], "x": t["x"], "y": t["y"]} for t in FOB_TARGETS],
                "damaged_targets": list(damaged_targets),
                "launchers": _launcher_state_broadcast(),
                "costs": {
                    "defender_total": cost_tracker["defender_total"],
                    "attacker_total": cost_tracker["attacker_total"],
                    "exchange_ratio": cost_tracker["exchange_ratio"],
                    "last_engagement_cost": cost_tracker["engagements"][-1]["cost"] if cost_tracker["engagements"] else 0,
                },
                "stress": {
                    "level": round(operator_stress["level"], 1),
                    "status": "OVERWHELMED" if operator_stress["level"] > STRESS_THRESHOLD_OVERWHELMED
                              else "DEGRADED" if operator_stress["level"] > STRESS_THRESHOLD_DEGRADED
                              else "NOMINAL",
                    "alert_rate": round(operator_stress["alert_rate_60s"], 1),
                },
            })
        await asyncio.sleep(0.5)


# ── LLM Integration ──────────────────────────────────────────────

async def llm_chat(prompt: str, system: str = "") -> str:
    """Call LiteLLM for engagement narration / swarm analysis."""
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            messages = []
            if system:
                messages.append({"role": "system", "content": system})
            messages.append({"role": "user", "content": prompt})
            resp = await client.post(
                f"{LITELLM_BASE_URL}/v1/chat/completions",
                json={
                    "model": LITELLM_MODEL,
                    "messages": messages,
                    "max_tokens": 512,
                    "temperature": 0.7,
                    "user": "aegis-defense-ai",
                    "metadata": {
                        "session_id": "aegis-hive-storm",
                        "tags": ["aegis", "counter-uas"],
                        "trace_name": "aegis-llm-call",
                    },
                },
                headers={
                    "Authorization": f"Bearer {LITELLM_API_KEY}",
                    "Content-Type": "application/json",
                },
            )
            resp.raise_for_status()
            data = resp.json()
            msg = data["choices"][0]["message"]
            content = msg.get("content") or ""
            if not content.strip():
                content = msg.get("reasoning_content") or ""
            return content
    except Exception as e:
        logger.error("LLM call failed: %s", e)
        return f"[AI analysis unavailable — {e}]"


# ── Swarm Metrics ─────────────────────────────────────────────────

def compute_swarm_metrics() -> dict:
    """Compute quantitative swarm analysis metrics."""
    tracking = [d for d in active_drones.values() if d["status"] == "TRACKING"]
    if not tracking:
        return {}

    # Inter-drone distances (swarm density)
    positions = [(d["x"], d["y"]) for d in tracking]
    distances = []
    for i in range(len(positions)):
        for j in range(i + 1, len(positions)):
            dx = positions[i][0] - positions[j][0]
            dy = positions[i][1] - positions[j][1]
            distances.append(math.sqrt(dx * dx + dy * dy))
    avg_density = sum(distances) / len(distances) if distances else 0

    # Attack vectors (distinct approach bearings, binned to 45-degree sectors)
    bearings = set()
    for d in tracking:
        bearing = math.degrees(math.atan2(d["y"], d["x"])) % 360
        sector = int(bearing / 45)
        bearings.add(sector)

    # Saturation ratio
    total_resources = (engagement_resources["interceptors"]
                       + engagement_resources["jammer_cycles"]
                       + engagement_resources["combined_salvos"])
    saturation = len(tracking) / max(total_resources, 1)

    # Time pressure
    ttis = []
    for d in tracking:
        dist = math.sqrt(d["x"] ** 2 + d["y"] ** 2)
        spd = math.sqrt(d["vx"] ** 2 + d["vy"] ** 2)
        if spd > 0.5:
            ttis.append(dist / spd)
    min_tti = min(ttis) if ttis else 9999

    # EW impact
    ew_degradation = round((200 - sensor_health["radar"]["strength"]
                            - sensor_health["rf"]["strength"]) / 2, 1)

    # Decoy count
    decoy_count = sum(1 for d in tracking if d.get("classified_type") == "decoy")

    # RF-silent count
    rf_silent = sum(1 for d in tracking if d.get("rf_sig", 1.0) < 0.15)

    return {
        "active_threats": len(tracking),
        "swarm_density_m": round(avg_density),
        "attack_vectors": len(bearings),
        "saturation_ratio": round(saturation, 2),
        "min_tti_seconds": round(min_tti, 1),
        "ew_degradation_pct": round(ew_degradation),
        "decoy_count": decoy_count,
        "rf_silent_count": rf_silent,
    }


# ── FastAPI Application ──────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    global classifier, trajectory_model_x, trajectory_model_y, threat_scorer

    classifier = train_classifier()
    trajectory_model_x, trajectory_model_y = train_trajectory_models()
    threat_scorer = train_threat_scorer()

    await _init_postgres()

    loop_task = asyncio.create_task(simulation_loop())
    logger.info("AEGIS Counter-UAS system online")
    yield
    loop_task.cancel()
    if db_pool:
        await db_pool.close()


app = FastAPI(title="AEGIS Counter-UAS", lifespan=lifespan)
templates = Jinja2Templates(directory=str(TEMPLATE_DIR))
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def index(request: Request):
    return templates.TemplateResponse("index.html", {"request": request})


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    ws_clients.add(ws)
    logger.info("WebSocket client connected (%d total)", len(ws_clients))
    try:
        while True:
            data = await ws.receive_text()
            msg = json.loads(data)
            if msg.get("type") == "ping":
                await ws.send_text(json.dumps({"type": "pong"}))
    except WebSocketDisconnect:
        pass
    finally:
        ws_clients.discard(ws)
        logger.info("WebSocket client disconnected (%d remaining)", len(ws_clients))


@app.post("/api/start")
async def start_scenario():
    """Start the HIVE STORM scenario."""
    global scenario_active
    if scenario_active:
        return JSONResponse({"status": "already_running"})
    asyncio.create_task(run_scenario())
    return JSONResponse({"status": "started", "scenario": "HIVE STORM"})


@app.post("/api/reset")
async def reset_scenario():
    """Reset the scenario."""
    global scenario_active, scenario_wave, defense_status, auto_engage_enabled
    scenario_active = False
    auto_engage_enabled = False
    scenario_wave = 0
    active_drones.clear()
    engaged_drones.clear()
    kill_log.clear()
    detection_log.clear()
    _acoustic_detected.clear()
    defense_status = "NORMAL"
    sensor_health.update({
        "radar": {"status": "ONLINE", "strength": 100},
        "rf": {"status": "ONLINE", "strength": 100},
        "optical": {"status": "ONLINE", "strength": 100},
        "acoustic": {"status": "ONLINE", "strength": 100},
    })
    engagement_resources.update(INITIAL_RESOURCES)
    blue_force_state.clear()
    launcher_state.clear()
    damaged_targets.clear()
    cost_tracker.update({"defender_total": 0, "attacker_total": 0, "exchange_ratio": 0.0, "engagements": []})
    operator_stress.update({"level": 0.0, "alert_timestamps": [], "active_threats": 0,
                            "alert_rate_60s": 0.0, "queue_depth": 0, "recent_misses_5m": 0, "recent_impacts": 0})
    engagement_history.update({"kinetic_count": 0, "electronic_count": 0, "combined_count": 0,
                               "kinetic_kills": 0, "electronic_kills": 0, "combined_kills": 0,
                               "decoys_engaged": 0, "fiber_optic_missed": 0})
    await db_update_scenario_state(0, "IDLE")
    await broadcast({"type": "reset"})
    return JSONResponse({"status": "reset"})


async def _execute_engagement(drone_id: str, method: str, source: str = "MANUAL") -> dict | None:
    """Execute an engagement. Shared by manual API and auto-engage.

    Returns result dict on success, None on failure (no error broadcast).
    """
    if drone_id not in active_drones:
        return None
    drone = active_drones[drone_id]
    if drone["status"] not in ("TRACKING", "RTB") or drone_id in engaged_drones:
        return None

    method = method.upper()
    if method not in ("KINETIC", "ELECTRONIC", "COMBINED"):
        return None

    # Per-launcher resource check — find nearest available launcher
    launcher_id = _select_launcher(method, drone["x"], drone["y"])

    # Fallback to global resource check if no launcher found
    if method == "KINETIC":
        if not launcher_id and engagement_resources["interceptors"] <= 0:
            return None
    elif method == "ELECTRONIC":
        if not launcher_id and engagement_resources["jammer_cycles"] <= 0:
            return None
    elif method == "COMBINED":
        # Combined needs a kinetic launcher + jammer available
        ew_launcher = _select_launcher("ELECTRONIC", drone["x"], drone["y"])
        if not launcher_id or not ew_launcher:
            if engagement_resources["interceptors"] <= 0 or engagement_resources["combined_salvos"] <= 0:
                return None

    # Decrement per-launcher ammunition
    if launcher_id and launcher_id in launcher_state:
        ls = launcher_state[launcher_id]
        cfg = LAUNCHER_CONFIGS[launcher_id]
        if cfg["type"] == "kinetic":
            ls["rounds"] -= 1
            ls["rounds_fired"] = ls.get("rounds_fired", 0) + 1
            if ls["rounds"] <= 0:
                ls["status"] = "RELOADING"
                ls["reload_remaining"] = cfg["reload_time"]
        else:
            ls["cycles"] -= 1
            ls["cycles_used"] = ls.get("cycles_used", 0) + 1
            if ls["cycles"] <= 0:
                ls["status"] = "RELOADING"
                ls["reload_remaining"] = cfg["cooldown_time"]

    # Also decrement global resource pool (backward compat)
    if method == "KINETIC":
        engagement_resources["interceptors"] = max(0, engagement_resources["interceptors"] - 1)
    elif method == "ELECTRONIC":
        engagement_resources["jammer_cycles"] = max(0, engagement_resources["jammer_cycles"] - 1)
    elif method == "COMBINED":
        engagement_resources["interceptors"] = max(0, engagement_resources["interceptors"] - 1)
        engagement_resources["combined_salvos"] = max(0, engagement_resources["combined_salvos"] - 1)

    # Phase pipeline engagement
    phases = [dict(p) for p in ENGAGEMENT_PHASES[method]]
    total_time = sum(p["duration"] for p in phases)

    drone["status"] = "ENGAGED"
    engaged_drones[drone_id] = {
        "method": method,
        "phases": phases,
        "current_phase_idx": 0,
        "phase_time_remaining": phases[0]["duration"],
        "started": time.time(),
        "outcome": None,
        "outcome_determined": False,
        "launcher_id": launcher_id,
    }

    # Cost tracking
    eng_cost = ENGAGEMENT_COSTS[method]
    cost_tracker["defender_total"] += eng_cost
    cost_tracker["engagements"].append({
        "method": method, "cost": eng_cost,
        "drone_type": drone["classified_type"],
        "drone_cost": DRONE_COSTS.get(drone["classified_type"], 1000),
        "result": None, "timestamp": time.time(),
    })
    if cost_tracker["attacker_total"] > 0:
        cost_tracker["exchange_ratio"] = round(
            cost_tracker["defender_total"] / cost_tracker["attacker_total"], 1)

    # Engagement history tracking
    engagement_history[f"{method.lower()}_count"] += 1
    if drone.get("classified_type") == "decoy":
        engagement_history["decoys_engaged"] += 1

    # Trigger swarm reaction on engagement start
    _trigger_swarm_reaction(drone, method)

    await broadcast({
        "type": "engage",
        "drone_id": drone_id,
        "method": method,
        "time": total_time,
        "resources": engagement_resources,
        "source": source,
        "launcher_id": launcher_id,
    })

    await db_update_drone_status(drone_id, "ENGAGED")

    if source == "AUTO":
        asyncio.create_task(_narrate_auto_engage(drone, method))
    else:
        asyncio.create_task(_narrate_engagement(drone, method))

    return {
        "status": "engaged",
        "drone_id": drone_id,
        "method": method,
        "estimated_time": total_time,
        "resources": engagement_resources,
        "launcher_id": launcher_id,
    }


async def _narrate_auto_engage(drone: dict, method: str):
    """Generate quick auto-engage reasoning without slow LLM call."""
    rec = get_engagement_recommendation(drone)
    dist = math.sqrt(drone["x"] ** 2 + drone["y"] ** 2)
    reason = rec["rationale"]

    await broadcast({
        "type": "auto_engage_decision",
        "drone_id": drone["id"],
        "method": method,
        "decision": "ENGAGE",
        "reason": reason,
        "threat_score": round(drone["threat_score"], 1),
        "classified_type": drone["classified_type"],
        "distance": round(dist),
    })


def check_roe(drone: dict, method: str | None = None) -> tuple[bool, str]:
    """Check if engagement is allowed under current ROE.

    Returns (allowed, reason). If not allowed, reason explains why.
    """
    roe = roe_config

    # Confidence check
    if roe["min_confidence"] > 0 and drone.get("confidence", 1.0) < roe["min_confidence"]:
        return False, f"ROE: confidence {drone.get('confidence', 0):.0%} below threshold {roe['min_confidence']:.0%}"

    # Threat score check
    if roe["min_threat_score"] > 0 and drone.get("threat_score", 100) < roe["min_threat_score"]:
        return False, f"ROE: threat score {drone.get('threat_score', 0):.0f} below minimum {roe['min_threat_score']}"

    # Decoy check
    if roe["no_engage_decoy"] and drone.get("classified_type") == "decoy":
        return False, "ROE: target classified as DECOY — engagement prohibited"

    # Conserve last salvo
    if roe["conserve_last_salvo"]:
        if method in ("KINETIC", "COMBINED") and engagement_resources["interceptors"] <= 1:
            return False, "ROE: conserving last interceptor"
        if method in ("ELECTRONIC", "COMBINED") and engagement_resources["jammer_cycles"] <= 1:
            return False, "ROE: conserving last jammer cycle"

    return True, ""


def apply_roe_method_override(drone: dict, method: str) -> str:
    """Apply ROE-based method overrides (e.g., force kinetic for low TTI)."""
    roe = roe_config
    dist = math.sqrt(drone["x"] ** 2 + drone["y"] ** 2)
    spd = math.sqrt(drone["vx"] ** 2 + drone["vy"] ** 2)
    tti = dist / spd if spd > 0.5 else 9999

    # Force kinetic when TTI is critical
    if roe["kinetic_tti_threshold"] > 0 and tti < roe["kinetic_tti_threshold"]:
        if method == "ELECTRONIC" and engagement_resources["interceptors"] > 0:
            return "KINETIC"

    # Electronic-only for recon drones
    if roe["electronic_only_recon"] and drone.get("classified_type") == "commercial_recon":
        if method == "KINETIC" and engagement_resources["jammer_cycles"] > 0:
            return "ELECTRONIC"

    return method


async def _auto_engage_tick():
    """AI auto-engagement: pick highest-priority drone and engage."""
    global _auto_engage_last
    if not auto_engage_enabled:
        return
    now = time.time()
    if now - _auto_engage_last < AUTO_ENGAGE_COOLDOWN:
        return

    # Find highest-threat unengaged drone
    candidates = sorted(
        [d for d in active_drones.values()
         if d["status"] in ("TRACKING", "RTB") and d["id"] not in engaged_drones],
        key=lambda d: d["threat_score"],
        reverse=True,
    )
    if not candidates:
        return

    target = candidates[0]

    # ROE check (replaces old decoy-only skip)
    roe_allowed, roe_reason = check_roe(target)
    if not roe_allowed:
        await broadcast({
            "type": "auto_engage_decision",
            "drone_id": target["id"],
            "method": "NONE",
            "decision": "SKIP",
            "reason": roe_reason,
            "threat_score": round(target["threat_score"], 1),
            "classified_type": target.get("classified_type", "unknown"),
            "distance": round(math.sqrt(target["x"] ** 2 + target["y"] ** 2)),
        })
        _auto_engage_last = now
        return

    # Get recommended method
    rec = get_engagement_recommendation(target)
    method = rec["recommended"]
    if method == "NONE":
        _auto_engage_last = now
        return

    # Check availability, fall back if needed
    if not rec["available"].get(method, False):
        for alt in ["KINETIC", "COMBINED", "ELECTRONIC"]:
            if rec["available"].get(alt, False) and rec["success_estimates"].get(alt, 0) > 0.1:
                method = alt
                break
        else:
            return  # no resources available

    # Apply ROE method overrides
    method = apply_roe_method_override(target, method)

    # Re-check ROE with final method (e.g., conserve_last_salvo for new method)
    roe_allowed2, roe_reason2 = check_roe(target, method)
    if not roe_allowed2:
        await broadcast({
            "type": "auto_engage_decision",
            "drone_id": target["id"],
            "method": method,
            "decision": "SKIP",
            "reason": roe_reason2,
            "threat_score": round(target["threat_score"], 1),
            "classified_type": target.get("classified_type", "unknown"),
            "distance": round(math.sqrt(target["x"] ** 2 + target["y"] ** 2)),
        })
        _auto_engage_last = now
        return

    result = await _execute_engagement(target["id"], method, source="AUTO")
    if result:
        _auto_engage_last = now


async def _complete_scenario():
    """Handle scenario completion — broadcast outcome with grade."""
    global scenario_active
    if not scenario_active:
        return
    scenario_active = False

    kills = sum(1 for d in active_drones.values() if d["status"] == "NEUTRALIZED")
    impacts = sum(1 for d in active_drones.values() if d["status"] == "IMPACT")
    escaped = sum(1 for d in active_drones.values() if d["status"] == "ESCAPED")
    total = len(active_drones)
    kill_rate = kills / total * 100 if total > 0 else 0

    # Military assessment rating
    if impacts == 0 and escaped == 0:
        outcome, grade = "VICTORY", "EXEMPLARY"
    elif impacts == 0 and escaped <= 2:
        outcome, grade = "VICTORY", "EFFECTIVE"
    elif impacts == 0:
        outcome, grade = "VICTORY", "EFFECTIVE"
    elif impacts <= 1:
        outcome, grade = "PARTIAL_SUCCESS", "MARGINAL"
    elif impacts <= 3:
        outcome, grade = "PARTIAL_SUCCESS", "INADEQUATE"
    else:
        outcome, grade = "BASE_COMPROMISED", "CRITICAL FAILURE"

    duration = round(time.time() - scenario_start_time, 1)

    await broadcast({
        "type": "scenario_complete",
        "outcome": outcome,
        "grade": grade,
        "stats": {
            "total": total,
            "kills": kills,
            "impacts": impacts,
            "escaped": escaped,
            "kill_rate": round(kill_rate, 1),
            "duration": duration,
            "defender_cost": cost_tracker["defender_total"],
            "attacker_cost": cost_tracker["attacker_total"],
            "exchange_ratio": cost_tracker["exchange_ratio"],
        },
    })

    await db_update_scenario_state(5, f"COMPLETE_{outcome}")
    logger.info("Scenario complete: %s (grade %s) — %d/%d neutralized, %d impacts, %d escaped in %.1fs",
                outcome, grade, kills, total, impacts, escaped, duration)


@app.post("/api/engage/{drone_id}")
async def engage_drone(drone_id: str, method: str = "KINETIC"):
    """Authorize engagement against a drone."""
    if drone_id not in active_drones:
        return JSONResponse({"error": "Drone not found"}, status_code=404)
    drone = active_drones[drone_id]
    if drone["status"] != "TRACKING":
        return JSONResponse({"error": f"Drone status is {drone['status']}"}, status_code=400)
    if drone_id in engaged_drones:
        return JSONResponse({"error": "Already engaged"}, status_code=400)

    method = method.upper()
    if method not in ("KINETIC", "ELECTRONIC", "COMBINED"):
        return JSONResponse({"error": "Invalid method"}, status_code=400)

    # Resource-specific error messages for manual engagements
    if method == "KINETIC" and engagement_resources["interceptors"] <= 0:
        return JSONResponse({"error": "Interceptor magazine empty — no kinetic rounds remaining"}, status_code=400)
    if method == "ELECTRONIC" and engagement_resources["jammer_cycles"] <= 0:
        return JSONResponse({"error": "Jammer cycles depleted — EW system overheated"}, status_code=400)
    if method == "COMBINED" and (engagement_resources["interceptors"] <= 0 or engagement_resources["combined_salvos"] <= 0):
        return JSONResponse({"error": "Combined salvos depleted"}, status_code=400)

    # ROE check for manual engagements — warn but don't block
    roe_allowed, roe_reason = check_roe(drone, method)

    result = await _execute_engagement(drone_id, method, source="MANUAL")
    if not result:
        return JSONResponse({"error": "Engagement failed"}, status_code=400)
    if not roe_allowed:
        result["roe_warning"] = roe_reason
    return JSONResponse(result)


async def _narrate_engagement(drone: dict, method: str):
    """Get LLM narration for an engagement decision."""
    dist = math.sqrt(drone["x"] ** 2 + drone["y"] ** 2)
    rec = get_engagement_recommendation(drone)
    prompt = (
        f"You are an AI defense advisor for a Counter-UAS system. "
        f"A {method} engagement has been authorized against drone {drone['id']}.\n\n"
        f"Drone Profile:\n"
        f"- Classified as: {drone['classified_type']} (confidence: {drone['confidence']:.1%})\n"
        f"- RF Fingerprint: {drone.get('rf_fingerprint', 'Unknown')}\n"
        f"- Threat Score: {drone['threat_score']:.0f}/100\n"
        f"- Distance from base: {dist:.0f}m\n"
        f"- Speed: {drone['speed']:.0f} m/s, Altitude: {drone['altitude']:.0f}m\n"
        f"- Evasive: {'Yes' if drone['evasive'] else 'No'}\n"
        f"- Attack wave: {drone['wave']}\n"
        f"- Recommended method was: {rec['recommended']}\n\n"
        f"Sensor status: Radar={sensor_health['radar']['strength']}%, RF={sensor_health['rf']['strength']}%\n"
        f"Resources: {engagement_resources['interceptors']} interceptors, "
        f"{engagement_resources['jammer_cycles']} jammer cycles remaining\n\n"
        f"In 2-3 concise sentences, explain WHY this engagement method was appropriate "
        f"and what the expected outcome is. If the method differs from recommended, note this. "
        f"Use military tactical language."
    )
    narration = await llm_chat(prompt, system="You are AEGIS, a military Counter-UAS AI defense system.")
    await broadcast({
        "type": "narration",
        "drone_id": drone["id"],
        "text": narration,
    })


@app.post("/api/auto-engage")
async def toggle_auto_engage():
    """Toggle AI auto-engagement mode."""
    global auto_engage_enabled
    auto_engage_enabled = not auto_engage_enabled
    logger.info("Auto-engage %s", "ENABLED" if auto_engage_enabled else "DISABLED")
    await broadcast({"type": "auto_engage_status", "enabled": auto_engage_enabled})
    return JSONResponse({"enabled": auto_engage_enabled})


@app.get("/api/roe")
async def get_roe():
    """Get current Rules of Engagement configuration."""
    return JSONResponse(roe_config)


@app.post("/api/roe")
async def update_roe(request: Request):
    """Update Rules of Engagement configuration."""
    body = await request.json()
    for key in roe_config:
        if key in body:
            roe_config[key] = body[key]
    logger.info("ROE updated: %s", roe_config)
    return JSONResponse(roe_config)


@app.get("/api/recommendation/{drone_id}")
async def get_drone_recommendation(drone_id: str):
    """Get engagement recommendation for a specific drone."""
    if drone_id not in active_drones:
        return JSONResponse({"error": "Drone not found"}, status_code=404)
    drone = active_drones[drone_id]
    rec = get_engagement_recommendation(drone)
    # Add ROE check info
    roe_allowed, roe_reason = check_roe(drone, rec.get("recommended"))
    rec["roe_allowed"] = roe_allowed
    rec["roe_reason"] = roe_reason
    return JSONResponse(rec)


@app.get("/api/scenario")
async def get_scenario():
    """Load scenario state from the database."""
    result = {
        "scenario_name": "HIVE STORM",
        "current_wave": scenario_wave,
        "phase": "ACTIVE" if scenario_active else "IDLE",
        "total_waves": 5,
        "waves": [],
    }
    if db_pool:
        try:
            async with db_pool.acquire() as conn:
                state = await conn.fetchrow(
                    "SELECT * FROM scenario_state WHERE scenario_name = 'HIVE STORM'")
                if state:
                    result["current_wave"] = state["current_wave"]
                    result["phase"] = state["phase"]
                    if state["start_time"]:
                        result["start_time"] = state["start_time"].isoformat()

                waves = await conn.fetch(
                    "SELECT * FROM attack_waves ORDER BY wave_number")
                for w in waves:
                    result["waves"].append({
                        "wave_number": w["wave_number"],
                        "drone_count": w["drone_count"],
                        "drones_neutralized": w["drones_neutralized"],
                        "status": w["status"],
                        "start_time": w["start_time"].isoformat() if w["start_time"] else None,
                        "end_time": w["end_time"].isoformat() if w["end_time"] else None,
                    })
        except Exception as e:
            logger.warning("get_scenario DB query failed: %s", e)

    return JSONResponse(result)


@app.get("/api/drones")
async def get_drones():
    """Query drones from the database, supplemented with live in-memory state."""
    result = {"drones": [], "source": "memory"}

    for d in active_drones.values():
        result["drones"].append(_drone_state(d))

    if not active_drones and db_pool:
        result["source"] = "database"
        try:
            async with db_pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT * FROM drones ORDER BY last_updated DESC LIMIT 100")
                for r in rows:
                    result["drones"].append({
                        "id": r["drone_id"],
                        "classified_type": r["classification"],
                        "threat_level": r["threat_level"],
                        "lat": r["lat"],
                        "lon": r["lon"],
                        "altitude": r["altitude"],
                        "speed": r["speed"],
                        "heading": r["heading"],
                        "status": r["status"],
                        "rcs": r["radar_cross_section"],
                        "rf_sig": r["rf_emissions"],
                        "first_detected": r["first_detected"].isoformat() if r["first_detected"] else None,
                        "last_updated": r["last_updated"].isoformat() if r["last_updated"] else None,
                    })
        except Exception as e:
            logger.warning("get_drones DB query failed: %s", e)

    return JSONResponse(result)


@app.post("/api/advisor")
async def tactical_advisor(request: Request):
    """Interactive LLM tactical advisor — operator asks questions mid-scenario."""
    body = await request.json()
    question = body.get("question", "").strip()
    if not question:
        return JSONResponse({"error": "No question provided"}, status_code=400)

    # Build full tactical context
    tracking = [d for d in active_drones.values() if d["status"] in ("TRACKING", "ENGAGED")]
    drone_lines = []
    for d in tracking:
        dist = math.sqrt(d["x"] ** 2 + d["y"] ** 2)
        spd = math.sqrt(d["vx"] ** 2 + d["vy"] ** 2)
        tti = dist / spd if spd > 0.5 else 9999
        drone_lines.append(
            f"  {d['id']}: {d['classified_type']} T:{d['threat_score']:.0f} "
            f"dist={dist:.0f}m spd={spd:.0f}m/s TTI={tti:.0f}s wave={d['wave']}"
            f"{' ENGAGED' if d['status'] == 'ENGAGED' else ''}"
            f"{' DECOY' if d.get('classified_type') == 'decoy' else ''}"
        )

    # Launcher summary
    launcher_lines = []
    for lid, ls in launcher_state.items():
        amt = ls.get("rounds", ls.get("cycles", "?"))
        launcher_lines.append(f"  {lid}: {ls['status']} ({amt} remaining)")

    context = (
        f"Current tactical situation:\n"
        f"Wave: {scenario_wave}/5 | Defense: {defense_status} | "
        f"Stress: {operator_stress['level']:.0f}/100\n"
        f"Resources: {engagement_resources['interceptors']} interceptors, "
        f"{engagement_resources['jammer_cycles']} jammer cycles, "
        f"{engagement_resources['combined_salvos']} combined salvos\n"
        f"Sensors: Radar={sensor_health['radar']['strength']}%, "
        f"RF={sensor_health['rf']['strength']}%, "
        f"Acoustic={sensor_health['acoustic']['strength']}%\n"
        f"Costs: Defender=${cost_tracker['defender_total']:,.0f}, "
        f"Attacker=${cost_tracker['attacker_total']:,.0f}, "
        f"Exchange ratio={cost_tracker.get('exchange_ratio', 0):.0f}:1\n"
        f"Kills: {len([k for k in kill_log if k['result'] == 'KILL'])}, "
        f"Misses: {len([k for k in kill_log if k['result'] == 'MISS'])}\n"
        f"Launchers:\n" + ("\n".join(launcher_lines) if launcher_lines else "  None active") + "\n"
        f"Active threats ({len(tracking)}):\n" + ("\n".join(drone_lines) if drone_lines else "  None") + "\n\n"
        f"Operator question: {question}"
    )

    system = (
        "You are AEGIS, an AI tactical advisor running on NVIDIA DGX Spark edge hardware. "
        "You provide real-time decision support for counter-UAS operations. "
        "Use military tactical language. Reference specific drone IDs when relevant. "
        "Be direct and concise.\n\n"
        "Format responses with markdown for readability:\n"
        "- Use **bold** for threat IDs, launcher names, and key terms\n"
        "- Use a **Threat Assessment:** heading line, then a brief summary\n"
        "- Use a **Recommendation:** heading line with numbered steps or bullet points\n"
        "- Keep total response to 4-8 lines"
    )

    answer = await llm_chat(context, system=system)
    return JSONResponse({"question": question, "answer": answer})


@app.get("/api/swarm-analysis")
async def swarm_analysis():
    """LLM analyzes current swarm behavior patterns, with quantitative metrics."""
    tracking = [d for d in active_drones.values() if d["status"] == "TRACKING"]
    metrics = compute_swarm_metrics()

    if not tracking:
        return JSONResponse({
            "analysis": "No active threats detected in the airspace.",
            "metrics": {},
        })

    drone_summary = []
    for d in tracking:
        dist = math.sqrt(d["x"] ** 2 + d["y"] ** 2)
        bearing = math.degrees(math.atan2(d["y"], d["x"])) % 360
        spd = math.sqrt(d["vx"] ** 2 + d["vy"] ** 2)
        tti = dist / spd if spd > 0.5 else 9999
        drone_summary.append(
            f"  - {d['id']}: {d['classified_type']} ({d.get('rf_fingerprint', '?')}) | "
            f"threat={d['threat_score']:.0f} | dist={dist:.0f}m | bearing={bearing:.0f}deg | "
            f"speed={spd:.0f}m/s | alt={d['altitude']:.0f}m | TTI={tti:.0f}s | wave={d['wave']}"
        )

    prompt = (
        f"You are AEGIS, analyzing a multi-drone attack on a forward operating base.\n"
        f"Active wave: {scenario_wave}/5\n"
        f"Defense status: {defense_status}\n"
        f"Sensor health: Radar={sensor_health['radar']['strength']}%, "
        f"RF={sensor_health['rf']['strength']}%, Acoustic={sensor_health['acoustic']['strength']}%\n"
        f"Resources: {engagement_resources['interceptors']} interceptors, "
        f"{engagement_resources['jammer_cycles']} jammer cycles, "
        f"{engagement_resources['combined_salvos']} combined salvos\n"
        f"Swarm metrics: density={metrics.get('swarm_density_m', 0)}m, "
        f"vectors={metrics.get('attack_vectors', 0)}, "
        f"saturation={metrics.get('saturation_ratio', 0):.1f}, "
        f"min TTI={metrics.get('min_tti_seconds', 9999):.0f}s, "
        f"RF-silent={metrics.get('rf_silent_count', 0)}\n"
        f"Active threats ({len(tracking)}):\n" + "\n".join(drone_summary) + "\n\n"
        f"Kills so far: {len([k for k in kill_log if k['result'] == 'KILL'])}\n"
        f"Misses: {len([k for k in kill_log if k['result'] == 'MISS'])}\n\n"
        f"Analyze the swarm's coordination patterns, identify the most dangerous "
        f"threats, recommend priority engagements and methods. Note any RF-silent targets "
        f"that require kinetic response. Use concise military language. 3-4 sentences max."
    )
    analysis = await llm_chat(prompt, system="You are AEGIS, a military Counter-UAS AI system.")

    await db_save_threat_analysis("swarm_analysis", analysis,
                                  model_used=LITELLM_MODEL,
                                  confidence=None)

    return JSONResponse({
        "analysis": analysis,
        "metrics": metrics,
        "active_count": len(tracking),
        "wave": scenario_wave,
    })


@app.get("/api/after-action")
async def after_action_report():
    """Generate an after-action report via LLM, with data from DB if available."""
    total = len(active_drones)
    kills = len([k for k in kill_log if k["result"] == "KILL"])
    misses = len([k for k in kill_log if k["result"] == "MISS"])
    escaped = sum(1 for d in active_drones.values() if d["status"] == "ESCAPED")
    impacts = sum(1 for d in active_drones.values() if d["status"] == "IMPACT")
    neutralized = sum(1 for d in active_drones.values() if d["status"] == "NEUTRALIZED")

    db_engagements = []
    if db_pool:
        try:
            async with db_pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT * FROM engagements ORDER BY timestamp DESC LIMIT 200")
                for r in rows:
                    db_engagements.append({
                        "drone_id": r["drone_id"],
                        "weapon_system": r["weapon_system"],
                        "result": r["result"],
                        "range": r["engagement_range"],
                        "timestamp": r["timestamp"].isoformat(),
                    })
                if total == 0:
                    total = await conn.fetchval(
                        "SELECT COUNT(*) FROM drones WHERE status != 'INTEL'") or 0
                    neutralized = await conn.fetchval(
                        "SELECT COUNT(*) FROM drones WHERE status = 'NEUTRALIZED'") or 0
                    escaped = await conn.fetchval(
                        "SELECT COUNT(*) FROM drones WHERE status = 'ESCAPED'") or 0
                    impacts = await conn.fetchval(
                        "SELECT COUNT(*) FROM drones WHERE status = 'IMPACT'") or 0
                    kills = await conn.fetchval(
                        "SELECT COUNT(*) FROM engagements WHERE result = 'KILL'") or 0
                    misses = await conn.fetchval(
                        "SELECT COUNT(*) FROM engagements WHERE result = 'MISS'") or 0
        except Exception as e:
            logger.warning("after_action DB query failed: %s", e)

    correct = sum(1 for d in active_drones.values() if d["classified_type"] == d["true_type"])
    accuracy = correct / total * 100 if total > 0 else 0

    kill_methods = {}
    for k in kill_log:
        if k["result"] == "KILL":
            kill_methods[k["method"]] = kill_methods.get(k["method"], 0) + 1

    # Resource usage
    resources_used = {
        "interceptors_fired": INITIAL_RESOURCES["interceptors"] - engagement_resources["interceptors"],
        "jammer_cycles_used": INITIAL_RESOURCES["jammer_cycles"] - engagement_resources["jammer_cycles"],
        "combined_salvos_used": INITIAL_RESOURCES["combined_salvos"] - engagement_resources["combined_salvos"],
    }

    # Drone type breakdown
    type_counts = {}
    for d in active_drones.values():
        t = d["true_type"]
        type_counts[t] = type_counts.get(t, 0) + 1

    prompt = (
        f"Generate a concise military after-action report for OPERATION HIVE STORM.\n\n"
        f"STATISTICS:\n"
        f"- Total threats detected: {total}\n"
        f"- Drone types: {json.dumps(type_counts)}\n"
        f"- Neutralized: {neutralized} ({kills} kills, {misses} misses)\n"
        f"- Escaped: {escaped}\n"
        f"- Base impacts: {impacts}\n"
        + (f"- Kill rate: {kills / total * 100:.0f}%\n" if total > 0 else "")
        + f"- ML Classification accuracy: {accuracy:.0f}%\n"
        f"- Kill methods: {json.dumps(kill_methods)}\n"
        f"- Waves engaged: {scenario_wave}/5\n"
        f"- Resources expended: {json.dumps(resources_used)}\n"
        f"- Sensor degradation peak: Radar {65}%, RF {40}% (EW attack wave 3)\n"
        f"- Advanced threats (wave 5): fiber-optic and autonomous drones encountered\n"
        f"- Defender total cost: ${cost_tracker['defender_total']:,}\n"
        f"- Attacker losses: ${cost_tracker['attacker_total']:,}\n"
        f"- Exchange ratio: {cost_tracker['exchange_ratio']}:1 (defender:attacker)\n"
        f"- Peak operator stress: {round(operator_stress['level'], 1)}/100\n"
        f"- Launcher status: {json.dumps({lid: ls['status'] for lid, ls in launcher_state.items()})}\n"
        + (f"- DB engagement records: {len(db_engagements)}\n" if db_engagements else "")
        + f"\nFormat as a brief military AAR in markdown with: "
        f"## Situation, ## Engagement Summary, ## Resource Expenditure, "
        f"## Lessons Learned, and ## Recommendations. "
        f"Use bullet lists, bold for key metrics, and tables where appropriate. Keep under 300 words."
    )
    report = await llm_chat(prompt, system="You are AEGIS generating a formal after-action report.")

    await db_save_threat_analysis("after_action_report", report,
                                  model_used=LITELLM_MODEL)

    return JSONResponse({
        "report": report,
        "stats": {
            "total": total,
            "neutralized": neutralized,
            "escaped": escaped,
            "impacts": impacts,
            "kills": kills,
            "misses": misses,
            "accuracy": round(accuracy, 1),
            "kill_methods": kill_methods,
            "resources_used": resources_used,
            "type_counts": type_counts,
        },
        "db_engagements": db_engagements[:20],
    })


@app.get("/api/ml-metrics")
async def get_ml_metrics():
    """Return ML inference pipeline metrics."""
    return JSONResponse(_get_ml_metrics_snapshot())


@app.get("/api/status")
async def get_status():
    """Current system status."""
    db_status = "connected" if db_pool and not db_pool._closed else "disconnected"
    return JSONResponse({
        "scenario_active": scenario_active,
        "defense_status": defense_status,
        "sensors": sensor_health,
        "resources": engagement_resources,
        "wave": scenario_wave,
        "total_waves": 5,
        "active_drones": sum(1 for d in active_drones.values() if d["status"] == "TRACKING"),
        "total_drones": len(active_drones),
        "kills": len([k for k in kill_log if k["result"] == "KILL"]),
        "database": db_status,
        "ml_metrics": _get_ml_metrics_snapshot(),
    })
