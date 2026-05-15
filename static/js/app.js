/**
 * AEGIS Counter-UAS — Main Application Controller.
 *
 * Manages WebSocket connection, UI updates, engagement flow,
 * and coordinates between radar/airspace renderers.
 */

const AEGIS = (() => {
    'use strict';

    // ── State ────────────────────────────────────────────────────

    let ws = null;
    let radar = null;
    let rfSpectrum = null;
    let airspace = null;
    let reconnectTimer = null;
    let currentDrones = [];
    let selectedDrone = null;
    let scenarioActive = false;
    let currentResources = { interceptors: 12, jammer_cycles: 8, combined_salvos: 4 };
    let autoEngageEnabled = false;
    let missionClockInterval = null;
    let prevMLCounts = { classify: 0, trajectory: 0, threat_score: 0 };

    // ── Initialization ───────────────────────────────────────────

    function init() {
        // Initialize renderers
        radar = new RadarSweep('radarCanvas');
        rfSpectrum = new RFSpectrum('rfCanvas');
        airspace = new AirspaceMap('airspaceMap');

        // Connect WebSocket
        connectWS();

        // Load ROE configuration
        loadROE();

        // Make all card panels collapsible
        initCollapsiblePanels();

        console.log('[AEGIS] Counter-UAS system initialized');
    }

    // ── WebSocket ────────────────────────────────────────────────

    function connectWS() {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${location.host}/ws`;

        ws = new WebSocket(wsUrl);

        ws.onopen = () => {
            console.log('[AEGIS] WebSocket connected');
            if (reconnectTimer) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
        };

        ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                handleMessage(msg);
            } catch (e) {
                console.error('[AEGIS] Parse error:', e);
            }
        };

        ws.onclose = () => {
            console.log('[AEGIS] WebSocket disconnected, reconnecting...');
            reconnectTimer = setTimeout(connectWS, 2000);
        };

        ws.onerror = (err) => {
            console.error('[AEGIS] WebSocket error:', err);
        };

        // Keepalive ping
        setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ping' }));
            }
        }, 15000);
    }

    // ── Message Handling ─────────────────────────────────────────

    function handleMessage(msg) {
        switch (msg.type) {
            case 'state':
                handleState(msg);
                break;
            case 'detection':
                handleDetection(msg);
                break;
            case 'wave':
                handleWave(msg);
                break;
            case 'engage':
                handleEngage(msg);
                break;
            case 'kill':
                handleKill(msg);
                break;
            case 'impact':
                handleImpact(msg);
                break;
            case 'narration':
                handleNarration(msg);
                break;
            case 'acoustic_detection':
                handleAcousticDetection(msg);
                break;
            case 'auto_engage_status':
                handleAutoEngageStatus(msg);
                break;
            case 'auto_engage_decision':
                handleAutoEngageDecision(msg);
                break;
            case 'scenario_complete':
                handleScenarioComplete(msg);
                break;
            case 'reset':
                handleReset();
                break;
            case 'engage_abort':
                handleEngageAbort(msg);
                break;
            case 'mission_complete':
                addDetectionLog(`${msg.drone_id} completed mission at ${msg.target_name} — RTB`, 'info');
                break;
            case 'rtb_escaped':
                addDetectionLog(`${msg.drone_id} returned to base`, 'info');
                break;
        }
    }

    function handleState(msg) {
        currentDrones = msg.drones || [];
        scenarioActive = true;

        // Update renderers
        radar.updateBlips(currentDrones);
        airspace.updateDrones(currentDrones);
        airspace.updateEngagements(msg.engagements);

        // Update defense status
        updateDefenseStatus(msg.defense_status);

        // Update sensor indicators
        if (msg.sensors) updateSensors(msg.sensors);

        // Update stats
        if (msg.stats) updateStats(msg.stats);

        // Update resources
        if (msg.resources) updateResources(msg.resources);

        // Update threat list
        updateThreatList(currentDrones);

        // Update engagement queue
        updateEngagementQueue(msg.engagements, currentDrones);

        // Update radar contact count
        const active = currentDrones.filter(d => d.status === 'TRACKING' || d.status === 'ENGAGED');
        document.getElementById('radarContactCount').textContent = `${active.length} CONTACTS`;

        // Mission clock
        if (msg.elapsed) {
            updateMissionClock(msg.elapsed);
        }

        // Auto-engage status sync
        if (msg.auto_engage !== undefined && msg.auto_engage !== autoEngageEnabled) {
            autoEngageEnabled = msg.auto_engage;
            updateAutoEngageButton();
        }

        // ML inference metrics
        if (msg.ml_metrics) updateMLMetrics(msg.ml_metrics);

        // Blue force assets
        if (msg.blue_force) airspace.updateBlueForce(msg.blue_force);

        // FOB targets and damage state
        if (msg.fob_targets) airspace.updateFOBTargets(msg.fob_targets);
        if (msg.damaged_targets) airspace.updateDamagedTargets(msg.damaged_targets);

        // Per-launcher status
        if (msg.launchers) {
            updateLaunchers(msg.launchers);
            airspace.updateLauncherStatus(msg.launchers);
        }

        // Cost dashboard
        if (msg.costs) updateCosts(msg.costs);

        // Operator stress
        if (msg.stress) updateStress(msg.stress);

        // Show AAR button when scenario complete (5 waves now)
        const totalWaves = (msg.stats && msg.stats.total_waves) || 5;
        if (msg.stats && msg.stats.wave >= totalWaves && msg.stats.active === 0 && msg.stats.engaged === 0) {
            document.getElementById('btnAAR').style.display = '';
        }
    }

    function handleDetection(msg) {
        const d = msg.drone;
        addDetectionLog(d);
        addInferenceFeedEntry(d);

        // Audio cue (short beep)
        playTone(800, 80, 0.1);
    }

    function handleEngageAbort(msg) {
        // Phase failure — engagement aborted
        const existing = document.querySelector('.abort-toast');
        if (existing) existing.remove();
        const el = document.createElement('div');
        el.className = 'abort-toast';
        el.innerHTML = `
            <span class="abort-icon">&#9888;</span>
            <span class="abort-label">${msg.phase} FAILED</span>
            <span class="abort-id">${msg.drone_id}</span>
            <span class="abort-reason">${msg.reason}</span>
        `;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3000);
        playTone(200, 200, 0.1);
    }

    function handleWave(msg) {
        // Show wave notification overlay
        showWaveNotification(msg.wave, msg.description, msg.adaptive, msg.adaptation_detail);

        if (msg.defense_status) updateDefenseStatus(msg.defense_status);
        if (msg.sensors) updateSensors(msg.sensors);

        // Update RF spectrum jamming state
        if (msg.wave === 3) {
            rfSpectrum.setJamming(true, 0.7);
            document.getElementById('rfStatus').textContent = 'JAMMING';
            document.getElementById('rfStatus').style.color = '#ff3366';
        }

        // Wave 5: Advanced threats — RF-silent drones
        if (msg.wave === 5) {
            rfSpectrum.setJamming(false, 0);
            document.getElementById('rfStatus').textContent = 'RF-SILENT THREATS';
            document.getElementById('rfStatus').style.color = '#ff3366';
        }

        // Audio warning for new wave
        playTone(400, 200, 0.15);
        setTimeout(() => playTone(600, 200, 0.15), 250);
    }

    function handleEngage(msg) {
        // Trigger visual effect on the map
        if (airspace) {
            airspace.addEngageEffect(msg.drone_id, msg.method, msg.time);
        }
        playTone(1200, 100, 0.08);
    }

    function handleKill(msg) {
        addKillLog(msg);
        // Trigger explosion on the map
        if (airspace) {
            airspace.addExplosion(msg.drone_id, msg.result);
        }
        if (msg.result === 'KILL') {
            playTone(200, 300, 0.1);
            setTimeout(() => playTone(400, 200, 0.1), 150);
        } else {
            playTone(150, 400, 0.12);
        }
    }

    function handleImpact(msg) {
        // Trigger explosion at target location on map
        if (msg.target_x !== undefined && msg.target_y !== undefined) {
            airspace.addTargetImpact(msg.target_x, msg.target_y, msg.target_id, msg.target_name, msg.drone_type);
        }
    }

    function handleNarration(msg) {
        showNarrationToast(msg.text);
    }

    function handleAcousticDetection(msg) {
        const existing = document.querySelector('.acoustic-toast');
        if (existing) existing.remove();

        const el = document.createElement('div');
        el.className = 'acoustic-toast';
        el.innerHTML = `
            <span class="acoustic-icon">&#9835;</span>
            <span class="acoustic-label">ACOUSTIC DETECT</span>
            <span class="acoustic-id">${msg.drone_id}</span>
            <span class="acoustic-range">${Math.round(msg.distance)}m</span>
        `;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3000);

        playTone(600, 150, 0.08);
    }

    function handleAutoEngageStatus(msg) {
        autoEngageEnabled = msg.enabled;
        updateAutoEngageButton();
    }

    function handleAutoEngageDecision(msg) {
        // Show compact inline alert in the map area
        const isSkip = msg.decision === 'SKIP';
        let container = document.getElementById('aeAlertStack');
        if (!container) {
            container = document.createElement('div');
            container.id = 'aeAlertStack';
            container.className = 'ae-alert-stack';
            const mapArea = document.querySelector('.airspace-card') || document.body;
            mapArea.appendChild(container);
        }

        const el = document.createElement('div');
        el.className = `ae-alert ${isSkip ? 'skip' : 'engage'}`;
        const methodTag = isSkip ? '' : `<span class="ae-method">${msg.method}</span>`;
        el.innerHTML = `<span class="ae-tag">${isSkip ? 'SKIP' : 'AI'}</span>${methodTag}<span class="ae-id">${msg.drone_id}</span><span class="ae-detail">${formatType(msg.classified_type || '')} T:${Math.round(msg.threat_score || 0)}</span>`;
        container.appendChild(el);

        // Keep max 5 alerts visible
        while (container.children.length > 5) container.firstChild.remove();
        setTimeout(() => { if (el.parentNode) el.remove(); }, 5000);

        if (isSkip) {
            playTone(300, 100, 0.05);
        }
    }

    function handleScenarioComplete(msg) {
        scenarioActive = false;

        const outcomeText = {
            'VICTORY': 'MISSION SUCCESS',
            'PARTIAL_SUCCESS': 'PARTIAL SUCCESS',
            'BASE_COMPROMISED': 'BASE COMPROMISED',
        }[msg.outcome] || 'MISSION COMPLETE';

        const outcomeClass = {
            'VICTORY': 'victory',
            'PARTIAL_SUCCESS': 'partial',
            'BASE_COMPROMISED': 'defeat',
        }[msg.outcome] || '';

        const s = msg.stats;
        const min = Math.floor(s.duration / 60);
        const sec = Math.round(s.duration % 60).toString().padStart(2, '0');

        const overlay = document.createElement('div');
        overlay.className = 'scenario-complete-overlay';
        overlay.innerHTML = `
            <div class="scenario-complete-card ${outcomeClass}">
                <div class="sc-assessment-label">ASSESSMENT</div>
                <div class="sc-grade sc-grade-text">${msg.grade}</div>
                <div class="sc-outcome">${outcomeText}</div>
                <div class="sc-subtitle">OPERATION HIVE STORM</div>
                <div class="sc-stats">
                    <div class="sc-stat"><span class="sc-val">${s.kills}</span><span class="sc-lbl">KILLS</span></div>
                    <div class="sc-stat"><span class="sc-val" style="color:#ff3366">${s.impacts}</span><span class="sc-lbl">IMPACTS</span></div>
                    <div class="sc-stat"><span class="sc-val" style="color:#ffaa00">${s.escaped}</span><span class="sc-lbl">ESCAPED</span></div>
                    <div class="sc-stat"><span class="sc-val">${s.kill_rate}%</span><span class="sc-lbl">RATE</span></div>
                    <div class="sc-stat"><span class="sc-val">${min}:${sec}</span><span class="sc-lbl">DURATION</span></div>
                    <div class="sc-stat"><span class="sc-val" style="color:${(s.exchange_ratio||0) > 20 ? '#ff3366' : '#ffaa00'}">${s.exchange_ratio ? s.exchange_ratio + ':1' : '--'}</span><span class="sc-lbl">COST RATIO</span></div>
                    <div class="sc-stat"><span class="sc-val">${s.defender_cost ? formatCost(s.defender_cost) : '--'}</span><span class="sc-lbl">SPENT</span></div>
                </div>
                <button class="btn-cyber btn-start" onclick="this.closest('.scenario-complete-overlay').remove(); AEGIS.requestAAR()">
                    <span class="btn-text">VIEW AFTER-ACTION REPORT</span>
                </button>
            </div>
        `;
        document.body.appendChild(overlay);

        // Victory/defeat sound
        if (msg.outcome === 'VICTORY') {
            playTone(523, 200, 0.12);
            setTimeout(() => playTone(659, 200, 0.12), 200);
            setTimeout(() => playTone(784, 300, 0.15), 400);
        } else if (msg.outcome === 'BASE_COMPROMISED') {
            playTone(200, 500, 0.15);
            setTimeout(() => playTone(150, 600, 0.12), 400);
        } else {
            playTone(440, 300, 0.1);
            setTimeout(() => playTone(349, 400, 0.1), 300);
        }
    }

    function handleReset() {
        currentDrones = [];
        scenarioActive = false;
        autoEngageEnabled = false;
        currentResources = { interceptors: 12, jammer_cycles: 8, combined_salvos: 4 };
        radar.updateBlips([]);
        airspace.updateDrones([]);
        airspace.updateEngagements({});
        airspace.updateBlueForce([]);
        airspace.updateLauncherStatus([]);
        airspace.updateDamagedTargets([]);
        rfSpectrum.setJamming(false, 0);

        // Reset new UI elements
        const launcherBar = document.getElementById('launcherBar');
        if (launcherBar) launcherBar.innerHTML = '';
        updateCosts({ defender_total: 0, attacker_total: 0, exchange_ratio: 0, last_engagement_cost: 0 });
        updateStress({ level: 0 });

        updateDefenseStatus('NORMAL');
        updateSensors({
            radar: { status: 'ONLINE', strength: 100 },
            rf: { status: 'ONLINE', strength: 100 },
            optical: { status: 'ONLINE', strength: 100 },
            acoustic: { status: 'ONLINE', strength: 100 },
        });
        updateStats({ active: 0, engaged: 0, neutralized: 0, escaped: 0,
                       kills: 0, misses: 0, wave: 0, total_waves: 5,
                       impacts: 0, success_rate: 0 });
        updateResources(currentResources);
        updateAutoEngageButton();
        updateMissionClock(0);

        document.getElementById('threatList').innerHTML = '';
        document.getElementById('engageList').innerHTML = '';
        document.getElementById('killList').innerHTML = '';
        document.getElementById('detectionLog').innerHTML = '';
        document.getElementById('radarContactCount').textContent = '0 CONTACTS';
        document.getElementById('rfStatus').textContent = 'MONITORING';
        document.getElementById('rfStatus').style.color = '';
        document.getElementById('threatCount').textContent = '0 THREATS';
        document.getElementById('engageCount').textContent = '0';
        document.getElementById('detectionCount').textContent = '0';
        document.getElementById('analysisText').textContent =
            'System standing by. Initiate HIVE STORM to begin counter-UAS operations.';
        document.getElementById('metricsGrid').innerHTML = '';
        document.getElementById('metricsGrid').style.display = 'none';
        document.getElementById('btnAAR').style.display = 'none';

        // Reset inference feed
        const feedList = document.getElementById('inferenceFeedList');
        if (feedList) feedList.innerHTML = '';
        inferenceFeedTotal = 0;
        const feedCount = document.getElementById('inferenceFeedCount');
        if (feedCount) feedCount.textContent = '0 decisions';

        // Remove any scenario complete overlay
        const overlay = document.querySelector('.scenario-complete-overlay');
        if (overlay) overlay.remove();
    }

    // ── UI Updates ───────────────────────────────────────────────

    function updateDefenseStatus(status) {
        const el = document.getElementById('defenseLevel');
        el.textContent = status;
        el.className = 'defense-level';
        if (status === 'ELEVATED') el.classList.add('elevated');
        else if (status === 'HIGH') el.classList.add('high');
        else if (status === 'CRITICAL') el.classList.add('critical');
    }

    function updateSensors(sensors) {
        for (const [key, info] of Object.entries(sensors)) {
            const chip = document.getElementById('sensor' + key.charAt(0).toUpperCase() + key.slice(1));
            const dot = chip ? chip.querySelector('.sensor-dot') : null;
            const val = document.getElementById(key + 'Strength');

            if (!chip || !dot || !val) continue;

            val.textContent = info.strength + '%';

            // Reset classes
            chip.className = 'sensor-chip';
            dot.className = 'sensor-dot';

            if (info.strength >= 80) {
                dot.classList.add('online');
            } else if (info.strength >= 50) {
                dot.classList.add('degraded');
                chip.classList.add('degraded');
            } else {
                dot.classList.add('jammed');
                chip.classList.add('jammed');
            }
        }
    }

    function updateStats(stats) {
        setText('#statActive .stat-value', stats.active);
        setText('#statEngaged .stat-value', stats.engaged);
        setText('#statKills .stat-value', stats.kills);
        setText('#statEscaped .stat-value', stats.escaped || 0);
        setText('#statImpacts .stat-value', stats.impacts || 0);

        const rate = stats.success_rate !== undefined ? stats.success_rate : 0;
        setText('#statRate .stat-value', rate + '%');

        const totalWaves = stats.total_waves || 5;
        setText('#statWave .stat-value', stats.wave > 0 ? stats.wave + '/' + totalWaves : '--');

        // Color impacts red if > 0
        const impactEl = document.querySelector('#statImpacts .stat-value');
        if (impactEl && stats.impacts > 0) impactEl.style.color = '#ff3366';

        // Color escaped yellow if > 0
        const escapedEl = document.querySelector('#statEscaped .stat-value');
        if (escapedEl && stats.escaped > 0) escapedEl.style.color = '#ffaa00';
    }

    function updateResources(resources) {
        currentResources = resources;
        setText('#resInterceptors', resources.interceptors);
        setText('#resJammers', resources.jammer_cycles);
        setText('#resCombined', resources.combined_salvos);

        colorResource('#resInterceptors', resources.interceptors, 12);
        colorResource('#resJammers', resources.jammer_cycles, 8);
        colorResource('#resCombined', resources.combined_salvos, 4);
    }

    function colorResource(selector, current, max) {
        const el = document.querySelector(selector);
        if (!el) return;
        const pct = current / max;
        if (pct <= 0) el.style.color = '#ff3366';
        else if (pct <= 0.25) el.style.color = '#ff6b2b';
        else if (pct <= 0.5) el.style.color = '#ffaa00';
        else el.style.color = '#00ff88';
    }

    // ── Live Inference Feed ──────────────────────────────────────

    let inferenceFeedTotal = 0;
    const INFERENCE_FEED_MAX = 12;

    function addInferenceFeedEntry(drone) {
        const list = document.getElementById('inferenceFeedList');
        if (!list) return;

        const ex = drone.classify_extras || {};
        const sc = ex.sensor_contributions || {};
        const ms = ex.classify_ms || 0;
        const conf = (drone.confidence * 100).toFixed(0);
        const type = (drone.classified_type || '?').toUpperCase();
        const threat = Math.round(drone.threat_score || 0);

        // Top sensor contributor
        let topSensor = '';
        let topVal = 0;
        for (const [k, v] of Object.entries(sc)) {
            if (v > topVal) { topVal = v; topSensor = k.toUpperCase(); }
        }

        // Sensor bar segments
        const sensorHtml = ['radar', 'rf', 'optical', 'acoustic']
            .map(s => `<span class="if-sf if-sf-${s}" style="flex:${(sc[s] || 0) * 100}"></span>`)
            .join('');

        // Threat class
        let tClass = 'low';
        if (threat >= 80) tClass = 'critical';
        else if (threat >= 60) tClass = 'high';
        else if (threat >= 35) tClass = 'moderate';

        const el = document.createElement('div');
        el.className = 'if-entry if-entry-new';
        el.innerHTML = `<span class="if-id">${drone.id}</span>`
            + `<span class="if-type if-type-${type.toLowerCase()}">${type}</span>`
            + `<span class="if-conf">${conf}%</span>`
            + `<span class="if-sensor-bar">${sensorHtml}</span>`
            + `<span class="if-primary-sensor">${topSensor}</span>`
            + `<span class="if-threat if-threat-${tClass}">${threat}</span>`
            + `<span class="if-ms">${ms.toFixed(1)}ms</span>`;

        list.prepend(el);
        requestAnimationFrame(() => el.classList.remove('if-entry-new'));

        // Trim old entries
        while (list.children.length > INFERENCE_FEED_MAX) {
            list.lastChild.remove();
        }

        inferenceFeedTotal++;
        const countEl = document.getElementById('inferenceFeedCount');
        if (countEl) countEl.textContent = inferenceFeedTotal + ' decisions';
    }

    function updateMLMetrics(m) {
        // Header edge AI bar
        setText('#eaiModels', m.models_active);
        setText('#eaiThroughput', m.throughput_per_sec);
        const totalCount = m.classify.count + m.trajectory.count + m.threat_score.count;
        const totalMs = (m.classify.avg_ms * m.classify.count
                       + m.trajectory.avg_ms * m.trajectory.count
                       + m.threat_score.avg_ms * m.threat_score.count);
        const overallAvg = totalCount > 0 ? (totalMs / totalCount).toFixed(1) : '0';
        setText('#eaiLatency', overallAvg);

        // Edge AI bar: cumulative counter + active state
        setText('#eaiCumulativeCount', totalCount);
        const eaiBar = document.querySelector('.edge-ai-bar');
        if (eaiBar) {
            if (m.throughput_per_sec > 0) eaiBar.classList.add('active');
            else eaiBar.classList.remove('active');
        }

        // Pipeline stages — pulse on new inference
        const stages = [
            { key: 'classify', selector: '#mlPipeline .ml-stage:nth-child(1)' },
            { key: 'trajectory', selector: '#mlPipeline .ml-stage:nth-child(3)' },
            { key: 'threat_score', selector: '#mlPipeline .ml-stage:nth-child(5)' },
        ];
        for (const s of stages) {
            const newCount = m[s.key].count;
            if (newCount > prevMLCounts[s.key]) {
                const el = document.querySelector(s.selector);
                if (el) {
                    el.classList.add('ml-active');
                    clearTimeout(el._mlPulseTimer);
                    el._mlPulseTimer = setTimeout(() => el.classList.remove('ml-active'), 400);
                }
            }
            prevMLCounts[s.key] = newCount;
        }

        setText('#mlClassifyCount', m.classify.count);
        setText('#mlClassifyAvg', m.classify.avg_ms);
        setText('#mlClassifyLast', m.classify.last_ms);
        setText('#mlTrajectoryCount', m.trajectory.count);
        setText('#mlTrajectoryAvg', m.trajectory.avg_ms);
        setText('#mlTrajectoryLast', m.trajectory.last_ms);
        setText('#mlThreatCount', m.threat_score.count);
        setText('#mlThreatAvg', m.threat_score.avg_ms);
        setText('#mlThreatLast', m.threat_score.last_ms);

        // Latency bars (scale: 0-5ms → 0-100%)
        const maxMs = 5;
        setBarWidth('#mlClassifyBar', m.classify.last_ms, maxMs);
        setBarWidth('#mlTrajectoryBar', m.trajectory.last_ms, maxMs);
        setBarWidth('#mlThreatBar', m.threat_score.last_ms, maxMs);
    }

    function setBarWidth(selector, value, maxVal) {
        const el = document.querySelector(selector);
        if (el) el.style.width = Math.min(100, (value / maxVal) * 100) + '%';
    }

    function formatCost(n) {
        if (n >= 1000000) return '$' + (n / 1000000).toFixed(1) + 'M';
        if (n >= 1000) return '$' + (n / 1000).toFixed(0) + 'K';
        return '$' + n;
    }

    function updateLaunchers(launchers) {
        const container = document.getElementById('launcherBar');
        if (!container) return;

        // Build set of current launcher IDs
        const currentIds = new Set(launchers.map(l => l.id));
        for (const el of [...container.querySelectorAll('.launcher-chip')]) {
            if (!currentIds.has(el.dataset.launcherId)) el.remove();
        }

        for (const l of launchers) {
            let el = container.querySelector(`.launcher-chip[data-launcher-id="${l.id}"]`);
            const isKinetic = l.type === 'kinetic';
            const current = isKinetic ? l.rounds : l.cycles;
            const max = isKinetic ? l.max_rounds : l.max_cycles;
            const statusClass = l.status === 'READY' ? 'ready'
                : l.status === 'RELOADING' ? 'reloading' : 'winchester';

            if (el) {
                // Update in place
                el.className = `launcher-chip ${statusClass}`;
                const pips = el.querySelector('.launcher-pips');
                if (pips) {
                    let pipHtml = '';
                    for (let i = 0; i < max; i++) {
                        pipHtml += `<span class="launcher-pip${i < current ? '' : ' spent'}"></span>`;
                    }
                    pips.innerHTML = pipHtml;
                }
                const statusEl = el.querySelector('.launcher-status-text');
                if (statusEl) {
                    if (l.status === 'RELOADING') {
                        statusEl.textContent = Math.ceil(l.reload_remaining || 0) + 's';
                    } else if (l.status !== 'READY') {
                        statusEl.textContent = 'WINCHESTER';
                    } else {
                        statusEl.textContent = '';
                    }
                }
            } else {
                el = document.createElement('div');
                el.className = `launcher-chip ${statusClass}`;
                el.dataset.launcherId = l.id;
                let pipHtml = '';
                for (let i = 0; i < max; i++) {
                    pipHtml += `<span class="launcher-pip${i < current ? '' : ' spent'}"></span>`;
                }
                el.innerHTML = `
                    <span class="launcher-name">${l.id}</span>
                    <span class="launcher-pips">${pipHtml}</span>
                    <span class="launcher-status-text"></span>
                `;
                container.appendChild(el);
            }
        }
    }

    function updateCosts(costs) {
        const defEl = document.getElementById('costDefender');
        if (defEl) defEl.textContent = formatCost(costs.defender_total);
        const attEl = document.getElementById('costAttacker');
        if (attEl) attEl.textContent = formatCost(costs.attacker_total);
        const ratioEl = document.getElementById('costRatio');
        if (ratioEl && costs.exchange_ratio > 0) {
            ratioEl.textContent = costs.exchange_ratio + ':1';
            ratioEl.style.color = costs.exchange_ratio > 20 ? '#ff3366'
                : costs.exchange_ratio > 5 ? '#ffaa00' : '#00ff88';
        }
        const lastEl = document.getElementById('costLast');
        if (lastEl && costs.last_engagement_cost > 0) {
            lastEl.textContent = formatCost(costs.last_engagement_cost);
        }
    }

    function updateStress(stress) {
        const fill = document.getElementById('stressBarFill');
        const val = document.getElementById('stressValue');
        const meter = document.getElementById('stressMeter');
        if (!fill || !val || !meter) return;

        fill.style.width = stress.level + '%';
        val.textContent = Math.round(stress.level);

        meter.className = 'stress-meter';
        if (stress.level > 70) {
            meter.classList.add('overwhelmed');
            fill.style.background = '#ff3366';
        } else if (stress.level > 40) {
            meter.classList.add('degraded');
            fill.style.background = '#ffaa00';
        } else {
            fill.style.background = '#00ff88';
        }
    }

    function updateThreatList(drones) {
        const container = document.getElementById('threatList');
        const tracking = drones
            .filter(d => d.status === 'TRACKING' || d.status === 'ENGAGED')
            .sort((a, b) => b.threat_score - a.threat_score);

        document.getElementById('threatCount').textContent = tracking.length + ' THREATS';

        // Build a set of current drone IDs for removal check
        const currentIds = new Set(tracking.map(d => d.id));

        // Remove items no longer in tracking
        for (const el of [...container.querySelectorAll('.threat-item')]) {
            if (!currentIds.has(el.dataset.droneId)) el.remove();
        }

        // Update or insert each drone item in order
        let prevEl = null;
        for (const d of tracking) {
            const threatClass = d.threat_score > 75 ? 'critical'
                : d.threat_score > 50 ? 'high'
                : d.threat_score > 25 ? 'moderate' : '';
            const statusClass = d.status === 'ENGAGED' ? 'engaged' : '';
            const decoyClass = d.is_decoy ? 'decoy-item' : '';
            const dist = Math.sqrt(d.x * d.x + d.y * d.y);
            const circumference = 2 * Math.PI * 14;
            const offset = circumference - (d.threat_score / 100) * circumference;
            const ringColor = d.threat_score > 75 ? '#ff3366'
                : d.threat_score > 50 ? '#FF6B2B'
                : d.threat_score > 25 ? '#ffaa00' : '#00ff88';
            const tti = d.tti || 9999;
            const ttiStr = tti < 999 ? Math.round(tti) + 's' : '--';
            const ttiColor = tti < 15 ? '#ff3366' : tti < 30 ? '#ffaa00' : '#00ff88';
            const rfFp = d.rf_fingerprint || 'Unknown';
            const rfMatch = d.rf_match_pct || 0;
            const decoyTag = d.is_decoy ? '<span class="decoy-tag">DECOY</span>' : '';

            let el = container.querySelector(`.threat-item[data-drone-id="${d.id}"]`);
            if (el) {
                // Update existing element in-place (no blink)
                el.className = `threat-item ${threatClass} ${statusClass} ${decoyClass}`.trim();

                const ringFill = el.querySelector('.ring-fill');
                if (ringFill) {
                    ringFill.setAttribute('stroke', ringColor);
                    ringFill.setAttribute('stroke-dashoffset', offset);
                }
                const scoreText = el.querySelector('.threat-score-text');
                if (scoreText) {
                    scoreText.textContent = Math.round(d.threat_score);
                    scoreText.style.color = ringColor;
                }
                const infoId = el.querySelector('.threat-id');
                if (infoId) infoId.innerHTML = `${d.id} ${decoyTag}`;
                const infoType = el.querySelector('.threat-type');
                if (infoType) infoType.textContent = `${formatType(d.classified_type)} (${(d.confidence * 100).toFixed(0)}%)`;
                const infoMeta = el.querySelector('.threat-meta');
                if (infoMeta) infoMeta.innerHTML = `${Math.round(dist)}m | ${d.speed.toFixed(0)}m/s | TTI: <span style="color:${ttiColor}">${ttiStr}</span>`;
                const infoTarget = el.querySelector('.threat-target');
                if (infoTarget) infoTarget.textContent = d.target_name ? `\u2192 ${d.target_name}` : '';
                const infoRf = el.querySelector('.threat-rf');
                if (infoRf) infoRf.textContent = `${rfFp} (${rfMatch}%)`;
                const infoDrivers = el.querySelector('.threat-drivers');
                if (infoDrivers) {
                    const drivers = d.threat_drivers && d.threat_drivers.length
                        ? d.threat_drivers.join(' \u00b7 ')
                        : _getTopDrivers(d.classify_extras) || '';
                    infoDrivers.textContent = drivers ? '\u25b8 ' + drivers : '';
                }
                const sfBar = el.querySelector('.sensor-fusion-bar');
                if (sfBar && d.classify_extras && d.classify_extras.sensor_contributions) {
                    _updateSensorFusionBar(sfBar, d.classify_extras.sensor_contributions);
                }

                // Update quick-engage buttons
                const actions = el.querySelector('.threat-actions');
                if (actions) {
                    if (d.is_decoy) {
                        actions.innerHTML = '<span class="decoy-warning-sm">DO NOT ENGAGE</span>';
                    } else if (d.status === 'TRACKING') {
                        // Only rebuild if structure changed (was engaged, now tracking, or first time)
                        if (!actions.querySelector('.quick-engage-group')) {
                            actions.innerHTML = _buildQuickEngageButtons(d.id);
                        }
                    } else {
                        if (!actions.querySelector('.engaged-label')) {
                            actions.innerHTML = '<span class="engaged-label" style="color:#00e5ff;font-family:var(--font-mono);font-size:0.5rem;">ENGAGED</span>';
                        }
                    }
                }
            } else {
                // Create new element
                el = document.createElement('div');
                el.className = `threat-item ${threatClass} ${statusClass} ${decoyClass}`.trim();
                el.dataset.droneId = d.id;
                el.onclick = () => AEGIS.openEngageModal(AEGIS.getDroneById(d.id));
                el.innerHTML = `
                    <div class="threat-score-ring">
                        <svg viewBox="0 0 36 36">
                            <circle class="ring-bg" cx="18" cy="18" r="14"/>
                            <circle class="ring-fill" cx="18" cy="18" r="14"
                                stroke="${ringColor}"
                                stroke-dasharray="${circumference}"
                                stroke-dashoffset="${offset}"/>
                        </svg>
                        <span class="threat-score-text" style="color:${ringColor}">${Math.round(d.threat_score)}</span>
                    </div>
                    <div class="threat-info">
                        <span class="threat-id">${d.id} ${decoyTag}</span>
                        <span class="threat-type">${formatType(d.classified_type)} (${(d.confidence * 100).toFixed(0)}%)</span>
                        <span class="threat-meta">${Math.round(dist)}m | ${d.speed.toFixed(0)}m/s | TTI: <span style="color:${ttiColor}">${ttiStr}</span></span>
                        <span class="threat-target">${d.target_name ? '\u2192 ' + d.target_name : ''}</span>
                        <span class="threat-rf">${rfFp} (${rfMatch}%)</span>
                        <span class="threat-drivers">${d.threat_drivers && d.threat_drivers.length ? '\u25b8 ' + d.threat_drivers.join(' \u00b7 ') : (d.classify_extras ? '\u25b8 ' + _getTopDrivers(d.classify_extras) : '')}</span>
                        <div class="sensor-fusion-bar">${d.classify_extras && d.classify_extras.sensor_contributions ? _buildSensorFusionBar(d.classify_extras.sensor_contributions) : ''}</div>
                    </div>
                    <div class="threat-actions">
                        ${d.is_decoy
                            ? '<span class="decoy-warning-sm">DO NOT ENGAGE</span>'
                            : d.status === 'TRACKING'
                                ? _buildQuickEngageButtons(d.id)
                                : '<span class="engaged-label" style="color:#00e5ff;font-family:var(--font-mono);font-size:0.5rem;">ENGAGED</span>'
                        }
                    </div>
                `;
            }

            // Ensure correct order
            const nextSibling = prevEl ? prevEl.nextElementSibling : container.firstElementChild;
            if (el !== nextSibling) {
                container.insertBefore(el, nextSibling);
            }
            prevEl = el;
        }
    }

    function _buildSensorFusionBar(sc) {
        return `<span class="sf-seg sf-radar" style="flex:${sc.radar || 0}"></span>`
             + `<span class="sf-seg sf-rf" style="flex:${sc.rf || 0}"></span>`
             + `<span class="sf-seg sf-optical" style="flex:${sc.optical || 0}"></span>`
             + `<span class="sf-seg sf-acoustic" style="flex:${sc.acoustic || 0}"></span>`;
    }

    function _updateSensorFusionBar(el, sc) {
        const segs = el.querySelectorAll('.sf-seg');
        const vals = [sc.radar || 0, sc.rf || 0, sc.optical || 0, sc.acoustic || 0];
        if (segs.length === 4) {
            segs.forEach((s, i) => s.style.flex = vals[i]);
        } else {
            el.innerHTML = _buildSensorFusionBar(sc);
        }
    }

    function _getTopDrivers(extras) {
        if (!extras || !extras.feature_importance) return '';
        const labels = {speed: 'SPD', altitude: 'ALT', rcs: 'RCS', rf_emissions: 'RF', acoustic_sig: 'ACOU'};
        const sorted = Object.entries(extras.feature_importance)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 2);
        return sorted.map(([k, v]) => `${labels[k] || k} ${(v * 100).toFixed(0)}%`).join(' \u00b7 ');
    }

    function _buildQuickEngageButtons(droneId) {
        return `<div class="quick-engage-group">
            <button class="qe-btn qe-kinetic" title="Kinetic Intercept" onclick="event.stopPropagation(); AEGIS.quickEngage('${droneId}','KINETIC')">K</button>
            <button class="qe-btn qe-electronic" title="RF Jamming" onclick="event.stopPropagation(); AEGIS.quickEngage('${droneId}','ELECTRONIC')">E</button>
            <button class="qe-btn qe-combined" title="Combined" onclick="event.stopPropagation(); AEGIS.quickEngage('${droneId}','COMBINED')">C</button>
        </div>`;
    }

    function updateEngagementQueue(engagements, drones) {
        const container = document.getElementById('engageList');
        const engKeys = engagements ? Object.keys(engagements) : [];

        document.getElementById('engageCount').textContent = engKeys.length;

        if (engKeys.length === 0) {
            // Only rebuild if not already showing empty message
            if (!container.querySelector('.engage-empty')) {
                container.innerHTML = '<div class="engage-empty" style="padding:0.4rem;font-family:var(--font-mono);font-size:0.55rem;color:rgba(255,255,255,0.2);">No active engagements</div>';
            }
            return;
        }

        // Remove empty message if present
        const emptyMsg = container.querySelector('.engage-empty');
        if (emptyMsg) emptyMsg.remove();

        // Build set of current engagement drone IDs
        const currentIds = new Set(engKeys);

        // Remove items no longer engaged
        for (const el of [...container.querySelectorAll('.engage-item')]) {
            if (!currentIds.has(el.dataset.droneId)) el.remove();
        }

        // Update or insert each engagement (DOM diffing — no blink)
        for (const [droneId, eng] of Object.entries(engagements)) {
            const phase = eng.phase || 'TRACK';
            const phaseIdx = eng.phase_idx || 0;
            const totalPhases = eng.total_phases || 5;
            const phaseProgress = ((phaseIdx + 1) / totalPhases) * 100;
            const isBda = eng.bda_pending;

            let el = container.querySelector(`.engage-item[data-drone-id="${droneId}"]`);
            if (el) {
                // Update existing element in-place
                const bar = el.querySelector('.engage-progress-bar');
                if (bar) {
                    bar.style.width = phaseProgress + '%';
                    bar.className = 'engage-progress-bar' + (isBda ? ' bda-pending' : '');
                }
                const timer = el.querySelector('.engage-timer');
                if (timer) timer.textContent = isBda ? 'BDA...' : eng.time_remaining.toFixed(1) + 's';
                const phaseEl = el.querySelector('.engage-phase');
                if (phaseEl) phaseEl.textContent = phase;
                const method = el.querySelector('.engage-method');
                if (method) method.textContent = eng.method;
            } else {
                // Create new element
                el = document.createElement('div');
                el.className = 'engage-item';
                el.dataset.droneId = droneId;
                el.innerHTML = `
                    <span class="engage-id">${droneId}</span>
                    <span class="engage-method">${eng.method}</span>
                    <span class="engage-phase">${phase}</span>
                    <div class="engage-progress">
                        <div class="engage-progress-bar${isBda ? ' bda-pending' : ''}" style="width:${phaseProgress}%"></div>
                    </div>
                    <span class="engage-timer">${isBda ? 'BDA...' : eng.time_remaining.toFixed(1) + 's'}</span>
                `;
                container.appendChild(el);
            }
        }
    }

    function addDetectionLog(drone) {
        const container = document.getElementById('detectionLog');
        const count = parseInt(document.getElementById('detectionCount').textContent || '0') + 1;
        document.getElementById('detectionCount').textContent = count;

        const now = new Date();
        const timeStr = now.toTimeString().slice(0, 8);

        const decoyTag = drone.is_decoy ? ' <span style="color:#ffaa00">[DECOY]</span>' : '';

        const entry = document.createElement('div');
        entry.className = 'log-entry';
        entry.innerHTML = `
            <span class="log-time">${timeStr}</span>
            <span class="log-id">${drone.id}</span>
            <span class="log-type">${formatType(drone.classified_type)}</span>
            <span class="log-conf">${(drone.confidence * 100).toFixed(0)}%</span>
            T:${Math.round(drone.threat_score)}${decoyTag}
        `;

        container.insertBefore(entry, container.firstChild);

        // Trim old entries
        while (container.children.length > 50) {
            container.removeChild(container.lastChild);
        }
    }

    function addKillLog(msg) {
        const container = document.getElementById('killList');

        const entry = document.createElement('div');
        entry.className = 'kill-entry';
        entry.innerHTML = `
            <span class="kill-result ${msg.result.toLowerCase()}">${msg.result}</span>
            <span class="kill-id">${msg.drone_id}</span>
            <span class="kill-method">${msg.method}</span>
        `;

        container.insertBefore(entry, container.firstChild);

        while (container.children.length > 30) {
            container.removeChild(container.lastChild);
        }
    }

    function showWaveNotification(wave, desc, adaptive, adaptationDetail) {
        // Remove existing
        const existing = document.querySelector('.wave-notification');
        if (existing) existing.remove();

        const el = document.createElement('div');
        el.className = 'wave-notification';
        if (adaptive) {
            el.innerHTML = `
                <div class="wave-number" style="color:#ffaa00">WAVE ${wave}</div>
                <div class="wave-adaptation">&#9888; ADVERSARY ADAPTED</div>
                <div class="wave-desc">${desc}</div>
            `;
        } else {
            el.innerHTML = `
                <div class="wave-number">WAVE ${wave}</div>
                <div class="wave-desc">${desc}</div>
            `;
        }
        document.body.appendChild(el);
        setTimeout(() => el.remove(), adaptive ? 5000 : 3500);
    }

    function showNarrationToast(text) {
        // Remove existing
        const existing = document.querySelector('.narration-toast');
        if (existing) existing.remove();

        const el = document.createElement('div');
        el.className = 'narration-toast';
        el.innerHTML = `
            <div class="narration-label">AEGIS AI TACTICAL ADVISOR</div>
            <div class="narration-text">${renderMarkdown(text)}</div>
        `;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 7000);
    }

    // ── Engagement Modal ─────────────────────────────────────────

    async function openEngageModal(drone) {
        if (!drone || drone.status !== 'TRACKING') return;
        selectedDrone = drone;

        const dist = Math.sqrt(drone.x * drone.x + drone.y * drone.y);
        const bearing = ((Math.atan2(drone.y, drone.x) * 180 / Math.PI) + 360) % 360;
        const tti = drone.tti || 9999;
        const ttiStr = tti < 999 ? Math.round(tti) + 's' : 'N/A';
        const ttiColor = tti < 15 ? '#ff3366' : tti < 30 ? '#ffaa00' : '#00e5ff';

        document.getElementById('modalDroneInfo').innerHTML = `
            <strong style="color:#FF6B2B">${drone.id}</strong> — ${formatType(drone.classified_type)}<br>
            RF ID: <span style="color:#00e5ff">${drone.rf_fingerprint || 'Unknown'}</span> (${drone.rf_match_pct || 0}% match)<br>
            Confidence: ${(drone.confidence * 100).toFixed(1)}% | Threat: ${Math.round(drone.threat_score)}/100 | TTI: <span style="color:${ttiColor}">${ttiStr}</span><br>
            Distance: ${Math.round(dist)}m | Bearing: ${Math.round(bearing)}&deg;<br>
            Speed: ${drone.speed.toFixed(1)} m/s | Altitude: ${drone.altitude.toFixed(0)}m<br>
            RCS: ${drone.rcs.toFixed(4)} m&sup2; | RF: ${drone.rf_sig.toFixed(2)}<br>
            Wave: ${drone.wave}/5${drone.evasive ? ' | <span style="color:#ff3366">EVASIVE MANEUVERS</span>' : ''}
        `;

        // Sensor fusion breakdown in modal
        const sfSection = document.getElementById('sensorFusionSection');
        if (sfSection && drone.classify_extras && drone.classify_extras.sensor_contributions) {
            sfSection.style.display = '';
            const sc = drone.classify_extras.sensor_contributions;
            const sensorNames = {radar: 'RADAR', rf: 'RF SIGINT', optical: 'OPTICAL', acoustic: 'ACOUSTIC'};
            const sensorColors = {radar: '#00e5ff', rf: '#ff3366', optical: '#00ff88', acoustic: '#9467bd'};
            let sfHtml = '';
            for (const [key, pct] of Object.entries(sc)) {
                sfHtml += `<div class="sf-modal-row">
                    <span class="sf-modal-label" style="color:${sensorColors[key]}">${sensorNames[key]}</span>
                    <div class="sf-modal-track"><div class="sf-modal-fill" style="width:${(pct*100).toFixed(0)}%;background:${sensorColors[key]}"></div></div>
                    <span class="sf-modal-val">${(pct*100).toFixed(0)}%</span>
                </div>`;
            }
            document.getElementById('sfBars').innerHTML = sfHtml;
        } else if (sfSection) {
            sfSection.style.display = 'none';
        }

        // Feature attribution (ML explainability)
        const faSection = document.getElementById('featureAttribution');
        const faBars = document.getElementById('faBars');
        const faProbs = document.getElementById('faProbs');
        if (drone.classify_extras) {
            faSection.style.display = '';
            const imp = drone.classify_extras.feature_importance || {};
            const probs = drone.classify_extras.class_probabilities || {};
            const maxImp = Math.max(...Object.values(imp), 0.01);

            let barsHtml = '';
            const featureLabels = {speed: 'SPEED', altitude: 'ALTITUDE', rcs: 'RADAR RCS', rf_emissions: 'RF EMISSIONS', acoustic_sig: 'ACOUSTIC'};
            const featureColors = {speed: '#ff6b2b', altitude: '#ffaa00', rcs: '#00e5ff', rf_emissions: '#ff3366', acoustic_sig: '#9467bd'};
            for (const [key, val] of Object.entries(imp)) {
                const pct = (val / maxImp * 100).toFixed(0);
                const label = featureLabels[key] || key.toUpperCase();
                const color = featureColors[key] || '#ffffff';
                barsHtml += `<div class="fa-bar-row">
                    <span class="fa-bar-label">${label}</span>
                    <div class="fa-bar-track"><div class="fa-bar-fill" style="width:${pct}%;background:${color}"></div></div>
                    <span class="fa-bar-val">${(val * 100).toFixed(1)}%</span>
                </div>`;
            }
            faBars.innerHTML = barsHtml;

            let probsHtml = '<span class="fa-prob-label">CLASS CONF:</span>';
            const sorted = Object.entries(probs).sort((a, b) => b[1] - a[1]).slice(0, 4);
            for (const [cls, prob] of sorted) {
                const isBest = cls === drone.classified_type;
                probsHtml += `<span class="fa-prob-chip ${isBest ? 'best' : ''}">${formatType(cls)} ${(prob * 100).toFixed(0)}%</span>`;
            }
            faProbs.innerHTML = probsHtml;
        } else {
            faSection.style.display = 'none';
        }

        // Decoy warning
        const decoyBanner = document.getElementById('decoyBanner');
        decoyBanner.style.display = drone.is_decoy ? 'block' : 'none';

        // Fetch recommendation from API
        const recBar = document.getElementById('recommendationBar');
        resetEngageButtons();

        try {
            const resp = await fetch(`/api/recommendation/${drone.id}`);
            const rec = await resp.json();

            // ROE warning banner
            const roeBanner = document.getElementById('roeBanner');
            if (roeBanner) {
                if (rec.roe_allowed === false && rec.roe_reason) {
                    roeBanner.style.display = 'block';
                    roeBanner.textContent = rec.roe_reason;
                } else {
                    roeBanner.style.display = 'none';
                }
            }

            if (rec.recommended) {
                recBar.style.display = 'flex';
                document.getElementById('recMethod').textContent = rec.recommended;
                document.getElementById('recRationale').textContent = rec.rationale;

                updateEngageButton('btnKinetic', 'KINETIC', rec);
                updateEngageButton('btnElectronic', 'ELECTRONIC', rec);
                updateEngageButton('btnCombined', 'COMBINED', rec);
            } else {
                recBar.style.display = 'none';
            }
        } catch (e) {
            recBar.style.display = 'none';
        }

        document.getElementById('engageModal').style.display = 'flex';
    }

    function updateEngageButton(btnId, method, rec) {
        const btn = document.getElementById(btnId);
        if (!btn) return;

        const successPct = rec.success_estimates && rec.success_estimates[method] !== undefined
            ? Math.round(rec.success_estimates[method] * 100) : '??';
        const available = rec.available ? rec.available[method] : true;
        const isRecommended = rec.recommended === method;

        // Update success estimate
        const successEl = btn.querySelector('.engage-success');
        if (successEl) successEl.textContent = successPct + '% est.';

        // Update resource cost
        const costEl = btn.querySelector('.engage-cost');
        if (costEl) {
            if (method === 'KINETIC') costEl.textContent = currentResources.interceptors + ' left';
            else if (method === 'ELECTRONIC') costEl.textContent = currentResources.jammer_cycles + ' left';
            else costEl.textContent = currentResources.combined_salvos + ' left';
        }

        // Recommended badge
        const badge = btn.querySelector('.rec-badge');
        if (badge) badge.style.display = isRecommended ? '' : 'none';

        // Disable if unavailable
        btn.disabled = !available;
        btn.style.opacity = available ? '1' : '0.3';
    }

    function resetEngageButtons() {
        ['btnKinetic', 'btnElectronic', 'btnCombined'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) {
                btn.disabled = false;
                btn.style.opacity = '1';
                const badge = btn.querySelector('.rec-badge');
                if (badge) badge.style.display = 'none';
                const successEl = btn.querySelector('.engage-success');
                if (successEl) successEl.textContent = '';
                const costEl = btn.querySelector('.engage-cost');
                if (costEl) costEl.textContent = '';
            }
        });
    }

    function closeModal() {
        document.getElementById('engageModal').style.display = 'none';
        selectedDrone = null;
    }

    async function confirmEngage(method) {
        if (!selectedDrone) return;

        const droneId = selectedDrone.id;
        closeModal();

        try {
            const resp = await fetch(`/api/engage/${droneId}?method=${method}`, {
                method: 'POST',
            });
            const data = await resp.json();
            if (data.error) {
                showNarrationToast('ENGAGEMENT DENIED: ' + data.error);
                playTone(200, 300, 0.15);
            } else if (data.roe_warning) {
                showNarrationToast('ROE WARNING: ' + data.roe_warning);
                playTone(400, 200, 0.1);
            }
        } catch (e) {
            console.error('[AEGIS] Engage failed:', e);
        }
    }

    // ── Scenario Controls ────────────────────────────────────────

    async function startScenario() {
        const btn = document.getElementById('btnStart');
        btn.disabled = true;
        btn.querySelector('.btn-text').textContent = 'ACTIVE';

        try {
            const resp = await fetch('/api/start', { method: 'POST' });
            const data = await resp.json();
            if (data.status === 'already_running') {
                console.log('[AEGIS] Scenario already running');
            }
        } catch (e) {
            console.error('[AEGIS] Start failed:', e);
            btn.disabled = false;
            btn.querySelector('.btn-text').textContent = 'LAUNCH HIVE STORM';
        }
    }

    async function resetScenario() {
        try {
            await fetch('/api/reset', { method: 'POST' });
            const btn = document.getElementById('btnStart');
            btn.disabled = false;
            btn.querySelector('.btn-text').textContent = 'LAUNCH HIVE STORM';
        } catch (e) {
            console.error('[AEGIS] Reset failed:', e);
        }
    }

    async function requestSwarmAnalysis() {
        const el = document.getElementById('analysisText');
        const metricsGrid = document.getElementById('metricsGrid');
        el.textContent = 'Analyzing swarm patterns';
        el.classList.add('loading');
        metricsGrid.innerHTML = '';
        metricsGrid.style.display = 'none';

        try {
            const resp = await fetch('/api/swarm-analysis');
            const data = await resp.json();
            el.classList.remove('loading');
            el.innerHTML = renderMarkdown(data.analysis);

            // Display quantitative metrics
            if (data.metrics && data.metrics.active_threats !== undefined) {
                const m = data.metrics;
                const satColor = m.saturation_ratio > 1.5 ? '#ff3366'
                    : m.saturation_ratio > 1.0 ? '#ffaa00' : '#00ff88';
                const ttiColor = m.min_tti_seconds < 15 ? '#ff3366'
                    : m.min_tti_seconds < 30 ? '#ffaa00' : '#00ff88';

                metricsGrid.innerHTML = `
                    <div class="metric-item">
                        <span class="metric-value">${m.active_threats}</span>
                        <span class="metric-label">ACTIVE</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-value">${m.attack_vectors}</span>
                        <span class="metric-label">VECTORS</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-value" style="color:${satColor}">${m.saturation_ratio.toFixed(1)}x</span>
                        <span class="metric-label">SATURATION</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-value" style="color:${ttiColor}">${m.min_tti_seconds < 999 ? Math.round(m.min_tti_seconds) + 's' : '--'}</span>
                        <span class="metric-label">MIN TTI</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-value">${m.ew_degradation_pct}%</span>
                        <span class="metric-label">EW DEGRADE</span>
                    </div>
                    <div class="metric-item">
                        <span class="metric-value">${m.decoy_count}</span>
                        <span class="metric-label">DECOYS</span>
                    </div>
                `;
                metricsGrid.style.display = 'grid';
            }
        } catch (e) {
            el.classList.remove('loading');
            el.textContent = 'Analysis unavailable — communication link degraded.';
        }
    }

    async function requestAAR() {
        const modal = document.getElementById('aarModal');
        modal.style.display = 'flex';
        document.getElementById('aarReport').textContent = 'Generating after-action report...';
        document.getElementById('aarStats').innerHTML = '';

        try {
            const resp = await fetch('/api/after-action');
            const data = await resp.json();

            // Stats grid
            const s = data.stats;
            let statsHtml = `
                <div class="aar-stat">
                    <div class="aar-stat-value">${s.total}</div>
                    <div class="aar-stat-label">TOTAL DETECTED</div>
                </div>
                <div class="aar-stat">
                    <div class="aar-stat-value" style="color:#00ff88">${s.neutralized}</div>
                    <div class="aar-stat-label">NEUTRALIZED</div>
                </div>
                <div class="aar-stat">
                    <div class="aar-stat-value" style="color:#ff3366">${s.impacts}</div>
                    <div class="aar-stat-label">IMPACTS</div>
                </div>
                <div class="aar-stat">
                    <div class="aar-stat-value">${s.kills}</div>
                    <div class="aar-stat-label">KILLS</div>
                </div>
                <div class="aar-stat">
                    <div class="aar-stat-value">${s.misses}</div>
                    <div class="aar-stat-label">MISSES</div>
                </div>
                <div class="aar-stat">
                    <div class="aar-stat-value">${s.accuracy}%</div>
                    <div class="aar-stat-label">ML ACCURACY</div>
                </div>
            `;

            // Resource usage from AAR
            if (s.resources_used) {
                const r = s.resources_used;
                statsHtml += `
                    <div class="aar-stat">
                        <div class="aar-stat-value">${r.interceptors_fired || 0}</div>
                        <div class="aar-stat-label">INTERCEPTORS FIRED</div>
                    </div>
                    <div class="aar-stat">
                        <div class="aar-stat-value">${r.jammer_cycles_used || 0}</div>
                        <div class="aar-stat-label">JAMMER CYCLES</div>
                    </div>
                    <div class="aar-stat">
                        <div class="aar-stat-value">${r.combined_salvos_used || 0}</div>
                        <div class="aar-stat-label">COMBINED SALVOS</div>
                    </div>
                `;
            }

            // Type counts from AAR
            if (s.type_counts) {
                for (const [type, count] of Object.entries(s.type_counts)) {
                    statsHtml += `
                        <div class="aar-stat">
                            <div class="aar-stat-value">${count}</div>
                            <div class="aar-stat-label">${type.replace(/_/g, ' ').toUpperCase()}</div>
                        </div>
                    `;
                }
            }

            document.getElementById('aarStats').innerHTML = statsHtml;
            const reportEl = document.getElementById('aarReport');
            if (typeof marked !== 'undefined' && marked.parse) {
                reportEl.innerHTML = marked.parse(data.report);
            } else {
                reportEl.textContent = data.report;
            }
        } catch (e) {
            document.getElementById('aarReport').textContent = 'AAR generation failed.';
        }
    }

    // ── Tactical Advisor ──────────────────────────────────────

    async function askAdvisor(question) {
        if (!question || !question.trim()) return;
        const input = document.getElementById('advisorInput');
        if (input) input.value = '';

        const log = document.getElementById('advisorLog');
        if (!log) return;

        // Add question
        const qEl = document.createElement('div');
        qEl.className = 'advisor-q';
        qEl.textContent = question;
        log.appendChild(qEl);

        // Loading indicator
        const aEl = document.createElement('div');
        aEl.className = 'advisor-a loading';
        aEl.textContent = 'Analyzing...';
        log.appendChild(aEl);
        log.scrollTop = log.scrollHeight;

        // Expand panel
        document.getElementById('advisorPanel').classList.add('expanded');

        try {
            const resp = await fetch('/api/advisor', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ question }),
            });
            const data = await resp.json();
            aEl.classList.remove('loading');
            aEl.innerHTML = renderMarkdown(data.answer || data.error || 'No response');
        } catch (e) {
            aEl.classList.remove('loading');
            aEl.innerHTML = 'Advisor unavailable — communication link degraded.';
        }

        log.scrollTop = log.scrollHeight;

        // Trim to last 5 exchanges (10 elements)
        while (log.children.length > 10) {
            log.removeChild(log.firstChild);
        }
    }

    // ── Auto-Engage Toggle ─────────────────────────────────────

    async function quickEngage(droneId, method) {
        try {
            const resp = await fetch(`/api/engage/${droneId}?method=${method}`, { method: 'POST' });
            const data = await resp.json();
            if (data.error) {
                showNarrationToast('ENGAGEMENT DENIED: ' + data.error);
                playTone(200, 300, 0.15);
            }
        } catch (e) {
            console.error('[AEGIS] Quick engage failed:', e);
        }
    }

    async function toggleAutoEngage() {
        try {
            const resp = await fetch('/api/auto-engage', { method: 'POST' });
            const data = await resp.json();
            autoEngageEnabled = data.enabled;
            updateAutoEngageButton();
        } catch (e) {
            console.error('[AEGIS] Auto-engage toggle failed:', e);
        }
    }

    function updateAutoEngageButton() {
        const btn = document.getElementById('btnAutoEngage');
        if (!btn) return;
        if (autoEngageEnabled) {
            btn.classList.add('active');
            btn.querySelector('.btn-text').textContent = 'AUTO DEFEND ON';
        } else {
            btn.classList.remove('active');
            btn.querySelector('.btn-text').textContent = 'AUTO DEFEND';
        }
    }

    // ── Rules of Engagement ────────────────────────────────────

    let roeVisible = false;

    function toggleROE() {
        roeVisible = !roeVisible;
        const panel = document.getElementById('roePanel');
        if (panel) panel.classList.toggle('open', roeVisible);
    }

    function updateROELabel(slider, suffix) {
        const val = document.getElementById(slider.id + 'Val');
        if (val) val.textContent = slider.value + suffix;
    }

    async function loadROE() {
        try {
            const resp = await fetch('/api/roe');
            const roe = await resp.json();
            const el = (id) => document.getElementById(id);
            if (el('roeMinConfidence')) { el('roeMinConfidence').value = Math.round(roe.min_confidence * 100); el('roeMinConfidenceVal').textContent = Math.round(roe.min_confidence * 100) + '%'; }
            if (el('roeMinThreat')) { el('roeMinThreat').value = roe.min_threat_score; el('roeMinThreatVal').textContent = roe.min_threat_score; }
            if (el('roeNoDecoy')) el('roeNoDecoy').checked = roe.no_engage_decoy;
            if (el('roeKineticTTI')) { el('roeKineticTTI').value = roe.kinetic_tti_threshold; el('roeKineticTTIVal').textContent = roe.kinetic_tti_threshold + 's'; }
            if (el('roeElecRecon')) el('roeElecRecon').checked = roe.electronic_only_recon;
            if (el('roeConserveLast')) el('roeConserveLast').checked = roe.conserve_last_salvo;
            _updateROEChip(roe);
        } catch (e) { console.warn('[AEGIS] ROE load failed:', e); }
    }

    async function saveROE() {
        const roe = {
            min_confidence: parseInt(document.getElementById('roeMinConfidence').value) / 100,
            min_threat_score: parseInt(document.getElementById('roeMinThreat').value),
            no_engage_decoy: document.getElementById('roeNoDecoy').checked,
            kinetic_tti_threshold: parseInt(document.getElementById('roeKineticTTI').value),
            electronic_only_recon: document.getElementById('roeElecRecon').checked,
            conserve_last_salvo: document.getElementById('roeConserveLast').checked,
        };
        try {
            const resp = await fetch('/api/roe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(roe),
            });
            const updated = await resp.json();
            _updateROEChip(updated);
            showNarrationToast('ROE updated — rules now active.');
        } catch (e) { console.error('[AEGIS] ROE save failed:', e); }
    }

    function _updateROEChip(roe) {
        let active = 0;
        if (roe.min_confidence > 0) active++;
        if (roe.min_threat_score > 0) active++;
        if (roe.no_engage_decoy) active++;
        if (roe.kinetic_tti_threshold > 0) active++;
        if (roe.electronic_only_recon) active++;
        if (roe.conserve_last_salvo) active++;
        const chip = document.getElementById('roeActiveCount');
        if (chip) chip.textContent = active;
    }

    // ── Mission Clock ────────────────────────────────────────────

    function updateMissionClock(elapsed) {
        const el = document.getElementById('missionClock');
        if (!el) return;
        if (elapsed <= 0) {
            el.textContent = 'T+00:00';
            el.style.opacity = '0.3';
            return;
        }
        const min = Math.floor(elapsed / 60).toString().padStart(2, '0');
        const sec = Math.floor(elapsed % 60).toString().padStart(2, '0');
        el.textContent = `T+${min}:${sec}`;
        el.style.opacity = '0.8';
    }

    // ── Utilities ────────────────────────────────────────────────

    function getDroneById(id) {
        return currentDrones.find(d => d.id === id) || null;
    }

    function formatType(type) {
        if (!type) return 'UNKNOWN';
        return type.replace(/_/g, ' ').toUpperCase();
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function setText(selector, value) {
        const el = document.querySelector(selector);
        if (el) el.textContent = value;
    }

    // Audio disabled
    function playTone() {}

    // ── Collapsible Panels ────────────────────────────────────────

    function initCollapsiblePanels() {
        document.querySelectorAll('.card > .card-header').forEach(header => {
            // Add collapse toggle chevron
            const toggle = document.createElement('span');
            toggle.className = 'collapse-toggle';
            toggle.innerHTML = '&#9660;';
            header.appendChild(toggle);
            header.style.cursor = 'pointer';

            header.addEventListener('click', (e) => {
                // Don't collapse if clicking a button or interactive element inside header
                if (e.target.closest('button, input, .btn-cyber, .btn-sm')) return;

                const card = header.parentElement;
                card.classList.toggle('collapsed');
            });
        });
    }

    // ── Markdown Rendering Helper ─────────────────────────────────

    function renderMarkdown(text) {
        if (typeof marked !== 'undefined' && marked.parse) {
            return marked.parse(text);
        }
        return escapeHtml(text).replace(/\n/g, '<br>');
    }

    // ── Boot ─────────────────────────────────────────────────────

    document.addEventListener('DOMContentLoaded', init);

    // ── Public API ───────────────────────────────────────────────

    return {
        startScenario,
        resetScenario,
        requestSwarmAnalysis,
        requestAAR,
        openEngageModal,
        closeModal,
        confirmEngage,
        getDroneById,
        quickEngage,
        toggleAutoEngage,
        askAdvisor,
        toggleROE,
        saveROE,
        updateROELabel,
    };
})();
