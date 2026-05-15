/**
 * AEGIS Counter-UAS — Radar Sweep, RF Spectrum, and Tactical Airspace Renderers.
 *
 * Three canvas renderers:
 *   1. RadarSweep — circular PPI radar with rotating beam and blips
 *   2. RFSpectrum — animated RF spectrum waterfall display
 *   3. AirspaceMap — top-down tactical view with defense zones, drone icons, trajectories
 */

// ── Radar Sweep (PPI) ──────────────────────────────────────────

class RadarSweep {
    constructor(canvasId) {
        this.canvas = document.getElementById(canvasId);
        this.ctx = this.canvas.getContext('2d');
        this.angle = 0;
        this.rotationSpeed = 0.02; // radians per frame
        this.blips = []; // {x, y, age, type, threat}
        this.trails = []; // fading sweep trail
        this.dpr = window.devicePixelRatio || 1;
        this._resize();
        this._animate();
    }

    _resize() {
        const rect = this.canvas.parentElement.getBoundingClientRect();
        const size = Math.min(rect.width - 16, rect.height - 16, 280);
        this.canvas.width = size * this.dpr;
        this.canvas.height = size * this.dpr;
        this.canvas.style.width = size + 'px';
        this.canvas.style.height = size + 'px';
        this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.cx = size / 2;
        this.cy = size / 2;
        this.radius = size / 2 - 8;
    }

    updateBlips(drones) {
        // Convert drone positions to radar blip positions (normalized to -1..1)
        this.blips = drones.map(d => {
            const dist = Math.sqrt(d.x * d.x + d.y * d.y);
            const maxRange = 3200;
            const normDist = Math.min(dist / maxRange, 1);
            const angle = Math.atan2(d.y, d.x);
            return {
                x: Math.cos(angle) * normDist,
                y: Math.sin(angle) * normDist,
                type: d.classified_type,
                threat: d.threat_score,
                status: d.status,
                id: d.id,
            };
        });
    }

    _getBlipColor(blip) {
        if (blip.status === 'NEUTRALIZED') return 'rgba(0, 255, 136, 0.6)';
        if (blip.status === 'RTB') return 'rgba(255, 255, 0, 0.6)';
        if (blip.status === 'ENGAGED') return 'rgba(0, 229, 255, 0.9)';
        if (blip.threat > 75) return 'rgba(255, 51, 102, 0.9)';
        if (blip.threat > 50) return 'rgba(255, 107, 43, 0.9)';
        if (blip.threat > 25) return 'rgba(255, 170, 0, 0.9)';
        return 'rgba(0, 255, 136, 0.8)';
    }

    _draw() {
        const { ctx, cx, cy, radius } = this;
        const size = this.canvas.width / this.dpr;

        ctx.clearRect(0, 0, size, size);

        // Background circle
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(10, 10, 15, 0.9)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 107, 43, 0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Range rings
        for (let i = 1; i <= 4; i++) {
            ctx.beginPath();
            ctx.arc(cx, cy, radius * i / 4, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(255, 107, 43, 0.1)';
            ctx.lineWidth = 0.5;
            ctx.stroke();
        }

        // Cross hairs
        ctx.strokeStyle = 'rgba(255, 107, 43, 0.08)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(cx - radius, cy);
        ctx.lineTo(cx + radius, cy);
        ctx.moveTo(cx, cy - radius);
        ctx.lineTo(cx, cy + radius);
        // Diagonals
        const d = radius * 0.707;
        ctx.moveTo(cx - d, cy - d);
        ctx.lineTo(cx + d, cy + d);
        ctx.moveTo(cx + d, cy - d);
        ctx.lineTo(cx - d, cy + d);
        ctx.stroke();

        // Sweep beam (rotating line with gradient trail)
        const sweepAngle = this.angle;

        // Trail (fading arc behind the sweep line)
        for (let i = 0; i < 40; i++) {
            const trailAngle = sweepAngle - i * 0.03;
            const alpha = (1 - i / 40) * 0.15;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(
                cx + Math.cos(trailAngle) * radius,
                cy + Math.sin(trailAngle) * radius
            );
            ctx.strokeStyle = `rgba(255, 107, 43, ${alpha})`;
            ctx.lineWidth = 2;
            ctx.stroke();
        }

        // Sweep line
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(
            cx + Math.cos(sweepAngle) * radius,
            cy + Math.sin(sweepAngle) * radius
        );
        ctx.strokeStyle = 'rgba(255, 107, 43, 0.8)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Sweep glow
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
        grad.addColorStop(0, 'rgba(255, 107, 43, 0)');
        grad.addColorStop(1, 'rgba(255, 107, 43, 0)');

        // Draw blips
        for (const blip of this.blips) {
            if (blip.status === 'ESCAPED') continue;
            const bx = cx + blip.x * radius;
            const by = cy + blip.y * radius;
            const color = this._getBlipColor(blip);
            const blipSize = blip.status === 'NEUTRALIZED' ? 2 : (blip.threat > 60 ? 4 : 3);

            // Glow
            ctx.beginPath();
            ctx.arc(bx, by, blipSize + 3, 0, Math.PI * 2);
            const glowColor = color.replace(/[\d.]+\)$/, '0.2)');
            ctx.fillStyle = glowColor;
            ctx.fill();

            // Blip dot
            ctx.beginPath();
            ctx.arc(bx, by, blipSize, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();

            // Pulse ring for critical threats
            if (blip.threat > 70 && blip.status === 'TRACKING') {
                const pulseRadius = blipSize + 4 + Math.sin(Date.now() / 200) * 3;
                ctx.beginPath();
                ctx.arc(bx, by, pulseRadius, 0, Math.PI * 2);
                ctx.strokeStyle = color.replace(/[\d.]+\)$/, '0.4)');
                ctx.lineWidth = 1;
                ctx.stroke();
            }
        }

        // Center dot (base)
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 255, 136, 0.8)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, 6, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 255, 136, 0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Outer edge glow
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 107, 43, 0.15)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Cardinal labels
        ctx.font = '8px "Share Tech Mono", monospace';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.textAlign = 'center';
        ctx.fillText('N', cx, cy - radius + 10);
        ctx.fillText('S', cx, cy + radius - 4);
        ctx.fillText('E', cx + radius - 8, cy + 3);
        ctx.fillText('W', cx - radius + 8, cy + 3);
    }

    _animate() {
        this.angle += this.rotationSpeed;
        if (this.angle > Math.PI * 2) this.angle -= Math.PI * 2;
        this._draw();
        requestAnimationFrame(() => this._animate());
    }
}

// ── RF Spectrum Display ─────────────────────────────────────────

class RFSpectrum {
    constructor(canvasId) {
        this.canvas = document.getElementById(canvasId);
        this.ctx = this.canvas.getContext('2d');
        this.dpr = window.devicePixelRatio || 1;
        this.jamming = false;
        this.jammingIntensity = 0;
        this.bands = new Float32Array(64);
        this._resize();
        this._animate();
    }

    _resize() {
        const rect = this.canvas.parentElement.getBoundingClientRect();
        this.canvas.width = rect.width * this.dpr;
        this.canvas.height = 80 * this.dpr;
        this.canvas.style.width = rect.width + 'px';
        this.canvas.style.height = '80px';
        this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.w = rect.width;
        this.h = 80;
    }

    setJamming(active, intensity = 0) {
        this.jamming = active;
        this.jammingIntensity = intensity;
    }

    _draw() {
        const { ctx, w, h, bands } = this;
        ctx.clearRect(0, 0, w, h);

        // Background
        ctx.fillStyle = 'rgba(10, 10, 15, 0.6)';
        ctx.fillRect(0, 0, w, h);

        const barWidth = w / bands.length;
        const maxH = h - 10;

        // Update bands (noise + optional jamming spikes)
        for (let i = 0; i < bands.length; i++) {
            // Base noise floor
            let target = 0.05 + Math.random() * 0.08;

            // Normal RF activity (some bands show drone comms)
            if (i >= 20 && i <= 28) target += 0.15 + Math.random() * 0.1; // 2.4GHz band
            if (i >= 40 && i <= 48) target += 0.10 + Math.random() * 0.08; // 5.8GHz band

            // Jamming: massive spikes in jammed bands
            if (this.jamming) {
                const jammingBands = [22, 23, 24, 25, 26, 43, 44, 45];
                if (jammingBands.includes(i)) {
                    target += this.jammingIntensity * (0.5 + Math.random() * 0.4);
                }
                // Broadband noise increase
                target += this.jammingIntensity * 0.05;
            }

            // Smooth transition
            bands[i] += (target - bands[i]) * 0.3;
        }

        // Draw spectrum bars
        for (let i = 0; i < bands.length; i++) {
            const barH = bands[i] * maxH;
            const x = i * barWidth;

            let color;
            if (bands[i] > 0.5) {
                color = `rgba(255, 51, 102, ${0.5 + bands[i] * 0.5})`;
            } else if (bands[i] > 0.2) {
                color = `rgba(255, 107, 43, ${0.4 + bands[i] * 0.5})`;
            } else {
                color = `rgba(0, 229, 255, ${0.2 + bands[i] * 0.5})`;
            }

            ctx.fillStyle = color;
            ctx.fillRect(x + 1, h - barH - 5, barWidth - 2, barH);

            // Top glow
            if (bands[i] > 0.3) {
                ctx.fillStyle = color.replace(/[\d.]+\)$/, '0.3)');
                ctx.fillRect(x, h - barH - 8, barWidth, 3);
            }
        }

        // Frequency labels
        ctx.font = '7px "Share Tech Mono", monospace';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.textAlign = 'center';
        ctx.fillText('900MHz', w * 0.15, h - 1);
        ctx.fillText('2.4GHz', w * 0.38, h - 1);
        ctx.fillText('5.8GHz', w * 0.67, h - 1);
        ctx.fillText('6GHz+', w * 0.88, h - 1);

        // Noise floor line
        ctx.beginPath();
        ctx.moveTo(0, h - 15);
        ctx.lineTo(w, h - 15);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.lineWidth = 0.5;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    _animate() {
        this._draw();
        requestAnimationFrame(() => this._animate());
    }
}

// ── Tactical Airspace Map (Leaflet + Canvas Overlay) ────────────

class AirspaceMap {
    constructor(mapId) {
        this.drones = [];
        this.engagements = {};
        this.blueForce = [];
        this.selectedDroneId = null;
        this.selectedBFId = null;
        this.fobTargets = [];
        this.damagedTargets = new Set();
        this.impactEffects = [];  // target impact explosion animations
        this.maxRange = 3200; // meters

        // FOB location: Fort Irwin NTC, California
        this.baseLat = 35.2627;
        this.baseLon = -116.6834;

        // Visual effects
        this.engageEffects = [];  // active engagement animations
        this.particles = [];       // explosion particles (world coords)
        this._lastDrawTime = Date.now();

        this._initMap(mapId);
        this._initCanvas();
        this._bindEvents();
        this._startRenderLoop();
    }

    // ── Map Initialization ─────────────────────────────────────

    _initMap(mapId) {
        this.map = L.map(mapId, {
            center: [this.baseLat, this.baseLon],
            zoom: 14,
            minZoom: 12,
            maxZoom: 18,
            zoomControl: false,
            attributionControl: false,
            zoomSnap: 0.5,
            zoomDelta: 0.5,
            wheelPxPerZoomLevel: 120,
        });

        // Esri World Imagery satellite tiles
        L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            { maxZoom: 19 }
        ).addTo(this.map);
    }

    // ── Canvas Overlay ─────────────────────────────────────────

    _initCanvas() {
        const container = this.map.getContainer();
        this.canvas = document.createElement('canvas');
        this.canvas.className = 'tactical-overlay';
        container.appendChild(this.canvas);
        this.ctx = this.canvas.getContext('2d');
        this.dpr = window.devicePixelRatio || 1;
        this._resizeCanvas();
    }

    _resizeCanvas() {
        const container = this.map.getContainer();
        const rect = container.getBoundingClientRect();
        this.canvas.width = rect.width * this.dpr;
        this.canvas.height = rect.height * this.dpr;
        this.canvas.style.width = rect.width + 'px';
        this.canvas.style.height = rect.height + 'px';
        this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.w = rect.width;
        this.h = rect.height;
    }

    // ── Event Binding ──────────────────────────────────────────

    _bindEvents() {
        this.map.on('resize', () => this._resizeCanvas());
        this.map.on('move', () => {}); // canvas redraws each frame anyway
        window.addEventListener('resize', () => this._resizeCanvas());

        // Click handler for drone selection (via Leaflet)
        this.map.on('click', (e) => this._onClick(e));
    }

    // ── Data Updates ───────────────────────────────────────────

    updateDrones(drones) {
        this.drones = drones;
    }

    updateEngagements(engagements) {
        this.engagements = engagements || {};
    }

    updateBlueForce(assets) {
        this.blueForce = assets || [];
    }

    updateLauncherStatus(launchers) {
        // Build map from launcher ID to status for tactical overlay labels
        this.launcherStatus = {};
        if (launchers) {
            for (const l of launchers) {
                this.launcherStatus[l.id] = l.status; // READY, RELOADING, WINCHESTER
            }
        }
    }

    updateFOBTargets(targets) {
        this.fobTargets = targets || [];
    }

    updateDamagedTargets(damaged) {
        this.damagedTargets = new Set(damaged || []);
    }

    addTargetImpact(x, y, targetId, targetName, droneType) {
        // Large explosion at the target structure
        const colors = ['#ff3366', '#ff6b2b', '#ffaa00', '#ff0000', '#ffffff'];
        for (let i = 0; i < 50; i++) {
            const angle = Math.random() * Math.PI * 2;
            const speed = 20 + Math.random() * 100;
            this.particles.push({
                x, y,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                life: 1.0,
                decay: 0.4 + Math.random() * 0.6,
                size: 2 + Math.random() * 5,
                color: colors[Math.floor(Math.random() * colors.length)],
            });
        }
        // Fire shockwave ring at impact site
        this.engageEffects.push({
            droneId: '__impact__',
            method: '__SHOCKWAVE__',
            startTime: Date.now(),
            duration: 800,
            startX: x,
            startY: y,
        });
        // Sustained fire effect
        this.impactEffects.push({
            x, y, targetId, targetName, droneType,
            startTime: Date.now(),
            duration: 4000,
        });
    }

    // ── Effect Triggers (called from app.js) ────────────────────

    addEngageEffect(droneId, method, duration) {
        const drone = this.drones.find(d => d.id === droneId);
        if (!drone) return;

        // Find nearest blue force asset as engagement origin
        const origin = this._findEngageOrigin(method, drone.x, drone.y);
        const originX = origin ? origin.x : 0;
        const originY = origin ? origin.y : 0;

        this.engageEffects.push({
            droneId,
            method,
            startTime: Date.now(),
            duration: duration * 1000,
            startX: drone.x,
            startY: drone.y,
            originX,
            originY,
        });
    }

    addExplosion(droneId, result) {
        const drone = this.drones.find(d => d.id === droneId);
        if (!drone) return;
        const x = drone.x, y = drone.y;
        const isKill = result === 'KILL';
        const count = isKill ? 35 : 12;
        const colors = isKill
            ? ['#ff3366', '#ff6b2b', '#ffaa00', '#00ff88', '#ffffff']
            : ['#ff3366', '#666666', '#444444'];

        for (let i = 0; i < count; i++) {
            const angle = Math.random() * Math.PI * 2;
            const speed = (isKill ? 30 : 15) + Math.random() * (isKill ? 80 : 30);
            this.particles.push({
                x, y,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                life: 1.0,
                decay: 0.6 + Math.random() * 0.8,
                size: isKill ? 2 + Math.random() * 4 : 1 + Math.random() * 2,
                color: colors[Math.floor(Math.random() * colors.length)],
            });
        }

        // Shockwave ring for kills
        if (isKill) {
            this.engageEffects.push({
                droneId: '__shockwave__',
                method: '__SHOCKWAVE__',
                startTime: Date.now(),
                duration: 600,
                startX: x,
                startY: y,
            });
        }
    }

    // ── Coordinate Helpers ─────────────────────────────────────

    _metersToLatLon(x, y) {
        const lat = this.baseLat + y / 111320;
        const lon = this.baseLon + x / (111320 * Math.cos(this.baseLat * Math.PI / 180));
        return [lat, lon];
    }

    _toPixel(lat, lon) {
        const pt = this.map.latLngToContainerPoint([lat, lon]);
        return [pt.x, pt.y];
    }

    _worldToScreen(x, y) {
        const [lat, lon] = this._metersToLatLon(x, y);
        return this._toPixel(lat, lon);
    }

    _metersToPixels(meters) {
        // Convert a distance in meters to screen pixels at current zoom
        const [lat1, lon1] = [this.baseLat, this.baseLon];
        const lat2 = lat1 + meters / 111320;
        const p1 = this.map.latLngToContainerPoint([lat1, lon1]);
        const p2 = this.map.latLngToContainerPoint([lat2, lon1]);
        return Math.abs(p2.y - p1.y);
    }

    // ── Click Handler ──────────────────────────────────────────

    _onClick(e) {
        const sx = e.containerPoint.x;
        const sy = e.containerPoint.y;

        // Check blue force assets first (larger click targets)
        let closestBF = null;
        let closestBFDist = 25;
        for (const bf of this.blueForce) {
            const [bx, by] = this._worldToScreen(bf.x, bf.y);
            const dist = Math.sqrt((sx - bx) ** 2 + (sy - by) ** 2);
            if (dist < closestBFDist) {
                closestBFDist = dist;
                closestBF = bf;
            }
        }

        // Check drones
        let closest = null;
        let closestDist = 20;
        for (const d of this.drones) {
            if (d.status === 'ESCAPED' || d.status === 'NEUTRALIZED') continue;
            const [dx, dy] = this._worldToScreen(d.x, d.y);
            const dist = Math.sqrt((sx - dx) ** 2 + (sy - dy) ** 2);
            if (dist < closestDist) {
                closestDist = dist;
                closest = d;
            }
        }

        // Prefer drone if closer, otherwise blue force
        if (closest && closestDist <= closestBFDist && closest.status === 'TRACKING') {
            this.selectedDroneId = closest.id;
            this.selectedBFId = null;
            if (typeof AEGIS !== 'undefined') {
                AEGIS.openEngageModal(closest);
            }
        } else if (closestBF) {
            this.selectedBFId = (this.selectedBFId === closestBF.id) ? null : closestBF.id;
            this.selectedDroneId = null;
        } else {
            this.selectedDroneId = null;
            this.selectedBFId = null;
        }
    }

    // ── Color Helpers ──────────────────────────────────────────

    _getThreatColor(score, alpha = 1) {
        if (score > 75) return `rgba(255, 51, 102, ${alpha})`;
        if (score > 50) return `rgba(255, 107, 43, ${alpha})`;
        if (score > 25) return `rgba(255, 170, 0, ${alpha})`;
        return `rgba(0, 255, 136, ${alpha})`;
    }

    _getDroneIcon(type) {
        switch (type) {
            case 'fpv_attack': return '\u25C6';
            case 'commercial_recon': return '\u25B2';
            case 'ew_drone': return '\u25A0';
            case 'decoy': return '\u25CB';
            case 'fiber_optic': return '\u25C8';
            case 'autonomous': return '\u2B23';
            default: return '\u2666';
        }
    }

    // ── Blue Force Helpers ───────────────────────────────────────

    _findEngageOrigin(method, targetX, targetY) {
        if (!this.blueForce || !this.blueForce.length) return null;

        let types;
        if (method === 'KINETIC') types = ['coyote_battery'];
        else if (method === 'ELECTRONIC') types = ['ew_vehicle'];
        else types = ['coyote_battery', 'ew_vehicle'];

        let closest = null, closestDist = Infinity;
        for (const bf of this.blueForce) {
            if (!types.includes(bf.type)) continue;
            const dx = bf.x - targetX, dy = bf.y - targetY;
            const dist = dx * dx + dy * dy;
            if (dist < closestDist) {
                closestDist = dist;
                closest = bf;
            }
        }
        return closest;
    }

    // ── Drawing: Blue Force Assets ──────────────────────────────

    _drawBlueForce() {
        const ctx = this.ctx;

        // Draw patrol routes first (behind icons)
        for (const bf of this.blueForce) {
            if (!bf.waypoints || bf.waypoints.length < 2) continue;
            const isAir = bf.airborne;
            ctx.save();
            ctx.beginPath();
            for (let i = 0; i < bf.waypoints.length; i++) {
                const [wx, wy] = this._worldToScreen(bf.waypoints[i][0], bf.waypoints[i][1]);
                if (i === 0) ctx.moveTo(wx, wy);
                else ctx.lineTo(wx, wy);
            }
            // Close the loop
            const [fx, fy] = this._worldToScreen(bf.waypoints[0][0], bf.waypoints[0][1]);
            ctx.lineTo(fx, fy);
            ctx.strokeStyle = isAir ? 'rgba(0, 170, 255, 0.08)' : 'rgba(0, 255, 136, 0.08)';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 6]);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
        }

        // Draw each asset icon
        for (const bf of this.blueForce) {
            const [sx, sy] = this._worldToScreen(bf.x, bf.y);
            if (sx < -80 || sx > this.w + 80 || sy < -80 || sy > this.h + 80) continue;

            // Selection highlight ring
            if (bf.id === this.selectedBFId) {
                ctx.save();
                const pulse = 0.4 + Math.sin(Date.now() / 400) * 0.2;
                ctx.beginPath();
                ctx.arc(sx, sy, 18, 0, Math.PI * 2);
                ctx.strokeStyle = `rgba(0, 180, 255, ${pulse})`;
                ctx.lineWidth = 2;
                ctx.setLineDash([4, 3]);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.restore();
            }

            ctx.save();
            ctx.shadowColor = 'rgba(0, 180, 255, 0.4)';
            ctx.shadowBlur = 4;

            switch (bf.type) {
                case 'radar':        this._drawBFRadar(ctx, sx, sy, bf); break;
                case 'coyote_battery': this._drawBFCoyote(ctx, sx, sy, bf); break;
                case 'ew_vehicle':   this._drawBFMADIS(ctx, sx, sy, bf); break;
                case 'observation_post': this._drawBFOP(ctx, sx, sy, bf); break;
                case 'patrol_uav':   this._drawBFPatrolUAV(ctx, sx, sy, bf); break;
            }

            ctx.restore();
        }

        // Info tooltip for selected blue force asset
        if (this.selectedBFId) {
            const bf = this.blueForce.find(b => b.id === this.selectedBFId);
            if (bf) this._drawBFTooltip(bf);
        }
    }

    _drawBFRadar(ctx, sx, sy, bf) {
        // Radar dish — circle with rotating scan line
        const r = 10;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 120, 255, 0.25)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 180, 255, 0.8)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Rotating scan line
        const scanAngle = (Date.now() / 2000) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + Math.cos(scanAngle) * r, sy + Math.sin(scanAngle) * r);
        ctx.strokeStyle = 'rgba(0, 220, 255, 0.7)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Detection arc
        const arcR = this._metersToPixels(800);
        ctx.beginPath();
        ctx.arc(sx, sy, arcR, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 180, 255, 0.04)';
        ctx.lineWidth = 0.5;
        ctx.stroke();

        // Label
        this._drawBFLabel(ctx, sx, sy + r + 10, bf.name, '#00aaff');
    }

    _drawBFCoyote(ctx, sx, sy, bf) {
        const status = (this.launcherStatus && this.launcherStatus[bf.id]) || 'READY';
        const isWinchester = status === 'WINCHESTER';
        const isReloading = status === 'RELOADING';

        // Color based on status
        const baseColor = isWinchester ? 'rgba(255, 51, 102, 0.7)'
            : isReloading ? 'rgba(255, 170, 0, 0.7)' : 'rgba(0, 255, 136, 0.7)';
        const fillColor = isWinchester ? 'rgba(255, 51, 102, 0.2)'
            : isReloading ? 'rgba(255, 170, 0, 0.2)' : 'rgba(0, 255, 136, 0.2)';

        // Launcher — upward triangle with base
        ctx.beginPath();
        ctx.moveTo(sx, sy - 7);
        ctx.lineTo(sx - 5, sy + 4);
        ctx.lineTo(sx + 5, sy + 4);
        ctx.closePath();
        ctx.fillStyle = fillColor;
        ctx.fill();
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Base platform
        ctx.beginPath();
        ctx.moveTo(sx - 7, sy + 4);
        ctx.lineTo(sx + 7, sy + 4);
        ctx.strokeStyle = baseColor.replace('0.7', '0.5');
        ctx.lineWidth = 2;
        ctx.stroke();

        // Ready indicator pulse (only when READY)
        if (!isWinchester && !isReloading) {
            const pulse = 0.3 + Math.sin(Date.now() / 800) * 0.15;
            ctx.beginPath();
            ctx.arc(sx, sy - 7, 2, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(0, 255, 136, ${pulse})`;
            ctx.fill();
        }

        // Name label
        const labelColor = isWinchester ? '#ff3366' : isReloading ? '#ffaa00' : '#00ff88';
        this._drawBFLabel(ctx, sx, sy + 14, bf.name, labelColor);

        // Status label for non-READY states
        if (isWinchester || isReloading) {
            const statusText = isWinchester ? 'WINCHESTER' : 'RELOADING';
            const statusAlpha = isReloading ? (0.5 + Math.sin(Date.now() / 400) * 0.3) : 0.8;
            ctx.font = 'bold 7px "Share Tech Mono", monospace';
            ctx.fillStyle = isWinchester
                ? `rgba(255, 51, 102, ${statusAlpha})`
                : `rgba(255, 170, 0, ${statusAlpha})`;
            ctx.textAlign = 'center';
            ctx.shadowColor = 'rgba(0,0,0,0.9)';
            ctx.shadowBlur = 3;
            ctx.fillText(statusText, sx, sy + 23);
        }
    }

    _drawBFMADIS(ctx, sx, sy, bf) {
        const status = (this.launcherStatus && this.launcherStatus[bf.id]) || 'READY';
        const isWinchester = status === 'WINCHESTER';
        const isReloading = status === 'RELOADING';

        const baseColor = isWinchester ? 'rgba(255, 51, 102, 0.7)'
            : isReloading ? 'rgba(255, 170, 0, 0.7)' : 'rgba(0, 200, 180, 0.7)';
        const fillColor = isWinchester ? 'rgba(255, 51, 102, 0.2)'
            : isReloading ? 'rgba(255, 170, 0, 0.2)' : 'rgba(0, 200, 180, 0.2)';

        // JLTV vehicle — rectangle with antenna mast
        ctx.beginPath();
        ctx.rect(sx - 6, sy - 3, 12, 6);
        ctx.fillStyle = fillColor;
        ctx.fill();
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Antenna mast
        ctx.beginPath();
        ctx.moveTo(sx + 2, sy - 3);
        ctx.lineTo(sx + 2, sy - 9);
        ctx.strokeStyle = baseColor.replace('0.7', '0.6');
        ctx.lineWidth = 1;
        ctx.stroke();

        // EW emission arcs (only when READY)
        if (!isWinchester) {
            const emitAlpha = isReloading ? 0.04 : (0.1 + Math.sin(Date.now() / 400) * 0.05);
            for (let i = 1; i <= 2; i++) {
                ctx.beginPath();
                ctx.arc(sx + 2, sy - 9, 5 * i, -Math.PI * 0.8, -Math.PI * 0.2);
                ctx.strokeStyle = `rgba(0, 229, 255, ${emitAlpha})`;
                ctx.lineWidth = 0.8;
                ctx.stroke();
            }
        }

        const labelColor = isWinchester ? '#ff3366' : isReloading ? '#ffaa00' : '#00c8b4';
        this._drawBFLabel(ctx, sx, sy + 12, bf.name, labelColor);

        // Status label for non-READY states
        if (isWinchester || isReloading) {
            const statusText = isWinchester ? 'WINCHESTER' : 'COOLDOWN';
            const statusAlpha = isReloading ? (0.5 + Math.sin(Date.now() / 400) * 0.3) : 0.8;
            ctx.font = 'bold 7px "Share Tech Mono", monospace';
            ctx.fillStyle = isWinchester
                ? `rgba(255, 51, 102, ${statusAlpha})`
                : `rgba(255, 170, 0, ${statusAlpha})`;
            ctx.textAlign = 'center';
            ctx.shadowColor = 'rgba(0,0,0,0.9)';
            ctx.shadowBlur = 3;
            ctx.fillText(statusText, sx, sy + 21);
        }
    }

    _drawBFOP(ctx, sx, sy, bf) {
        // Observation post — concentric circles (binocular/eye symbol)
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(180, 180, 255, 0.6)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sy, 2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(180, 180, 255, 0.4)';
        ctx.fill();

        this._drawBFLabel(ctx, sx, sy + 12, bf.name, '#b4b4ff');
    }

    _drawBFPatrolUAV(ctx, sx, sy, bf) {
        // Small friendly drone — diamond shape with orbit ring
        ctx.beginPath();
        ctx.moveTo(sx, sy - 5);
        ctx.lineTo(sx + 4, sy);
        ctx.lineTo(sx, sy + 5);
        ctx.lineTo(sx - 4, sy);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 170, 255, 0.25)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 170, 255, 0.7)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Dashed orbit ring
        ctx.beginPath();
        ctx.arc(sx, sy, 8, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 170, 255, 0.15)';
        ctx.lineWidth = 0.5;
        ctx.setLineDash([2, 3]);
        ctx.stroke();
        ctx.setLineDash([]);

        this._drawBFLabel(ctx, sx, sy + 14, bf.name, '#00aaff');
    }

    _drawBFLabel(ctx, x, y, text, color) {
        ctx.font = 'bold 8px "Share Tech Mono", monospace';
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(0,0,0,1)';
        ctx.shadowBlur = 5;
        ctx.fillText(text, x, y);
    }

    _drawBFTooltip(bf) {
        const ctx = this.ctx;
        const [sx, sy] = this._worldToScreen(bf.x, bf.y);

        const info = this._getBFInfo(bf);
        const lines = [
            bf.name,
            info.designation,
            '',
            ...info.capabilities,
            '',
            `STATUS: ${bf.status}`,
        ];
        if (info.ammo) lines.push(info.ammo);

        const font = '9px "Share Tech Mono", monospace';
        ctx.font = font;
        const lineH = 12;
        const pad = 8;
        let maxW = 0;
        for (const line of lines) {
            const m = ctx.measureText(line);
            if (m.width > maxW) maxW = m.width;
        }
        const tipW = maxW + pad * 2;
        const tipH = lines.length * lineH + pad * 2;

        // Position tooltip to the right of the asset, or left if near edge
        let tx = sx + 24;
        let ty = sy - tipH / 2;
        if (tx + tipW > this.w - 10) tx = sx - tipW - 24;
        if (ty < 10) ty = 10;
        if (ty + tipH > this.h - 10) ty = this.h - tipH - 10;

        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = 8;

        // Background
        ctx.fillStyle = 'rgba(10, 10, 20, 0.92)';
        ctx.strokeStyle = 'rgba(0, 180, 255, 0.4)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(tx, ty, tipW, tipH, 4);
        ctx.fill();
        ctx.stroke();

        // Connector line to asset
        ctx.beginPath();
        ctx.moveTo(tx < sx ? tx + tipW : tx, ty + tipH / 2);
        ctx.lineTo(sx, sy);
        ctx.strokeStyle = 'rgba(0, 180, 255, 0.2)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.shadowBlur = 0;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        let curY = ty + pad;

        for (let i = 0; i < lines.length; i++) {
            if (i === 0) {
                ctx.font = 'bold 10px "Share Tech Mono", monospace';
                ctx.fillStyle = '#00b4ff';
            } else if (i === 1) {
                ctx.font = '8px "Share Tech Mono", monospace';
                ctx.fillStyle = 'rgba(255,255,255,0.4)';
            } else if (lines[i].startsWith('STATUS:')) {
                ctx.font = 'bold 9px "Share Tech Mono", monospace';
                const isReady = bf.status === 'READY' || bf.status === 'ACTIVE' || bf.status === 'PATROLLING';
                ctx.fillStyle = isReady ? '#00ff88' : '#ffaa00';
            } else if (lines[i] === '') {
                curY += lineH * 0.3;
                continue;
            } else {
                ctx.font = font;
                ctx.fillStyle = 'rgba(255,255,255,0.7)';
            }
            ctx.fillText(lines[i], tx + pad, curY);
            curY += lineH;
        }
        ctx.restore();
    }

    _getBFInfo(bf) {
        const launcherSt = this.launcherStatus || {};
        switch (bf.type) {
            case 'radar':
                return {
                    designation: 'Ground/Air Task Oriented Radar',
                    capabilities: [
                        'AESA radar, 360° surveillance',
                        '3D tracking + classification',
                        'Simultaneous air/ground scan',
                        'Range: 800m detection radius',
                    ],
                };
            case 'coyote_battery': {
                const st = launcherSt[bf.id] || 'READY';
                return {
                    designation: 'LIDS Coyote Block 3+ Battery',
                    capabilities: [
                        'Kinetic interceptor launcher',
                        'Tube-launched loitering munition',
                        'GPS-denied capable',
                        'Reload time: ~12s per tube',
                    ],
                    ammo: st === 'WINCHESTER' ? 'AMMO: EMPTY' : st === 'RELOADING' ? 'AMMO: RELOADING' : 'AMMO: LOADED',
                };
            }
            case 'ew_vehicle': {
                const st = launcherSt[bf.id] || 'READY';
                return {
                    designation: 'MADIS on JLTV Platform',
                    capabilities: [
                        'Mobile electronic warfare',
                        'RF jamming + GPS denial',
                        'C-UAS radar + Stinger missile',
                        'Mobile patrol route',
                    ],
                    ammo: st === 'WINCHESTER' ? 'JAMMER: DEPLETED' : st === 'RELOADING' ? 'JAMMER: COOLDOWN' : 'JAMMER: READY',
                };
            }
            case 'observation_post':
                return {
                    designation: 'Forward Observation Post',
                    capabilities: [
                        'Visual + IR surveillance',
                        'Early warning reporting',
                        'Acoustic detection array',
                        'Hardened static position',
                    ],
                };
            case 'patrol_uav':
                return {
                    designation: 'Counter-UAS ISR Drone',
                    capabilities: [
                        'Airborne surveillance orbit',
                        'EO/IR sensor payload',
                        'Real-time video downlink',
                        bf.mobile ? 'Endurance: 4+ hours' : 'Static position',
                    ],
                };
            default:
                return {
                    designation: 'Blue Force Asset',
                    capabilities: ['Status: ' + bf.status],
                };
        }
    }

    // ── Drawing: Defense Zones ──────────────────────────────────

    _drawDefenseZones() {
        const ctx = this.ctx;
        const [baseSx, baseSy] = this._toPixel(this.baseLat, this.baseLon);
        const zones = [
            { range: 3000, label: 'DETECTION', color: 'rgba(0, 229, 255, 0.06)', border: 'rgba(0, 229, 255, 0.15)' },
            { range: 2000, label: 'TRACKING', color: 'rgba(255, 170, 0, 0.04)', border: 'rgba(255, 170, 0, 0.12)' },
            { range: 1200, label: 'ENGAGEMENT', color: 'rgba(255, 107, 43, 0.04)', border: 'rgba(255, 107, 43, 0.15)' },
            { range: 1000, label: 'ACOUSTIC', color: 'rgba(148, 103, 189, 0.03)', border: 'rgba(148, 103, 189, 0.15)' },
            { range: 600, label: 'KILL ZONE', color: 'rgba(255, 51, 102, 0.06)', border: 'rgba(255, 51, 102, 0.2)' },
        ];

        for (const zone of zones) {
            const r = this._metersToPixels(zone.range);
            // Fill
            ctx.beginPath();
            ctx.arc(baseSx, baseSy, r, 0, Math.PI * 2);
            ctx.fillStyle = zone.color;
            ctx.fill();
            // Border
            ctx.beginPath();
            ctx.arc(baseSx, baseSy, r, 0, Math.PI * 2);
            ctx.strokeStyle = zone.border;
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
            // Label
            ctx.font = 'bold 9px "Share Tech Mono", monospace';
            ctx.fillStyle = zone.border;
            ctx.textAlign = 'left';
            ctx.shadowColor = 'rgba(0,0,0,1)';
            ctx.shadowBlur = 5;
            ctx.fillText(zone.label, baseSx + r * 0.707 + 4, baseSy - r * 0.707 - 2);
            ctx.shadowBlur = 0;
        }
    }

    // ── Drawing: FOB Base ──────────────────────────────────────

    _drawBase() {
        const ctx = this.ctx;
        const [cx, cy] = this._toPixel(this.baseLat, this.baseLon);

        ctx.save();
        ctx.shadowColor = 'rgba(0, 255, 136, 0.5)';
        ctx.shadowBlur = 6;

        // Base hexagon
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = Math.PI / 3 * i - Math.PI / 2;
            const r = 10;
            if (i === 0) ctx.moveTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
            else ctx.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(0, 255, 136, 0.15)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 255, 136, 0.6)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Pulsing ring
        const pulseR = 14 + Math.sin(Date.now() / 500) * 3;
        ctx.beginPath();
        ctx.arc(cx, cy, pulseR, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(0, 255, 136, 0.2)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Label
        ctx.font = 'bold 9px "Orbitron", sans-serif';
        ctx.fillStyle = 'rgba(0, 255, 136, 0.95)';
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(0,0,0,1)';
        ctx.shadowBlur = 5;
        ctx.fillText('FOB', cx, cy + 22);

        ctx.restore();
    }

    // ── Drawing: FOB Target Structures ─────────────────────────

    _drawFOBTargets() {
        const ctx = this.ctx;
        const now = Date.now();

        for (const t of this.fobTargets) {
            const [sx, sy] = this._worldToScreen(t.x, t.y);
            if (sx < -60 || sx > this.w + 60 || sy < -60 || sy > this.h + 60) continue;

            const isDamaged = this.damagedTargets.has(t.id);

            ctx.save();

            if (isDamaged) {
                // Damaged structure — red pulsing fire effect
                const pulse = 0.4 + Math.sin(now / 200) * 0.3;

                // Smoke/fire glow
                ctx.shadowColor = 'rgba(255, 51, 102, 0.6)';
                ctx.shadowBlur = 12;

                // Damaged icon — diamond with X
                ctx.beginPath();
                ctx.moveTo(sx, sy - 8);
                ctx.lineTo(sx + 8, sy);
                ctx.lineTo(sx, sy + 8);
                ctx.lineTo(sx - 8, sy);
                ctx.closePath();
                ctx.fillStyle = `rgba(255, 51, 102, ${0.15 + pulse * 0.15})`;
                ctx.fill();
                ctx.strokeStyle = `rgba(255, 51, 102, ${0.5 + pulse * 0.3})`;
                ctx.lineWidth = 1.5;
                ctx.stroke();

                // X mark
                ctx.beginPath();
                ctx.moveTo(sx - 4, sy - 4);
                ctx.lineTo(sx + 4, sy + 4);
                ctx.moveTo(sx + 4, sy - 4);
                ctx.lineTo(sx - 4, sy + 4);
                ctx.strokeStyle = `rgba(255, 51, 102, ${0.6 + pulse * 0.3})`;
                ctx.lineWidth = 1.5;
                ctx.stroke();

                // "DESTROYED" label with dark backing
                ctx.shadowColor = 'rgba(0, 0, 0, 1)';
                ctx.shadowBlur = 5;
                ctx.font = 'bold 8px "Share Tech Mono", monospace';
                ctx.fillStyle = `rgba(255, 51, 102, ${0.8 + pulse * 0.2})`;
                ctx.textAlign = 'center';
                ctx.fillText('DESTROYED', sx, sy + 17);
                ctx.fillText(t.name.toUpperCase(), sx, sy - 14);
            } else {
                // Intact structure — green diamond
                ctx.shadowColor = 'rgba(0, 255, 136, 0.5)';
                ctx.shadowBlur = 6;

                ctx.beginPath();
                ctx.moveTo(sx, sy - 8);
                ctx.lineTo(sx + 8, sy);
                ctx.lineTo(sx, sy + 8);
                ctx.lineTo(sx - 8, sy);
                ctx.closePath();
                ctx.fillStyle = 'rgba(0, 255, 136, 0.25)';
                ctx.fill();
                ctx.strokeStyle = 'rgba(0, 255, 136, 0.8)';
                ctx.lineWidth = 1.5;
                ctx.stroke();

                // Structure label with dark backing
                ctx.shadowColor = 'rgba(0, 0, 0, 1)';
                ctx.shadowBlur = 4;
                ctx.font = 'bold 8px "Share Tech Mono", monospace';
                ctx.fillStyle = 'rgba(0, 255, 136, 0.9)';
                ctx.textAlign = 'center';
                ctx.fillText(t.name.toUpperCase(), sx, sy + 16);
            }

            ctx.restore();
        }
    }

    // ── Drawing: Impact Fire Effects ─────────────────────────────

    _drawImpactEffects() {
        const ctx = this.ctx;
        const now = Date.now();
        this.impactEffects = this.impactEffects.filter(fx => now - fx.startTime < fx.duration);

        for (const fx of this.impactEffects) {
            const progress = (now - fx.startTime) / fx.duration;
            const [sx, sy] = this._worldToScreen(fx.x, fx.y);
            const alpha = (1 - progress) * 0.8;

            ctx.save();

            // Flickering fire glow
            const flicker = Math.sin(now / 50) * 0.3 + Math.sin(now / 80) * 0.2;
            const fireR = 8 + (1 - progress) * 12 + flicker * 3;

            // Inner fire
            const grad = ctx.createRadialGradient(sx, sy, 0, sx, sy, fireR);
            grad.addColorStop(0, `rgba(255, 200, 50, ${alpha * 0.6})`);
            grad.addColorStop(0.4, `rgba(255, 100, 30, ${alpha * 0.4})`);
            grad.addColorStop(1, `rgba(255, 51, 102, 0)`);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(sx, sy, fireR, 0, Math.PI * 2);
            ctx.fill();

            // "IMPACT" text
            if (progress < 0.6) {
                const textAlpha = (1 - progress / 0.6) * 0.9;
                ctx.font = 'bold 8px "Share Tech Mono", monospace';
                ctx.fillStyle = `rgba(255, 51, 102, ${textAlpha})`;
                ctx.textAlign = 'center';
                ctx.shadowColor = 'rgba(255, 0, 0, 0.8)';
                ctx.shadowBlur = 6;
                ctx.fillText('IMPACT', sx, sy - fireR - 4);
                if (fx.targetName) {
                    ctx.fillText(fx.targetName.toUpperCase(), sx, sy - fireR - 13);
                }
            }

            ctx.restore();
        }
    }

    // ── Drawing: Individual Drone ──────────────────────────────

    _drawDrone(d) {
        const ctx = this.ctx;
        const [sx, sy] = this._worldToScreen(d.x, d.y);
        const color = this._getThreatColor(d.threat_score);
        const isSelected = d.id === this.selectedDroneId;
        const isEngaged = d.status === 'ENGAGED';
        const isNeutralized = d.status === 'NEUTRALIZED';

        if (d.status === 'ESCAPED') return;

        // Skip if off screen
        if (sx < -50 || sx > this.w + 50 || sy < -50 || sy > this.h + 50) return;

        ctx.save();
        // Drop shadow for satellite readability
        ctx.shadowColor = 'rgba(0,0,0,0.7)';
        ctx.shadowBlur = 4;

        // Predicted trajectory path
        if (d.predicted_path && d.predicted_path.length > 1 && !isNeutralized) {
            const isHighThreat = d.threat_score >= 50;
            const isCritical = d.threat_score >= 75;
            const threatFactor = Math.min(1, d.threat_score / 100);

            // Trajectory line — prominent for high-threat drones
            const pathAlpha = isHighThreat ? 0.3 + threatFactor * 0.4 : 0.15;
            const pathWidth = isHighThreat ? 1.5 + threatFactor * 1.5 : 1;
            const dashOffset = isHighThreat ? (Date.now() / 80) % 12 : 0;

            ctx.beginPath();
            ctx.moveTo(sx, sy);
            const pathPoints = [[sx, sy]];
            for (let i = 0; i < d.predicted_path.length; i++) {
                const [px, py] = this._worldToScreen(d.predicted_path[i][0], d.predicted_path[i][1]);
                ctx.lineTo(px, py);
                pathPoints.push([px, py]);
            }
            ctx.strokeStyle = this._getThreatColor(d.threat_score, pathAlpha);
            ctx.lineWidth = pathWidth;
            ctx.setLineDash(isHighThreat ? [6, 4] : [3, 3]);
            ctx.lineDashOffset = -dashOffset;
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.lineDashOffset = 0;

            // High-threat: glow behind path
            if (isHighThreat) {
                ctx.beginPath();
                ctx.moveTo(sx, sy);
                for (let i = 0; i < d.predicted_path.length; i++) {
                    const [px, py] = this._worldToScreen(d.predicted_path[i][0], d.predicted_path[i][1]);
                    ctx.lineTo(px, py);
                }
                ctx.strokeStyle = this._getThreatColor(d.threat_score, 0.08);
                ctx.lineWidth = pathWidth + 4;
                ctx.stroke();
            }

            // Predicted endpoint
            const lastPred = d.predicted_path[d.predicted_path.length - 1];
            const [epx, epy] = this._worldToScreen(lastPred[0], lastPred[1]);

            if (isHighThreat) {
                // Impact zone — pulsing circle at predicted endpoint
                const pulse = Math.sin(Date.now() / 300) * 0.5 + 0.5;
                const impactR = isCritical ? 10 + pulse * 6 : 6 + pulse * 4;
                ctx.beginPath();
                ctx.arc(epx, epy, impactR, 0, Math.PI * 2);
                ctx.fillStyle = this._getThreatColor(d.threat_score, 0.06 + pulse * 0.06);
                ctx.fill();
                ctx.strokeStyle = this._getThreatColor(d.threat_score, 0.25 + pulse * 0.15);
                ctx.lineWidth = 1;
                ctx.setLineDash([2, 2]);
                ctx.stroke();
                ctx.setLineDash([]);

                // TTI label at endpoint
                if (d.tti && d.tti < 9000) {
                    const ttiText = d.tti.toFixed(0) + 's';
                    ctx.font = '9px sans-serif';
                    ctx.fillStyle = this._getThreatColor(d.threat_score, 0.8);
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'bottom';
                    ctx.fillText(ttiText, epx, epy - impactR - 2);
                }

                // Direction arrowhead at midpoint of path
                if (pathPoints.length >= 4) {
                    const midIdx = Math.floor(pathPoints.length / 2);
                    const [ax, ay] = pathPoints[midIdx];
                    const [bx, by] = pathPoints[Math.min(midIdx + 1, pathPoints.length - 1)];
                    const angle = Math.atan2(by - ay, bx - ax);
                    const aSize = isCritical ? 5 : 4;
                    ctx.beginPath();
                    ctx.moveTo(ax + Math.cos(angle) * aSize, ay + Math.sin(angle) * aSize);
                    ctx.lineTo(ax + Math.cos(angle + 2.5) * aSize, ay + Math.sin(angle + 2.5) * aSize);
                    ctx.lineTo(ax + Math.cos(angle - 2.5) * aSize, ay + Math.sin(angle - 2.5) * aSize);
                    ctx.closePath();
                    ctx.fillStyle = this._getThreatColor(d.threat_score, 0.5);
                    ctx.fill();
                }
            } else {
                // Low-threat: simple endpoint dot
                ctx.beginPath();
                ctx.arc(epx, epy, 2, 0, Math.PI * 2);
                ctx.fillStyle = this._getThreatColor(d.threat_score, 0.3);
                ctx.fill();
            }
        }

        // Engagement line (from blue force asset to drone)
        if (isEngaged) {
            const eng = this.engagements[d.id];
            const method = eng ? eng.method : 'KINETIC';
            const origin = this._findEngageOrigin(method, d.x, d.y);
            let ox, oy;
            if (origin) {
                [ox, oy] = this._worldToScreen(origin.x, origin.y);
            } else {
                [ox, oy] = this._toPixel(this.baseLat, this.baseLon);
            }
            const time = Date.now() / 300;
            ctx.beginPath();
            ctx.moveTo(ox, oy);
            ctx.lineTo(sx, sy);
            ctx.strokeStyle = `rgba(0, 229, 255, ${0.3 + Math.sin(time) * 0.2})`;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([6, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // Neutralized: X mark
        if (isNeutralized) {
            ctx.font = '14px sans-serif';
            ctx.fillStyle = 'rgba(0, 255, 136, 0.5)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('\u2716', sx, sy);
            ctx.restore();
            return;
        }

        // Impact: explosion marker
        if (d.status === 'IMPACT') {
            const pulseR = 8 + Math.sin(Date.now() / 100) * 4;
            ctx.beginPath();
            ctx.arc(sx, sy, pulseR, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255, 51, 102, 0.3)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 51, 102, 0.6)';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.restore();
            return;
        }

        // Threat ring
        const ringR = isSelected ? 16 : 12;
        ctx.beginPath();
        ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = this._getThreatColor(d.threat_score, isSelected ? 0.8 : 0.5);
        ctx.lineWidth = isSelected ? 2.5 : 1.5;
        ctx.stroke();

        // Drone icon with glow
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
        ctx.font = `${isSelected ? 14 : 12}px sans-serif`;
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(this._getDroneIcon(d.classified_type), sx, sy);
        ctx.shadowBlur = 4;

        // Velocity vector
        if (d.vx !== undefined && d.vy !== undefined) {
            const vScale = this._metersToPixels(3); // 3 meter equivalent
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            const [vsx, vsy] = this._worldToScreen(d.x + d.vx * 3, d.y + d.vy * 3);
            ctx.lineTo(vsx, vsy);
            ctx.strokeStyle = this._getThreatColor(d.threat_score, 0.3);
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        // Decoy: dashed threat ring + "D" label
        if (d.is_decoy) {
            ctx.beginPath();
            ctx.arc(sx, sy, ringR + 4, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(255, 170, 0, 0.5)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.font = 'bold 8px "Share Tech Mono", monospace';
            ctx.fillStyle = '#ffaa00';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText('D', sx, sy + ringR + 2);
            ctx.textBaseline = 'middle';
        }

        // Label with drop shadow for satellite readability
        if (isSelected || d.threat_score > 60) {
            ctx.shadowColor = 'rgba(0,0,0,1)';
            ctx.shadowBlur = 5;
            ctx.font = 'bold 8px "Share Tech Mono", monospace';
            ctx.fillStyle = this._getThreatColor(d.threat_score, 1.0);
            ctx.textAlign = 'left';
            ctx.fillText(`${d.id}`, sx + ringR + 3, sy - 3);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
            ctx.fillText(`T:${Math.round(d.threat_score)}`, sx + ringR + 3, sy + 6);
        }

        // Sensor contribution dots around threat ring for selected/high-threat drones
        if ((isSelected || d.threat_score > 60) && d.classify_extras && d.classify_extras.sensor_contributions) {
            const sc = d.classify_extras.sensor_contributions;
            const sensorColors = {radar: '#00e5ff', rf: '#ff3366', optical: '#00ff88', acoustic: '#9467bd'};
            const positions = [
                {key: 'radar', angle: -Math.PI/2},    // top
                {key: 'rf', angle: 0},                 // right
                {key: 'optical', angle: Math.PI/2},    // bottom
                {key: 'acoustic', angle: Math.PI},      // left
            ];
            for (const p of positions) {
                const val = sc[p.key] || 0;
                if (val < 0.02) continue;
                const dotR = 1.5 + val * 4;
                const dotDist = ringR + 6;
                const dx = sx + Math.cos(p.angle) * dotDist;
                const dy = sy + Math.sin(p.angle) * dotDist;
                ctx.beginPath();
                ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
                ctx.fillStyle = sensorColors[p.key];
                ctx.globalAlpha = 0.7;
                ctx.fill();
                ctx.globalAlpha = 1.0;
            }
        }

        // TTI label for high-threat drones
        if (d.tti && d.tti < 999 && d.threat_score > 40 && !isNeutralized) {
            const ttiSec = Math.round(d.tti);
            const ttiColor = d.tti < 15 ? 'rgba(255, 51, 102, 0.9)'
                : d.tti < 30 ? 'rgba(255, 170, 0, 0.9)' : 'rgba(0, 255, 136, 0.7)';
            ctx.font = 'bold 8px "Share Tech Mono", monospace';
            ctx.fillStyle = ttiColor;
            ctx.textAlign = 'center';
            ctx.shadowColor = 'rgba(0,0,0,0.9)';
            ctx.shadowBlur = 3;
            ctx.fillText(`TTI:${ttiSec}s`, sx, sy - ringR - 4);
        }

        ctx.restore();
    }

    // ── Render Loop ────────────────────────────────────────────

    _startRenderLoop() {
        const loop = () => {
            this._draw();
            requestAnimationFrame(loop);
        };
        loop();
    }

    _draw() {
        const { ctx, w, h } = this;
        const now = Date.now();
        const dt = Math.min((now - this._lastDrawTime) / 1000, 0.1);
        this._lastDrawTime = now;

        // Clear to transparent (satellite tiles show through)
        ctx.clearRect(0, 0, w, h);

        this._drawDefenseZones();
        this._drawBlueForce();
        this._drawSwarmLinks();
        this._drawBase();
        this._drawFOBTargets();

        // Draw drones (lower threats first so higher overlap on top)
        const sorted = [...this.drones].sort((a, b) => a.threat_score - b.threat_score);
        for (const d of sorted) {
            this._drawDrone(d);
        }

        // Draw engagement effects (missile trails, jam rings, shockwaves)
        this._drawEngageEffects();

        // Update and draw particles
        this._updateParticles(dt);
        this._drawParticles();

        // Impact fire effects (on top of everything)
        this._drawImpactEffects();

        // Range scale indicator
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur = 3;
        ctx.font = '8px "Share Tech Mono", monospace';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
        ctx.textAlign = 'right';
        const scaleLen = this._metersToPixels(1000);
        ctx.fillText('1km', w - 12, h - 18);
        ctx.beginPath();
        ctx.moveTo(w - 12 - scaleLen, h - 14);
        ctx.lineTo(w - 12, h - 14);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
    }

    // ── Swarm Correlation Lines ──────────────────────────────────

    _drawSwarmLinks() {
        const ctx = this.ctx;
        const tracking = this.drones.filter(d =>
            d.status === 'TRACKING' || d.status === 'ENGAGED');

        // Group by wave
        const waves = {};
        for (const d of tracking) {
            if (!waves[d.wave]) waves[d.wave] = [];
            waves[d.wave].push(d);
        }

        // Draw links between drones in same wave within 1200m
        const waveColors = {
            1: '0, 229, 255',   // cyan
            2: '255, 51, 102',  // red
            3: '148, 103, 189', // purple
            4: '255, 170, 0',   // amber
            5: '255, 107, 43',  // orange
        };

        for (const [wave, drones] of Object.entries(waves)) {
            if (drones.length < 2) continue;
            const rgb = waveColors[wave] || '255, 255, 255';

            for (let i = 0; i < drones.length; i++) {
                for (let j = i + 1; j < drones.length; j++) {
                    const dx = drones[i].x - drones[j].x;
                    const dy = drones[i].y - drones[j].y;
                    const dist = Math.sqrt(dx * dx + dy * dy);

                    if (dist < 1200) {
                        const [x1, y1] = this._worldToScreen(drones[i].x, drones[i].y);
                        const [x2, y2] = this._worldToScreen(drones[j].x, drones[j].y);
                        const alpha = Math.max(0.03, 0.12 * (1 - dist / 1200));

                        ctx.beginPath();
                        ctx.moveTo(x1, y1);
                        ctx.lineTo(x2, y2);
                        ctx.strokeStyle = `rgba(${rgb}, ${alpha})`;
                        ctx.lineWidth = 0.5;
                        ctx.stroke();
                    }
                }
            }
        }
    }

    // ── Engagement Visual Effects ────────────────────────────────

    _drawEngageEffects() {
        const ctx = this.ctx;

        for (let i = this.engageEffects.length - 1; i >= 0; i--) {
            const fx = this.engageEffects[i];
            const elapsed = Date.now() - fx.startTime;
            const progress = Math.min(elapsed / fx.duration, 1);

            if (progress >= 1) {
                this.engageEffects.splice(i, 1);
                continue;
            }

            // Shockwave ring (from explosions)
            if (fx.method === '__SHOCKWAVE__') {
                const [cx, cy] = this._worldToScreen(fx.startX, fx.startY);
                const maxR = this._metersToPixels(200);
                const r = progress * maxR;
                const alpha = (1 - progress) * 0.5;

                ctx.save();
                ctx.beginPath();
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.strokeStyle = `rgba(255, 200, 50, ${alpha})`;
                ctx.lineWidth = 3 * (1 - progress);
                ctx.shadowColor = 'rgba(255, 200, 50, 0.5)';
                ctx.shadowBlur = 10;
                ctx.stroke();
                ctx.restore();
                continue;
            }

            // Origin: blue force asset position (or FOB center fallback)
            const [originSx, originSy] = (fx.originX !== undefined)
                ? this._worldToScreen(fx.originX, fx.originY)
                : this._toPixel(this.baseLat, this.baseLon);

            // Get current drone position (it may have moved)
            const drone = this.drones.find(d => d.id === fx.droneId);
            const targetX = drone ? drone.x : fx.startX;
            const targetY = drone ? drone.y : fx.startY;
            const [targetSx, targetSy] = this._worldToScreen(targetX, targetY);

            ctx.save();

            if (fx.method === 'KINETIC' || fx.method === 'COMBINED') {
                // Missile dot traveling from blue force asset to target
                const mx = originSx + (targetSx - originSx) * progress;
                const my = originSy + (targetSy - originSy) * progress;

                // Missile trail
                for (let t = 0; t < 10; t++) {
                    const tp = Math.max(0, progress - t * 0.015);
                    const tx = originSx + (targetSx - originSx) * tp;
                    const ty = originSy + (targetSy - originSy) * tp;
                    const a = (1 - t / 10) * 0.6;
                    ctx.beginPath();
                    ctx.arc(tx, ty, 3 - t * 0.25, 0, Math.PI * 2);
                    ctx.fillStyle = `rgba(255, 51, 102, ${a})`;
                    ctx.fill();
                }

                // Missile head
                ctx.beginPath();
                ctx.arc(mx, my, 4, 0, Math.PI * 2);
                ctx.fillStyle = '#ff3366';
                ctx.shadowColor = '#ff3366';
                ctx.shadowBlur = 15;
                ctx.fill();
            }

            if (fx.method === 'ELECTRONIC' || fx.method === 'COMBINED') {
                // Expanding jamming rings from EW vehicle
                const maxRadius = Math.sqrt(
                    (targetSx - originSx) ** 2 + (targetSy - originSy) ** 2);

                for (let ring = 0; ring < 3; ring++) {
                    const rp = ((progress * 4 + ring * 0.33) % 1);
                    const r = rp * maxRadius;
                    const a = (1 - rp) * 0.25;

                    ctx.beginPath();
                    ctx.arc(originSx, originSy, r, 0, Math.PI * 2);
                    ctx.strokeStyle = `rgba(0, 229, 255, ${a})`;
                    ctx.lineWidth = 2;
                    ctx.stroke();
                }
            }

            ctx.restore();
        }
    }

    // ── Particle System ─────────────────────────────────────────

    _updateParticles(dt) {
        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i];
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vx *= 0.96;
            p.vy *= 0.96;
            p.life -= p.decay * dt;

            if (p.life <= 0) {
                this.particles.splice(i, 1);
            }
        }
        // Cap max particles
        if (this.particles.length > 500) {
            this.particles.splice(0, this.particles.length - 500);
        }
    }

    _drawParticles() {
        const ctx = this.ctx;
        for (const p of this.particles) {
            const [sx, sy] = this._worldToScreen(p.x, p.y);
            if (sx < -50 || sx > this.w + 50 || sy < -50 || sy > this.h + 50) continue;

            const size = p.size * Math.max(0.2, p.life);
            ctx.save();
            ctx.globalAlpha = p.life * 0.85;
            ctx.shadowColor = p.color;
            ctx.shadowBlur = 4;
            ctx.beginPath();
            ctx.arc(sx, sy, size, 0, Math.PI * 2);
            ctx.fillStyle = p.color;
            ctx.fill();
            ctx.restore();
        }
    }
}
