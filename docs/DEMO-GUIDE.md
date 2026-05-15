# AEGIS -- Counter-UAS Defense -- Demo Guide

## Overview

AEGIS (Adaptive Engagement and Guided Intercept System) is a counter-unmanned aerial system (C-UAS) defense demonstration running on the NVIDIA DGX Spark edge platform. It uses real scikit-learn ML models for drone classification, trajectory prediction, and threat scoring against a simulated multi-wave drone swarm attack on a forward operating base.

This guide grounds the demo in the reality of modern counter-UAS operations -- the actual hardware, sensors, protocols, defeat mechanisms, and tactics that exist today on real battlefields and in real integrated air defense systems.

---

## The Real-World Problem

### Why C-UAS Matters Now

The proliferation of low-cost commercial and military drones has created an asymmetric threat that overwhelms traditional air defense systems designed for conventional aircraft. A $500 FPV drone carrying a modified RPG warhead can destroy a $10M armored vehicle. A coordinated swarm of 20 drones can saturate point defenses designed for one or two incoming threats.

**Ukraine (2024-2025) proved this decisively:**
- Over 50% of FPV attack drones are defeated by electronic warfare (jamming), but the other half get through
- Russia deployed fiber-optic guided drones (20+ km range) that are completely immune to RF jamming
- Autonomous visual navigation drones using neural networks bypass GPS denial entirely
- Operation "Spiderweb" (June 2025) demonstrated FPV drone strikes succeeding under intense EW conditions
- Both sides produce 100,000+ drones per month -- the threat is industrial-scale

**The core challenge**: human operators cannot manually detect, classify, track, prioritize, and engage dozens of simultaneous small drone threats in the 30-90 seconds available before impact. AI/ML at the edge is the only viable approach.

---

## Real-World C-UAS Hardware & Sensors

### What a Real C-UAS System Looks Like

A deployed C-UAS installation integrates multiple sensor modalities because no single sensor can reliably detect all drone types in all conditions. AEGIS simulates the fusion of four sensor types that map directly to real fielded hardware:

### 1. Radar -- Primary Detection & Tracking

**What it does**: Emits RF energy and measures reflections to determine range, bearing, altitude, and velocity of airborne objects. Counter-UAS radars are specifically tuned to detect small, slow, low-altitude targets that conventional air defense radars filter out as clutter.

**Real systems**:
| System | Manufacturer | Range | Notes |
|--------|-------------|-------|-------|
| Blighter A800 3D | Blighter Surveillance | 10+ km | FMCW radar, part of AUDS system, tracks targets with RCS as small as 0.01 m² |
| EchoGuard | Echodyne | 3 km | MESA (metamaterial) phased array, 120° FOV, 4D tracking |
| FLIR Ranger R8SS-3D | Teledyne FLIR | 5+ km | X-band 3D surveillance radar, 90° elevation coverage |
| Robin Radar IRIS | Robin Radar | 5 km | Micro-Doppler classification distinguishes drones from birds by rotor signature |
| Fortem TrueView R50 | Fortem Technologies | 8 km | AI radar, tracks 500+ simultaneous targets, guides DroneHunter interceptor |

**Key physics**: Small drones have radar cross sections (RCS) of 0.01-0.1 m² (a bird is ~0.01 m², a person is ~1 m²). Detecting objects this small at range requires:
- High PRF (pulse repetition frequency) for Doppler processing
- Micro-Doppler analysis to identify rotor blade modulation (unique to multi-rotor drones)
- CFAR (Constant False Alarm Rate) processing to separate targets from ground clutter
- Elevation coverage down to 0° for terrain-following FPV drones

**In AEGIS**: The radar sensor provides primary detection at 3000m, tracks range/bearing/velocity, and feeds RCS measurements to the ML classifier. During Wave 3 (EW drones), radar strength degrades to 65% -- modeling the real effect of active jamming on radar receivers.

### 2. RF Detection & Direction Finding -- Passive SIGINT

**What it does**: Passively listens for RF emissions from the drone's command-and-control (C2) link, video downlink, or Remote ID broadcast. Does not emit energy (completely covert). Can determine bearing via antenna arrays, and identify drone type via RF fingerprinting.

**Real systems**:
| System | Manufacturer | Range | Notes |
|--------|-------------|-------|-------|
| DedroneTracker | Dedrone (Axon) | 5+ km | ML-based RF detection, classifies 300+ drone models by RF signature |
| DroneShield DroneSentry | DroneShield | 5 km | Multi-sensor, RF detection + direction finding + AI classification |
| CRFS RFeye Node | CRFS | 10+ km | Wideband RF receiver (9 kHz - 40 GHz), geolocation via TDOA |
| Rohde & Schwarz ARDRONIS | R&S | 5+ km | Detects and classifies drone C2 links, identifies pilot location |
| AeroScope (legacy) | DJI | 50 km | Passive receiver for DJI DroneID protocol (proprietary) |

**Key frequencies monitored**:
| Band | Frequency | Used For |
|------|-----------|----------|
| ISM 433 MHz | 433.05-434.79 MHz | Long-range telemetry (LoRa-based drones) |
| ISM 900 MHz | 902-928 MHz | Some drone C2 links (Crossfire, ExpressLRS) |
| WiFi 2.4 GHz | 2.400-2.4835 GHz | Most consumer drone C2 (DJI, WiFi-based drones) |
| WiFi 5 GHz | 5.150-5.875 GHz | HD video downlink, some C2 links |
| 5.8 GHz FPV | 5.650-5.950 GHz | Analog/digital FPV video (racing/attack drones) |
| GPS L1 | 1575.42 MHz | Navigation (target for spoofing) |
| GPS L2 | 1227.60 MHz | Precision navigation |
| Remote ID | 2.4 GHz BLE/WiFi | Regulatory broadcast (Bluetooth 5.0 Long Range or WiFi Beacon) |

**RF fingerprinting**: Every drone model has a unique RF emission profile -- modulation scheme, bandwidth, hopping pattern, burst timing, power level. ML classifiers trained on these signatures can identify specific drone models (e.g., distinguish a DJI Mavic 3 from a custom FPV build) with >90% accuracy.

**DJI DroneID**: DJI drones broadcast an unencrypted RF beacon containing GPS position of both the drone and the operator. This can be received with commodity SDR hardware (RTL-SDR, HackRF) and decoded with open-source tools. This is the easiest drone to detect and track.

**In AEGIS**: The RF sensor measures emission strength (0-1.0 scale) which varies by drone type. EW drones have the highest RF signature (0.9-1.0) due to active jamming emissions. During Wave 3, the RF sensor itself degrades to 40% as hostile jamming overwhelms the receiver's dynamic range.

### 3. Electro-Optical / Infrared (EO/IR) -- Visual Confirmation

**What it does**: Uses cameras (visible light and thermal infrared) on motorized pan-tilt-zoom (PTZ) mounts to visually detect, track, and classify drones. EO/IR provides positive identification -- the human operator (or AI) can actually see what the target is.

**Real systems**:
| System | Manufacturer | Range | Notes |
|--------|-------------|-------|-------|
| SPOTTER mkII | Hensoldt | 5+ km | Cooled MWIR thermal + HD daylight camera, auto-tracking |
| FLIR Ranger HDC MR | Teledyne FLIR | 20+ km | Long-range HD surveillance, cued by radar |
| Moog SkyView | Moog | 3+ km | AI-powered auto-detection and classification |

**Why thermal matters**: Drone motors and batteries generate heat (especially under load). Even at night or in fog, a thermal camera can detect the heat signature of a drone's motors, battery, and exhaust. Thermal is particularly effective against FPV drones which run motors at high power during attack runs.

**AI classification**: Modern EO/IR systems use convolutional neural networks (CNNs) to automatically detect and classify drones in the camera feed, distinguishing them from birds, aircraft, and other objects. This is where GPU-accelerated edge inference (like on DGX Spark) adds real value.

**In AEGIS**: The optical sensor is modeled as always-on with 100% strength (EW jamming doesn't affect cameras). Optical sensors are the backup when radar and RF are degraded during EW attack.

### 4. Acoustic Sensors -- Passive Audio Detection

**What it does**: Microphone arrays detect the distinctive sound signature of drone propellers. Multi-rotor drones produce a characteristic broadband noise with harmonic peaks corresponding to propeller RPM and blade-pass frequency.

**Real systems**:
| System | Manufacturer | Range | Notes |
|--------|-------------|-------|-------|
| DroneShield DroneOPTICS | DroneShield | 500m-1km | Acoustic detection module integrated with RF/radar |
| Squarehead DISCOVAIR | Squarehead Technology | 500m | 128-microphone spherical array, 3D bearing estimation |
| Thales CAS | Thales | 500m | Combined acoustic/optical sensor for short-range detection |

**Limitations**: Acoustic detection has the shortest range (typically <1 km), is degraded by ambient noise (wind, traffic, gunfire), and is slowest to classify. However, it's completely passive, works against RF-silent drones (fiber-optic or autonomous), and can detect drones that evade radar (terrain masking) and RF (no emissions).

**In AEGIS**: Acoustic signature ranges from 0.1-0.9 across drone types. FPV attack drones have high acoustic signatures (0.6-0.9) due to aggressive motor RPM. EW drones are quieter (0.2-0.5).

### 5. What You Could Actually Run on a DGX Spark

The DGX Spark (GB10) has real hardware that could support elements of a C-UAS sensor fusion system:

| Capability | Hardware | Notes |
|-----------|----------|-------|
| RF detection | HackRF One + RTL-SDR | Already on the demo system. Can receive drone C2 signals at 2.4/5.8 GHz, decode DJI DroneID, detect FPV video downlinks |
| RF spectrum analysis | HackRF sweep mode | Already demonstrated in SIGINT demo. Can scan for drone emissions across bands |
| Signal classification | GPU + scikit-learn/PyTorch | ML classification of RF signatures -- exactly what AEGIS demonstrates |
| Video analytics | NVIDIA GPU + TensorRT | Real-time drone detection in camera feeds using object detection models (YOLO, etc.) |
| Acoustic analysis | USB microphone array | FFT-based propeller noise detection and classification |
| Sensor fusion | CPU/GPU + custom software | Fusing multi-sensor tracks into unified threat picture -- this is AEGIS's core function |
| Trajectory prediction | GPU + ML models | Real-time position extrapolation -- demonstrated with GradientBoosting in AEGIS |

**What you cannot do on DGX Spark**: Actually jam or spoof signals (requires RF transmitter hardware + legal authorization), fire kinetic weapons, or operate radar (requires dedicated radar hardware). These are modeled in the simulation.

---

## The C-UAS Kill Chain

### Find → Fix → Track → Target → Engage → Assess (F2T2EA)

The counter-UAS kill chain follows the same doctrinal framework as conventional air defense, adapted for the unique challenges of small UAS:

```
┌─────────────────────────────────────────────────────────────────────┐
│                     C-UAS KILL CHAIN                                │
│                                                                     │
│  FIND ──► FIX ──► TRACK ──► TARGET ──► ENGAGE ──► ASSESS          │
│   │        │        │         │          │          │               │
│   │        │        │         │          │          │               │
│  Detect   Locate   Maintain  Classify   Apply      Evaluate        │
│  anomaly  in 3D    custody   & decide   effects    outcome         │
│           space    over time  ROE                   BDA             │
│                                                                     │
│  Sensors: Radar, RF, EO/IR, Acoustic                               │
│  Time budget: 30-90 seconds for Group 1-2 UAS                     │
│  Decision: Automated (AI) or Human-on-the-loop                     │
└─────────────────────────────────────────────────────────────────────┘
```

#### Stage 1: FIND (Detection)
**Objective**: Initial detection of a potential airborne threat.
**Sensors**: Radar (primary, 3-10+ km), RF detection (passive, 5+ km), acoustic (<1 km).
**Challenge**: Distinguishing drones from birds, ground vehicles, and atmospheric clutter. Small RCS (0.01 m²) makes radar detection difficult. A Robin Radar study found micro-Doppler rotor signature analysis reduces false alarms by 80%.
**AEGIS mapping**: Drones spawn at detection range (3000m). The RandomForest classifier begins classification immediately upon detection using 5 sensor features.

#### Stage 2: FIX (Localization)
**Objective**: Determine precise 3D position (range, bearing, altitude).
**Method**: Radar provides range/bearing/altitude directly. RF direction finding provides bearing only (requires triangulation from multiple receivers for range). Acoustic provides bearing from microphone array.
**Challenge**: Low-altitude FPV drones (2-30m AGL) are often masked by terrain and clutter. Multi-path reflections create ghost tracks.
**AEGIS mapping**: Each drone has precise x, y, altitude coordinates updated every 500ms.

#### Stage 3: TRACK (Custody)
**Objective**: Maintain continuous tracking to build engagement-quality track.
**Method**: Kalman filtering or multi-hypothesis tracking (MHT) to maintain track through missed detections, sensor handoffs, and maneuvers.
**Challenge**: FPV drones maneuver aggressively (3-6g turns). Swarms create track-to-track association problems. Sensor degradation from EW breaks tracks.
**AEGIS mapping**: Position history (up to 20 points) maintained per drone. GradientBoosting trajectory prediction extrapolates 10 steps ahead. Evasive drones add random velocity perturbations.

#### Stage 4: TARGET (Classification & Decision)
**Objective**: Classify drone type, assess threat level, select engagement method, obtain authorization.
**Method**: ML classification from sensor fusion (RF signature, RCS, speed, altitude, flight pattern). Threat scoring combines proximity, velocity toward defended asset, drone type, and classification confidence.
**Decision factors**:
- **Drone type**: FPV attack (immediate lethal threat) > EW (degrades defenses) > Recon (intelligence gathering) > Decoy (waste of engagement resources)
- **Range**: Prioritize drones inside engagement envelope
- **Trajectory**: Drones heading directly at defended assets get priority
- **ROE**: Rules of engagement may restrict certain defeat methods in urban/civilian areas
**AEGIS mapping**: DecisionTreeRegressor scores threats 0-100. Users manually select engagement method (KINETIC/ELECTRONIC/COMBINED). LLM provides tactical rationale.

#### Stage 5: ENGAGE (Apply Effects)
**Objective**: Defeat the threat using kinetic or non-kinetic means.
**Methods**: See "Real Defeat Mechanisms" section below.
**Challenge**: Engagement time is critical. A 50 m/s FPV drone crosses 1200m engagement range in 24 seconds. Multiple simultaneous engagements required against swarms. Overkill wastes limited resources.
**AEGIS mapping**: Engagement resolution with method-dependent success rates and timing. Evasive drones reduce success by 15%.

#### Stage 6: ASSESS (Battle Damage Assessment)
**Objective**: Confirm the threat was neutralized. Determine if re-engagement is needed.
**Method**: EO/IR visual confirmation of kill. Radar track termination. RF emission cessation.
**Challenge**: Some defeat methods (jamming) cause temporary loss of control, not destruction -- drone may recover. Spoofed drones may appear neutralized but are actually redirected.
**AEGIS mapping**: Kill/miss results with after-action report. LLM generates assessment of engagement effectiveness.

---

## Real Defeat Mechanisms

### Non-Kinetic (Electronic Warfare)

#### RF Jamming
**How it works**: Transmit high-power RF energy on the drone's C2 and video link frequencies to overpower the legitimate signal from the operator's controller. The drone loses its control link.

**Jamming types**:
| Type | Method | Pros | Cons |
|------|--------|------|------|
| Barrage | Broadband noise across 2.4 + 5.8 GHz | Defeats unknown protocols | High power, jams friendly systems |
| Spot/Targeted | Focused energy on detected C2 frequency | Lower power, surgical | Must identify frequency first |
| Reactive | Detect → identify → jam specific signal | Minimizes collateral EW effects | Requires real-time signal analysis |
| Sweep | Cycle through known drone frequencies | Good coverage | Gaps in coverage during sweep |

**What happens when jammed**: Most consumer drones enter a failsafe mode:
- **DJI**: Return-to-home (RTH), hover in place, or land
- **ArduPilot/PX4**: Configurable -- RTH, land, continue mission (if waypoints loaded)
- **FPV (manual)**: Immediate loss of control, crashes within seconds

**Real systems**: DroneShield DroneGun (handheld, 1 km), SkyFence (perimeter), Dedrone DefendRF.

**Limitations**: Useless against autonomous drones (no C2 link to jam), fiber-optic guided drones, or drones with anti-jam frequency hopping. Also jams friendly communications and may violate spectrum regulations.

**In AEGIS**: ELECTRONIC engagement method. 70% success rate (lower than kinetic because some drones have jam-resistant features). 4.5s engagement time represents the detect-identify-jam cycle.

#### GPS Spoofing
**How it works**: Broadcast false GPS signals that overpower the real GPS constellation. The drone's navigation system reports incorrect position, causing it to fly off-course, return to a spoofed "home" location, or land.

**Technique**: Start by broadcasting signals synchronized with real GPS (so the receiver locks on), then gradually introduce position offsets to steer the drone without triggering anomaly detection.

**Effectiveness**: Highly effective against reconnaissance drones that depend on GPS waypoint navigation. Less effective against FPV drones (pilot uses video feed, not GPS, for terminal guidance). Ukraine experience shows spoofing is used extensively to redirect reconnaissance drones into ambush zones.

**Real systems**: GPS spoofing is classified in most military contexts. Commercial research (GPSPATRON) demonstrates multi-band spoofing at L1 (1575.42 MHz) and L2 (1227.60 MHz).

**In AEGIS**: Modeled as part of the ELECTRONIC engagement method. Particularly effective against commercial_recon drones.

#### Cyber / Protocol Exploitation
**How it works**: Exploit vulnerabilities in drone communication protocols to inject commands, deauthenticate the operator, or take control.

**Known vulnerabilities**:
| Protocol | Vulnerability | Attack |
|----------|--------------|--------|
| MAVLink (ArduPilot/PX4) | No authentication or encryption in v1. Plaintext commands over UDP. | Inject MAVLink COMMAND_LONG messages to force RTH, disarm motors, or change flight mode. NDSS paper demonstrated false injection attacks. |
| DJI OcuSync | DroneID broadcast is unencrypted | Receive drone + operator GPS position. No known C2 injection. |
| WiFi-based drones | Standard 802.11 deauth vulnerability | Deauthentication attack severs WiFi C2 link. Drone enters failsafe. |
| Analog FPV | Unencrypted video downlink | Intercept video feed (intelligence value). No control channel attack possible. |
| ExpressLRS / Crossfire | Proprietary FHSS | Difficult to jam (fast frequency hopping), very difficult to inject |

**Real tools**: Damn Vulnerable Drone (intentionally vulnerable MAVLink simulator for training), various SDR-based research tools.

**In AEGIS**: Cyber exploitation is abstracted into the ELECTRONIC engagement method. The LLM narration may reference protocol-specific attacks when describing engagement rationale.

### Kinetic (Physical Destruction/Capture)

#### Interceptor Drones
**How it works**: Launch a fast, agile counter-drone that autonomously pursues and physically captures or destroys the target.

**Real systems**:
| System | Method | Range | Success Rate |
|--------|--------|-------|-------------|
| Fortem DroneHunter F700 | Radar-guided, fires net to capture | 8 km | >90% (4,500+ captures) |
| Anduril Anvil | Autonomous kamikaze interceptor | 3+ km | High (terminal guidance) |
| CACI CORIAN | Counter-swarm interceptor | Classified | Multi-target capable |

**Advantages**: Works against autonomous and fiber-optic drones (physical interception doesn't care about C2 method). Can tow captured drones for forensic analysis.

**In AEGIS**: KINETIC engagement method. 85% success rate, 3.0s engagement time (representing missile/interceptor flight time to target).

#### Directed Energy
**How it works**: Use concentrated energy (laser or high-power microwave) to physically damage the drone's electronics, sensors, or structure.

**Real systems**:
| System | Type | Range | Notes |
|--------|------|-------|-------|
| Raytheon HELWS | High-energy laser | 1+ km | Burns through drone structure in 3-5 seconds. Deployed to CENTCOM in 2020. |
| AFRL THOR | High-power microwave | 1+ km | Fries electronics, can defeat swarms (wide beam). |
| BlueHalo LOCUST | Laser | 2+ km | Counter-swarm capable, unlimited magazine depth |

**Advantages**: Speed-of-light engagement (no flight time), very low cost-per-shot ($1-$10 vs. $100K+ for missiles), unlimited magazine (limited only by power supply), effective against swarms.

**Limitations**: Atmospheric attenuation (rain, fog, dust), requires sustained dwell on target, power generation requirements, eye safety.

#### Conventional Kinetic
**How it works**: Shoot the drone with guns, missiles, nets, or other projectiles.

**Real systems**:
| System | Method | Range | Notes |
|--------|--------|-------|-------|
| Raytheon Coyote Block 2+ | Expendable missile | 10+ km | Warhead optimized for drone-sized targets, guided by Ku-band seeker |
| MADIS | 30mm cannon + Stinger + EW | 5+ km | Marine Corps mobile C-UAS on JLTV |
| LIDS | Stinger missile + EW + radar | 8+ km | Army integrated system |
| SkyWall 300 | Compressed air net launcher | 200m | Non-lethal capture, parachute recovery |
| Shotgun (12ga) | Specialized drone-shot shells | 50-75m | Last-resort close defense |

**In AEGIS**: COMBINED engagement method (kinetic + electronic). 92% success rate (highest) but longest engagement time (5.0s) because it requires both EW effects and kinetic prosecution.

---

## Drone Threat Taxonomy

### Group Classification (DoD Standard)

| Group | Weight | Altitude | Speed | Examples | Threat Level |
|-------|--------|----------|-------|----------|-------------|
| Group 1 | <20 lbs | <1,200 ft AGL | <100 kts | DJI Mavic, FPV racing drones, commercial quads | HIGH (ubiquitous, hard to detect) |
| Group 2 | 21-55 lbs | <3,500 ft AGL | <250 kts | ScanEagle, Switchblade 300, Puma | HIGH (precision strike capable) |
| Group 3 | 55-1,320 lbs | <18,000 ft MSL | <250 kts | Shadow, Bayraktar TB2 | MEDIUM (larger = easier to detect) |
| Group 4 | >1,320 lbs | <18,000 ft MSL | Any | Reaper, Global Hawk | LOW (conventional AD applies) |
| Group 5 | >1,320 lbs | >18,000 ft MSL | Any | RQ-4, strategic UAS | LOW (conventional AD applies) |

**AEGIS focuses on Group 1-2** -- the hardest to defend against because they are small, cheap, fast, numerous, and fly below conventional radar coverage.

### AEGIS Drone Types (Mapped to Reality)

| AEGIS Type | Real-World Analog | Speed | Altitude | RCS | Signature | Threat |
|-----------|-------------------|-------|----------|-----|-----------|--------|
| `commercial_recon` | DJI Mavic 3, Matrice 300 | 8-18 m/s | 80-200m | 0.05-0.15 m² | Strong 2.4 GHz, OcuSync video, DroneID broadcast | ISR, target acquisition |
| `fpv_attack` | Custom FPV with PG-7 warhead | 25-55 m/s | 2-30m | 0.01-0.05 m² | 5.8 GHz analog video, brief C2 bursts | Kinetic kill, kamikaze |
| `ew_drone` | Modified quad with jammer payload | 10-25 m/s | 40-120m | 0.08-0.20 m² | Very high RF (broadband noise emission) | Sensor degradation, denial |
| `decoy` | Cheap quad with radar reflectors | 5-40 m/s | 10-150m | 0.10-0.40 m² (enhanced) | Moderate RF, designed to attract fire | Resource exhaustion |
| `unknown` | Novel/modified/DIY platform | Variable | Variable | Variable | Unpredictable | Requires manual classification |

---

## Layered Defense Architecture

### Real-World Defense Zones

Modern C-UAS systems employ concentric defense zones, each with appropriate sensors and engagement systems:

```
┌───────────────────────────────────────────────────┐
│                10+ km -- EARLY WARNING             │
│    Long-range radar, strategic RF monitoring       │
│    Detect large formations, assess intent          │
│  ┌─────────────────────────────────────────────┐  │
│  │           5-10 km -- OUTER DEFENSE           │  │
│  │   Track acquisition, classification begins   │  │
│  │   Long-range EW (GPS denial zone)            │  │
│  │  ┌─────────────────────────────────────┐    │  │
│  │  │       1-5 km -- ENGAGEMENT ZONE      │    │  │
│  │  │   Full sensor fusion, AI targeting   │    │  │
│  │  │   Kinetic + EW engagement            │    │  │
│  │  │  ┌─────────────────────────────┐    │    │  │
│  │  │  │    <1 km -- KILL ZONE        │    │    │  │
│  │  │  │  Last-ditch defense           │    │    │  │
│  │  │  │  Directed energy, SHORAD      │    │    │  │
│  │  │  │  ┌───────────────────┐       │    │    │  │
│  │  │  │  │   DEFENDED ASSET   │       │    │    │  │
│  │  │  │  │   (FOB / HVT)     │       │    │    │  │
│  │  │  │  └───────────────────┘       │    │    │  │
│  │  │  └─────────────────────────────┘    │    │  │
│  │  └─────────────────────────────────────┘    │  │
│  └─────────────────────────────────────────────┘  │
└───────────────────────────────────────────────────┘
```

### AEGIS Defense Zones

| Zone | Range | AEGIS Ring | Purpose |
|------|-------|-----------|---------|
| Detection | 3000m | Outer ring | First sensor contact, initial classification |
| Tracking | 2000m | Second ring | Track quality improves, trajectory prediction begins |
| Engagement | 1200m | Third ring | Engagement authorized, EW/kinetic effects applied |
| Kill Zone | 600m | Inner ring | Maximum priority, all available effectors, last chance |
| Base | 0m | Center | Impact = mission failure |

**Time-distance reality check**: An FPV drone at 50 m/s crosses from detection (3000m) to impact (0m) in **60 seconds**. From engagement range (1200m) to impact: **24 seconds**. This is why automated ML classification and threat scoring are essential -- human-only decision loops cannot process fast enough.

---

## Real TTPs: Counter-Swarm Tactics

### Threat Prioritization Matrix

When facing a mixed swarm (as in AEGIS Wave 4), defenders must prioritize engagement resources. The real-world prioritization follows this hierarchy:

| Priority | Drone Type | Rationale |
|----------|-----------|-----------|
| 1 (HIGHEST) | FPV Attack | Immediate lethal threat. 24-second engagement window. |
| 2 | EW Drone | Degrades your ability to detect and engage all other threats. Neutralize jammers to restore sensor capability. |
| 3 | Recon | Providing targeting data for follow-on attacks. Kill the eyes before they guide the weapons. |
| 4 (LOWEST) | Decoy | Designed to waste your engagement resources. Identify via ML classification and IGNORE. |

**Critical TTP**: Do NOT engage decoys. Every interceptor missile or jammer cycle spent on a decoy is one less available for real threats. This is exactly what the AEGIS ML classifier enables -- correctly identifying decoys saves engagement resources for actual threats.

### Counter-Swarm Specific Tactics

1. **Sector Defense**: Assign engagement systems to specific sectors rather than individual targets. Prevents multiple systems engaging the same drone while others approach uncontested.

2. **High-Value Target Screening**: Identify which drones are heading toward highest-value assets (command post, ammunition storage, fuel depot). Prioritize those tracks.

3. **EW First**: When EW drones are present, prioritize their neutralization. Restoring sensor health multiplies the effectiveness of all subsequent engagements.

4. **Kinetic on FPV, Electronic on Recon**: FPV drones are too fast and evasive for jamming to reliably work in time. Use kinetic intercept. Recon drones are slower, higher altitude, and more susceptible to jamming/spoofing.

5. **Reserve Management**: Don't expend all engagement resources on early waves. HIVE STORM's escalating wave structure is designed to probe defenses and exhaust resources before the main assault (Wave 4).

---

## Operation HIVE STORM -- Scenario Design Rationale

### Why This Scenario

HIVE STORM models a realistic escalating drone attack based on observed TTPs from Ukraine, the Middle East, and force-on-force exercises:

**Wave 1 -- Reconnaissance Probe** (5x commercial recon, from north)
- **Real analog**: Pre-attack ISR. Adversary sends cheap commercial drones to map defenses, identify high-value targets, and test response times.
- **Tactical purpose**: Force defenders to reveal their sensor capabilities and engagement envelope. Recon drones report back what defenses exist.
- **Correct response**: Engage selectively. Don't reveal all capabilities. Use EW to deny ISR data.

**Wave 2 -- FPV Attack** (8x FPV, from east)
- **Real analog**: First kinetic attack. FPV drones carry explosive payloads and kamikaze into targets.
- **Tactical purpose**: Direct damage to defended assets. Evasive maneuvers challenge tracking systems.
- **Correct response**: Kinetic engagement priority. FPV drones are too fast for jamming to be reliable. Interceptor drones or directed energy.

**Wave 3 -- Electronic Warfare** (4x EW drones, from southwest)
- **Real analog**: SEAD (Suppression of Enemy Air Defenses) adapted for C-UAS. Drones carry wideband jammers to degrade radar and RF detection.
- **Tactical purpose**: Blind the defenders' sensors to enable follow-on attack. Real EW drones have been observed broadcasting noise across 2-6 GHz to suppress both C2 links and radar.
- **Correct response**: Highest priority engagement. Every second the EW drones operate, sensor capability degrades further. Use EO/IR (unaffected by RF jamming) to maintain tracking. Kinetic engagement because EW-on-EW may be ineffective.

**Wave 4 -- Coordinated Swarm** (8x mixed types, all directions)
- **Real analog**: Main assault exploiting the confusion and sensor degradation caused by Waves 1-3. Mixed types force the classifier to work under degraded conditions.
- **Tactical purpose**: Saturate remaining defenses from all vectors simultaneously. Decoys waste engagement resources. FPV drones exploit gaps.
- **Correct response**: ML-assisted prioritization is critical. Correctly classify decoys to avoid wasting engagements. Focus kinetic effects on FPV threats. Ignore or electronic-engage recon/decoy.

### Engagement Method Selection Guide

| Drone Type | Recommended Method | Success Rate | Time | Rationale |
|-----------|-------------------|-------------|------|-----------|
| commercial_recon | ELECTRONIC | 70% | 4.5s | Slow, high-altitude, relies on GPS -- susceptible to jamming/spoofing |
| fpv_attack | KINETIC | 85% (-15% evasive) | 3.0s | Too fast for EW to be reliable. Must physically destroy. |
| ew_drone | KINETIC | 85% | 3.0s | EW drones are designed to resist jamming. Must use kinetic. |
| decoy | DO NOT ENGAGE | N/A | N/A | Waste of resources. ML classifier should deprioritize. |
| unknown | COMBINED | 92% (-15% evasive) | 5.0s | Unknown type warrants maximum effects. |

---

## Architecture

### System Components

- **Container**: `demo-aegis` -- single FastAPI application with ML model training at startup
- **Port**: 8080 (internal), exposed via Traefik at `/aegis`
- **Dependencies**: scikit-learn, numpy, LiteLLM gateway
- **Real-time Engine**: 500ms simulation tick loop for drone movement and engagement resolution
- **WebSocket**: Real-time drone positions, engagement status, and detection events
- **Database**: PostgreSQL (`aegis` database) for persistent drone tracks, engagements, sensor readings, and scenario state
- **Networking**: Standard Traefik middleware chain (proto-https, authentik-ext-auth, aegis-strip)

### Data Flow

```
Startup: Train 3 ML models on synthetic data
  |
  +--> RandomForestClassifier (drone type from 5 sensor features)
  +--> 2x GradientBoostingRegressor (trajectory X/Y from position history)
  +--> DecisionTreeRegressor (threat score from proximity/speed/heading/confidence)

Scenario Loop (500ms):
  Spawn drones --> Classify (RF) --> Track + Predict (GBR) --> Score (DT)
       |                                                         |
       +--> WebSocket broadcast -----> Browser (tactical map)    |
       |                                                         |
       +--> Engagement resolution (success chance by method)     |
       |                                                         |
       +--> Persist to PostgreSQL (drone tracks, sensor data)    |
                                                                 |
  User clicks "Engage" --> POST /api/engage/{id} ---------> LLM narration
                                                     (why this method is appropriate)
```

### AI/ML Models

| Model | Type | Purpose | Training Data | Details |
|-------|------|---------|---------------|---------|
| Drone Classifier | RandomForestClassifier | Classify drone type from sensor features | 2500 synthetic samples (500 per class, 5 features) | 100 trees, max_depth=12, 5 classes |
| Trajectory Predictor X | GradientBoostingRegressor | Predict next X position from 5-point history | 3000 synthetic trajectory segments | 80 estimators, max_depth=5 |
| Trajectory Predictor Y | GradientBoostingRegressor | Predict next Y position from 5-point history | 3000 synthetic trajectory segments | 80 estimators, max_depth=5 |
| Threat Scorer | DecisionTreeRegressor | Score threat 0-100 from proximity, speed, heading, confidence | 2000 synthetic threat scenarios | max_depth=10, composite formula |
| LLM (via LiteLLM) | GPT-OSS 20B | Engagement narration, swarm analysis, after-action reports | N/A | temperature=0.7, max_tokens=512 |

### Database Schema

| Table | Purpose |
|-------|---------|
| `drones` | All detected drones with classification, position, sensor signatures, status |
| `engagements` | Engagement log: weapon system, result, range, details |
| `attack_waves` | Wave definitions with status, timing, drone counts |
| `sensor_readings` | Raw sensor data per drone per detection event |
| `threat_analysis` | LLM-generated analyses and after-action reports |
| `scenario_state` | Current scenario phase, wave number, timing |

---

## User Interface

### Layout

- **Header**: AEGIS logo, defense status indicator (NORMAL/ELEVATED/HIGH/CRITICAL), wave counter
- **Tactical Display**: Top-down radar-style view centered on base (0,0) showing detection range rings at 3000m, 2000m, 1200m, and 600m
- **Drone Tracks**: Color-coded drone icons with predicted trajectory lines and threat score badges
- **Sensor Panel**: Real-time sensor health indicators (Radar, RF, Optical, Acoustic) with degradation during EW attack
- **Engagement Panel**: Active engagement timers, method indicators, success/fail outcomes
- **Stats Bar**: Active threats, engaged, neutralized, escaped, impacts, kill rate
- **Event Feed**: Detection alerts, wave announcements, engagement outcomes

### Visual Theme

- **Accent Color**: `#FF6B2B` (Tactical Orange)
- **Background**: Dark tactical display (`#0a0a12`)
- **Drone Colors**: Red (FPV attack), Orange (commercial recon), Purple (EW drone), Yellow (decoy), Gray (unknown)
- **Defense Status Colors**: Green (NORMAL), Yellow (ELEVATED), Orange (HIGH), Red (CRITICAL)
- **Range Rings**: Concentric circles at detection, tracking, engagement, and kill ranges

---

## Demo Walkthrough

### Setup Context (Before Starting)

Explain to the audience:

> "This is AEGIS -- a counter-UAS AI system running on an NVIDIA DGX Spark at the edge. In a real deployment, this node would be connected to radar, RF detectors, cameras, and acoustic sensors around a forward operating base. What you're about to see is the AI brain of the system -- the sensor fusion, ML classification, trajectory prediction, and threat scoring that would run in real-time on edge hardware.
>
> Three real scikit-learn models were trained at startup: a RandomForest classifier on 2,500 synthetic sensor samples to identify drone types, GradientBoosting regressors on 3,000 trajectory samples to predict flight paths, and a DecisionTree on 2,000 threat scenarios to score danger levels. These are real ML models, not simulations."

### Walkthrough Steps

1. **Open AEGIS**: Navigate to `/aegis`. The tactical display shows empty airspace with range rings at 3000m (detection), 2000m (tracking), 1200m (engagement), and 600m (kill zone).

2. **Start HIVE STORM**: Click "Start Scenario". Wave 1 begins -- 5 recon drones appear from the north.

3. **Explain Classification**: Point out the ML classification labels and confidence percentages. Note that some drones may be misclassified -- this is realistic. Real RF classifiers achieve 85-95% accuracy in controlled conditions, less in contested environments.

4. **Show Trajectory Prediction**: As drones accumulate position history (3+ points), predicted trajectory lines appear. Explain that in a real system, this uses Kalman filtering and multiple-hypothesis tracking. AEGIS uses gradient boosting trained on synthetic trajectories.

5. **First Engagements**: Click a recon drone and select ELECTRONIC engagement. Explain: "In reality, this would activate a targeted RF jammer on the drone's C2 frequency at 2.4 GHz. The drone loses its control link and enters failsafe -- either return-to-home or landing. We're applying jamming because recon drones are slow, GPS-dependent, and susceptible to electronic attack."

6. **Wave 2 -- FPV Attack**: 8 fast, low FPV drones from the east. Point out: "These are moving at 30-50 m/s at 2-30 meters altitude. In Ukraine, FPV drones carry modified RPG warheads and kamikaze into targets. At this speed, you have about 24 seconds from engagement range to impact. This is why ML automation is essential."

7. **Engage FPV with KINETIC**: Explain: "FPV drones are too fast and evasive for jamming to be reliable -- over 50% in Ukraine evade jammers. We use kinetic intercept -- in reality, this could be a Fortem DroneHunter net-capture interceptor, a Coyote missile, or directed-energy laser."

8. **Wave 3 -- EW Drones**: Watch sensor health degrade. "The adversary just deployed electronic warfare drones broadcasting wideband noise across our radar and RF bands. Radar drops to 65%, RF detection to 40%. This is real -- EW drones are the SEAD mission of the drone age. They blind your sensors to enable the main attack."

9. **Prioritize EW Kills**: "The correct response is to prioritize destroying EW drones immediately. Every second they operate, our entire defensive capability degrades. Notice we use KINETIC on EW drones -- you can't jam a jammer."

10. **Wave 4 -- Coordinated Swarm**: 8 mixed drones from all directions. "This is the main assault. Notice the decoys with intentionally large radar cross sections -- they're designed to waste our interceptors. The ML classifier identifies them so we can ignore them and focus kinetic effects on the real FPV threats."

11. **Request Swarm Analysis**: Click "Analyze Swarm". The LLM analyzes threat patterns and recommends priority engagements.

12. **After-Action Report**: After the scenario, generate the AAR. Discuss kill rate, classification accuracy, and lessons learned.

13. **Summary**: "Real ML models on real edge hardware. Classification in <1ms, trajectory prediction in <5ms, threat scoring in <1ms. No cloud dependency, no latency, no single point of failure. This is what C-UAS AI at the edge looks like."

---

## Key Talking Points for Audience Q&A

**"Is this connected to real sensors?"**
> No -- this is the AI/ML processing engine that would sit between real sensors and real effectors. The DGX Spark has a HackRF SDR that could detect real drone RF emissions, and the GPU could run real-time video analytics on camera feeds. The simulation demonstrates the sensor fusion and decision-making AI.

**"How fast do real C-UAS systems need to be?"**
> An FPV drone at 50 m/s crosses from detection (3 km) to impact in 60 seconds. From engagement range (1.2 km): 24 seconds. The AI needs to detect, classify, predict, score, and recommend engagement in under 10 seconds. AEGIS ML models run inference in <10ms combined.

**"What about autonomous drones that don't use RF?"**
> This is the hardest problem. Fiber-optic guided drones and autonomous visual navigation drones (emerging from Ukraine) cannot be jammed. They require kinetic intercept. Radar and EO/IR sensors can still detect them, but RF detection is blind. This is why multi-sensor fusion is essential.

**"Can you really classify drones by RF signature?"**
> Yes. Systems like Dedrone's DedroneTracker can identify 300+ specific drone models by their unique RF emission profile. Modulation scheme, bandwidth, hopping pattern, burst timing -- every drone model has a distinct fingerprint.

**"What about swarms of hundreds of drones?"**
> The Fortem TrueView radar can track 500+ simultaneous targets. The challenge is engagement capacity, not detection. This is where directed energy (lasers, HPM) becomes essential -- unlimited magazine depth and very low cost per shot. AEGIS demonstrates the prioritization AI that decides which targets to engage when you can't engage them all.

---

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | Main tactical display HTML page |
| POST | `/api/start` | Start the HIVE STORM scenario |
| POST | `/api/reset` | Reset scenario to initial state |
| POST | `/api/engage/{drone_id}?method=KINETIC` | Engage a drone (methods: KINETIC, ELECTRONIC, COMBINED) |
| GET | `/api/swarm-analysis` | AI analysis of current swarm coordination patterns |
| GET | `/api/after-action` | AI-generated after-action report with engagement statistics |
| GET | `/api/status` | Current system status (active drones, kills, wave, sensors) |
| GET | `/api/scenario` | Scenario state from database (waves, phase, timing) |
| GET | `/api/drones` | Query drones (live in-memory + database fallback) |
| WebSocket | `/ws` | Real-time drone positions, detections, engagements, kills, wave announcements |

---

## Technical Notes

- Route: `/aegis`
- Container: `demo-aegis`
- Port: 8080
- Database: PostgreSQL (`aegis` DB, shared demo-postgres instance)
- Accent Color: #FF6B2B (Tactical Orange)
- LiteLLM Model: gpt-oss:20b
- Simulation Tick: 500ms
- Detection Range: 3000m
- Tracking Range: 2000m
- Engagement Range: 1200m
- Kill Range: 600m
- Engagement success rates: KINETIC 85%, ELECTRONIC 70%, COMBINED 92% (reduced 15% for evasive drones)
- Engagement times: KINETIC 3.0s, ELECTRONIC 4.5s, COMBINED 5.0s
- Classifier features: speed, altitude, RCS, RF signature, acoustic signature
- Total scenario drones: 25 (5 + 8 + 4 + 8)
- ML training happens synchronously at startup via lifespan handler
- Database persistence: drone positions every 5s (10 ticks), engagements and sensor readings immediately

---

## References

- [Dedrone Counter-Drone Comprehensive Guide](https://www.dedrone.com/white-papers/counter-uas)
- [10 Types of Counter-drone Technology (Robin Radar)](https://www.robinradar.com/resources/10-counter-drone-technologies-to-detect-and-stop-drones-today)
- [C-UAS Kill Chain Analysis (DTIC)](https://apps.dtic.mil/sti/trecms/pdf/AD1164485.pdf)
- [Fortem DroneHunter F700](https://fortemtech.com/products/dronehunter-f700/)
- [DroneShield Products](https://www.droneshield.com/products-dismounted)
- [Ukraine Autonomous Killer Drones (IEEE Spectrum)](https://spectrum.ieee.org/ukraine-killer-drones)
- [Drone Warfare in Ukraine 2024-2025](https://ts2.tech/en/drone-warfare-and-developments-in-ukraine-2024-2025/)
- [MAVLink Protocol Vulnerabilities (NDSS)](https://www.ndss-symposium.org/wp-content/uploads/autosec2021_23036_paper.pdf)
- [OWASP Drone Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Drone_Security_Cheat_Sheet.html)
- [Layered Drone Defence Strategy (Nordic Clays)](https://nordicclays.eu/blogs/drone-defence-training/layered-drone-defence)
- [DJI DroneID Detection with SDR](https://www.rtl-sdr.com/tag/droneid/)
- [RF Drone Detection (GitHub)](https://github.com/tesorrells/RF-Drone-Detection)
- [Counter-UAS Field Validation (IJMEEIA)](https://matjournals.net/engineering/index.php/IJMEEIA/article/view/2959)
- [FPV Drone Tactics & Countermeasures](https://www.endoacustica.com/fpv-drone-tactics.php)
- [GPS Spoofing in Russia-Ukraine War (TechRxiv)](https://www.techrxiv.org/doi/full/10.36227/techrxiv.175203757.71749390/v1)
