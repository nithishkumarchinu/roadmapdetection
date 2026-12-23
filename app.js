(() => {
  'use strict';

  /* ========================================================================
   * Constants & Configuration
   * ======================================================================== */
  const STORAGE_HAZARDS_KEY = 'roadguard_hazards_v1';
  const STORAGE_SETTINGS_KEY = 'roadguard_settings_v1';
  const STORAGE_CLOUD_CONFIG_KEY = 'roadguard_cloud_config_v1';
  const STORAGE_SYNC_QUEUE_KEY = 'roadguard_sync_queue_v1';
  const STORAGE_RIDES_KEY = 'roadguard_rides_v1';

  const HUD_WARN_RADIUS_M = 60;          // Crimson Red glow when hazard <= 60 m
  const HUD_LOOKAHEAD_RADIUS_M = 180;    // Show upcoming hazard distance up to 180 m

  const CLOUD_SYNC_INTERVAL_MS = 30000;  // Refresh nearby hazards every 30s during ride
  const CLOUD_FETCH_TIMEOUT_MS = 8000;   // Fail fast offline so UI never hangs
  const CLOUD_NEARBY_DELTA_DEG = 0.05;   // ~5.5 km bounding box around rider

  const CROWD_VERIFY_RADIUS_M = 15;   // Merge duplicate reports within 15 meters
  const VOICE_ALERT_RADIUS_M = 50;    // Speak alert within 50 meters ahead
  const DETECTION_COOLDOWN_MS = 1600; // Prevent double-counting rebound spikes
  const NEW_HAZARD_GRACE_MS = 12000;  // Don't alert rider for a bump they just logged
  const HAZARD_ALERT_COOLDOWN_MS = 45000; // Per-hazard voice alert cooldown

  const WAVEFORM_POINTS = 140;
  const WAVEFORM_MAX_G = 18; // Y-axis scale: -18 to +18 m/s²

  const SENSITIVITY_LEVELS = {
    1: { key: 'low', label: 'Low', threshold: 9.0, med: 11.5, high: 14.5 },
    2: { key: 'medium', label: 'Medium', threshold: 6.5, med: 8.5, high: 11.5 },
    3: { key: 'high', label: 'High', threshold: 4.5, med: 6.5, high: 9.0 }
  };

  // Closed loop around Anna Salai / Teynampet, Chennai (ideal for laptop Demo Mode)
  const DEMO_ROUTE = [
    [13.04750, 80.24980],
    [13.04845, 80.25065],
    [13.04935, 80.25165],
    [13.05020, 80.25285],
    [13.05095, 80.25405],
    [13.05040, 80.25505],
    [13.04935, 80.25490],
    [13.04835, 80.25420],
    [13.04740, 80.25330],
    [13.04680, 80.25210],
    [13.04695, 80.25080]
  ];

  const DEFAULT_CENTER = [13.0488, 80.2525];

  /* ========================================================================
   * Application State
   * ======================================================================== */
  const state = {
    hazards: [],
    settings: {
      sensitivity: 2,
      voiceEnabled: true,
      darkTiles: true
    },
    isRiding: false,
    isSimulating: false,
    rideHazardCount: 0,
    rideSeverityCounts: { high: 0, medium: 0, low: 0 },
    lastComplaintText: '',
    currentPosition: null, // { lat, lng, accuracy, speedKmh, source }
    lastGpsFix: null,      // Used for fallback speed calculation
    lastAccelZ: 0,
    gravityBaseline: null,
    lastDetectionTime: 0,
    hazardAlertTimes: new Map(),
    watchId: null,
    wakeLock: null,
    motionBound: false,
    speechUnlocked: false,
    followRider: true,
    deferredInstallPrompt: null,
    bannerTimer: null,

    // Waveform ring buffer: array of { z: number, marker: null|'pothole'|'breaker'|'debris' }
    waveform: Array.from({ length: WAVEFORM_POINTS }, () => ({ z: 0, marker: null })),
    waveformNeedsDraw: true,

    // Simulation internals
    simTimer: null,
    simTickCount: 0,
    simRouteDist: 0,
    simNextBumpIn: 24,
    simSpikeQueue: [], // queued z values for realistic pulse shapes
    simRouteCumulative: [],
    simRouteTotalMeters: 0,

    // Phase 3: Optional Supabase cloud sync (offline-first)
    cloudConfig: { url: '', anonKey: '' },
    cloudState: 'offline', // 'connected' | 'offline' | 'connecting' | 'error'
    cloudLastSync: null,
    cloudSyncInFlight: false,
    cloudPollTimer: null,
    syncQueue: [],

    // Phase 5: HUD Mode, Heatmap, Ride History & SOS
    hudActive: false,
    heatmapEnabled: false,
    rideStartTime: null,
    rideDistanceMeters: 0,
    lastRideTrackPt: null,
    rideHistory: [],
    sosShareUrl: '',
    sosMessageText: ''
  };

  /* Map references */
  let map = null;
  let riderMarker = null;
  let riderAccuracyCircle = null;
  let demoRouteLine = null;
  let heatmapLayer = null;
  const hazardMarkers = new Map();

  /* ========================================================================
   * DOM Element References
   * ======================================================================== */
  const els = {
    statusBadge: document.getElementById('statusBadge'),
    statusText: document.getElementById('statusText'),
    cloudStatusBtn: document.getElementById('cloudStatusBtn'),
    cloudStatusText: document.getElementById('cloudStatusText'),
    voiceToggleBtn: document.getElementById('voiceToggleBtn'),
    voiceIcon: document.getElementById('voiceIcon'),
    installBtn: document.getElementById('installBtn'),

    alertBanner: document.getElementById('alertBanner'),
    alertBannerIcon: document.getElementById('alertBannerIcon'),
    alertBannerTitle: document.getElementById('alertBannerTitle'),
    alertBannerMeta: document.getElementById('alertBannerMeta'),

    rideToggleBtn: document.getElementById('rideToggleBtn'),
    rideBtnIcon: document.getElementById('rideBtnIcon'),
    rideBtnLabel: document.getElementById('rideBtnLabel'),
    rideBtnSub: document.getElementById('rideBtnSub'),

    gpsStatusPill: document.getElementById('gpsStatusPill'),
    motionStatusPill: document.getElementById('motionStatusPill'),
    voiceStatusPill: document.getElementById('voiceStatusPill'),
    wakeStatusPill: document.getElementById('wakeStatusPill'),

    speedValue: document.getElementById('speedValue'),
    speedSource: document.getElementById('speedSource'),
    accelValue: document.getElementById('accelValue'),
    accelMeterBar: document.getElementById('accelMeterBar'),
    rideHazardsValue: document.getElementById('rideHazardsValue'),
    totalHazardsMeta: document.getElementById('totalHazardsMeta'),
    gpsCoordsValue: document.getElementById('gpsCoordsValue'),
    gpsAccuracyMeta: document.getElementById('gpsAccuracyMeta'),

    // Road Safety Score Widget (Phase 4)
    safetyScoreCard: document.getElementById('safetyScoreCard'),
    safetyScoreValue: document.getElementById('safetyScoreValue'),
    safetyScoreBadge: document.getElementById('safetyScoreBadge'),
    safetyScoreBar: document.getElementById('safetyScoreBar'),
    safetyScoreMeta: document.getElementById('safetyScoreMeta'),

    accelChart: document.getElementById('accelChart'),
    sensitivitySlider: document.getElementById('sensitivitySlider'),
    sensitivityLabel: document.getElementById('sensitivityLabel'),

    logDebrisBtn: document.getElementById('logDebrisBtn'),
    simulateBtn: document.getElementById('simulateBtn'),
    simulateIcon: document.getElementById('simulateIcon'),
    simulateLabel: document.getElementById('simulateLabel'),
    simulateSub: document.getElementById('simulateSub'),
    simControls: document.getElementById('simControls'),
    simPotholeBtn: document.getElementById('simPotholeBtn'),
    simBreakerBtn: document.getElementById('simBreakerBtn'),
    simVoiceBtn: document.getElementById('simVoiceBtn'),

    mapEl: document.getElementById('map'),
    mapOfflineNotice: document.getElementById('mapOfflineNotice'),
    mapFollowBtn: document.getElementById('mapFollowBtn'),
    mapHeatmapBtn: document.getElementById('mapHeatmapBtn'),
    mapFitBtn: document.getElementById('mapFitBtn'),
    mapThemeBtn: document.getElementById('mapThemeBtn'),

    // Phase 5: Quick Controls, HUD, Ride History & SOS
    hudModeBtn: document.getElementById('hudModeBtn'),
    rideHistoryBtn: document.getElementById('rideHistoryBtn'),
    sosBtn: document.getElementById('sosBtn'),

    hudOverlay: document.getElementById('hudOverlay'),
    hudModeLabel: document.getElementById('hudModeLabel'),
    hudHazardCount: document.getElementById('hudHazardCount'),
    hudSpeedValue: document.getElementById('hudSpeedValue'),
    hudAlertCard: document.getElementById('hudAlertCard'),
    hudAlertIcon: document.getElementById('hudAlertIcon'),
    hudAlertText: document.getElementById('hudAlertText'),
    hudAlertSub: document.getElementById('hudAlertSub'),
    hudVoiceBtn: document.getElementById('hudVoiceBtn'),
    hudVoiceIcon: document.getElementById('hudVoiceIcon'),
    hudVoiceText: document.getElementById('hudVoiceText'),
    hudExitBtn: document.getElementById('hudExitBtn'),

    rideHistoryModal: document.getElementById('rideHistoryModal'),
    rideHistoryCloseBtn: document.getElementById('rideHistoryCloseBtn'),
    rideHistoryCount: document.getElementById('rideHistoryCount'),
    clearHistoryBtn: document.getElementById('clearHistoryBtn'),
    rideHistoryList: document.getElementById('rideHistoryList'),

    sosModal: document.getElementById('sosModal'),
    sosModalCloseBtn: document.getElementById('sosModalCloseBtn'),
    sosCoordsText: document.getElementById('sosCoordsText'),
    sosMapsLink: document.getElementById('sosMapsLink'),
    sosMessagePreview: document.getElementById('sosMessagePreview'),
    sosCopyBtn: document.getElementById('sosCopyBtn'),
    sosWhatsAppBtn: document.getElementById('sosWhatsAppBtn'),
    sosSmsBtn: document.getElementById('sosSmsBtn'),

    logCountText: document.getElementById('logCountText'),
    verifyCountText: document.getElementById('verifyCountText'),
    generateReportBtn: document.getElementById('generateReportBtn'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    clearAllBtn: document.getElementById('clearAllBtn'),
    hazardList: document.getElementById('hazardList'),
    toastContainer: document.getElementById('toastContainer'),

    // Authority Report Modal (Phase 4)
    reportModal: document.getElementById('reportModal'),
    reportModalCloseBtn: document.getElementById('reportModalCloseBtn'),
    printReportBtn: document.getElementById('printReportBtn'),
    copyComplaintBtn: document.getElementById('copyComplaintBtn'),
    authorityReportContent: document.getElementById('authorityReportContent'),

    // Cloud Config Modal
    cloudModal: document.getElementById('cloudModal'),
    cloudModalCloseBtn: document.getElementById('cloudModalCloseBtn'),
    cloudConfigForm: document.getElementById('cloudConfigForm'),
    supabaseUrlInput: document.getElementById('supabaseUrlInput'),
    supabaseKeyInput: document.getElementById('supabaseKeyInput'),
    toggleKeyVisibilityBtn: document.getElementById('toggleKeyVisibilityBtn'),
    cloudDetailStatus: document.getElementById('cloudDetailStatus'),
    cloudQueueCount: document.getElementById('cloudQueueCount'),
    cloudLastSync: document.getElementById('cloudLastSync'),
    cloudSaveBtn: document.getElementById('cloudSaveBtn'),
    cloudSyncNowBtn: document.getElementById('cloudSyncNowBtn'),
    cloudClearBtn: document.getElementById('cloudClearBtn')
  };

  /* ========================================================================
   * Utility Helpers
   * ======================================================================== */
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function generateId() {
    return 'hz_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function toRad(deg) {
    return (deg * Math.PI) / 180;
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  function formatTimestamp(isoString) {
    try {
      const d = new Date(isoString);
      return d.toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch {
      return isoString;
    }
  }

  function formatDistance(meters) {
    if (meters == null || !Number.isFinite(meters)) return '';
    if (meters < 1000) return `${Math.round(meters)} m`;
    return `${(meters / 1000).toFixed(2)} km`;
  }

  function severityRank(sev) {
    if (sev === 'High') return 3;
    if (sev === 'Medium') return 2;
    return 1;
  }

  function getActiveSensitivity() {
    return SENSITIVITY_LEVELS[state.settings.sensitivity] || SENSITIVITY_LEVELS[2];
  }

  function getHazardCategory(type) {
    const t = String(type || '').toLowerCase();
    if (t.includes('pothole') || t.includes('pallam')) return 'pothole';
    if (t.includes('breaker') || t.includes('medu')) return 'breaker';
    return 'debris';
  }

  function getHazardColor(hazard) {
    const cat = getHazardCategory(hazard.type);
    if (cat === 'pothole') {
      return hazard.severity === 'High' ? '#ef4444' : '#fb7185';
    }
    if (cat === 'breaker') return '#f97316';
    return '#facc15';
  }

  function getHazardEmoji(type) {
    const cat = getHazardCategory(type);
    if (cat === 'pothole') return '🕳️';
    if (cat === 'breaker') return '〰️';
    return '🪨';
  }

  function dbTypeFromHazard(type) {
    const cat = getHazardCategory(type);
    if (cat === 'pothole') return 'pothole';
    if (cat === 'breaker') return 'medu';
    return 'stone';
  }

  function displayTypeFromDb(dbType) {
    const t = String(dbType || '').toLowerCase();
    if (t === 'pothole') return 'Pothole (Pallam)';
    if (t === 'medu') return 'Speed Breaker (Medu)';
    return 'Stone / Debris';
  }

  function isCloudConfigured() {
    return Boolean(state.cloudConfig.url && state.cloudConfig.anonKey);
  }

  function normalizeSupabaseUrl(raw) {
    return String(raw || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/rest\/v1$/i, '');
  }

  function isSyncableHazard(hazard) {
    return Boolean(hazard && hazard.source !== 'demo');
  }

  /* ========================================================================
   * LocalStorage Persistence
   * ======================================================================== */
  function loadState() {
    try {
      const rawHazards = localStorage.getItem(STORAGE_HAZARDS_KEY);
      if (rawHazards) {
        const parsed = JSON.parse(rawHazards);
        if (Array.isArray(parsed)) {
          state.hazards = parsed.filter(
            (h) => h && Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng))
          );
        }
      }
    } catch (err) {
      console.warn('Could not load hazards from localStorage:', err);
    }

    try {
      const rawSettings = localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (rawSettings) {
        const parsed = JSON.parse(rawSettings);
        if (parsed && typeof parsed === 'object') {
          state.settings = {
            sensitivity: [1, 2, 3].includes(Number(parsed.sensitivity)) ? Number(parsed.sensitivity) : 2,
            voiceEnabled: parsed.voiceEnabled !== false,
            darkTiles: parsed.darkTiles !== false
          };
        }
      }
    } catch (err) {
      console.warn('Could not load settings from localStorage:', err);
    }

    // Load Supabase cloud config (localStorage overrides config.js defaults)
    try {
      const fileCfg = window.ROADGUARD_CLOUD_CONFIG || {};
      let url = normalizeSupabaseUrl(fileCfg.SUPABASE_URL);
      let anonKey = String(fileCfg.SUPABASE_ANON_KEY || '').trim();

      const rawCloud = localStorage.getItem(STORAGE_CLOUD_CONFIG_KEY);
      if (rawCloud) {
        const parsed = JSON.parse(rawCloud);
        if (parsed && typeof parsed === 'object' && parsed.url && parsed.anonKey) {
          url = normalizeSupabaseUrl(parsed.url);
          anonKey = String(parsed.anonKey).trim();
        }
      }
      state.cloudConfig = { url, anonKey };
    } catch (err) {
      console.warn('Could not load cloud config:', err);
    }

    // Load pending offline sync queue
    try {
      const rawQueue = localStorage.getItem(STORAGE_SYNC_QUEUE_KEY);
      if (rawQueue) {
        const parsed = JSON.parse(rawQueue);
        if (Array.isArray(parsed)) {
          state.syncQueue = parsed.filter((item) => item && item.hazardId && item.payload);
        }
      }
    } catch (err) {
      console.warn('Could not load sync queue:', err);
    }

    // Load local ride history (Phase 5)
    try {
      const rawRides = localStorage.getItem(STORAGE_RIDES_KEY);
      if (rawRides) {
        const parsed = JSON.parse(rawRides);
        if (Array.isArray(parsed)) {
          state.rideHistory = parsed.filter((r) => r && r.id && r.startedAt);
        }
      }
    } catch (err) {
      console.warn('Could not load ride history:', err);
    }
  }

  function saveRideHistory() {
    try {
      localStorage.setItem(STORAGE_RIDES_KEY, JSON.stringify(state.rideHistory));
    } catch (err) {
      console.warn('Could not save ride history:', err);
    }
  }

  function saveCloudConfig() {
    try {
      if (isCloudConfigured()) {
        localStorage.setItem(STORAGE_CLOUD_CONFIG_KEY, JSON.stringify(state.cloudConfig));
      } else {
        localStorage.removeItem(STORAGE_CLOUD_CONFIG_KEY);
      }
    } catch (err) {
      console.warn('Could not save cloud config:', err);
    }
  }

  function saveSyncQueue() {
    try {
      localStorage.setItem(STORAGE_SYNC_QUEUE_KEY, JSON.stringify(state.syncQueue));
    } catch (err) {
      console.warn('Could not save sync queue:', err);
    }
  }

  function saveHazards() {
    try {
      localStorage.setItem(STORAGE_HAZARDS_KEY, JSON.stringify(state.hazards));
    } catch (err) {
      console.warn('Could not save hazards:', err);
      showToast('Storage full — export CSV and clear old pins.', 'error');
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(state.settings));
    } catch (err) {
      console.warn('Could not save settings:', err);
    }
  }

  /* ========================================================================
   * UI Notifications (Toast + Top Alert Banner)
   * ======================================================================== */
  function showToast(message, variant = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${variant}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);

    while (els.toastContainer.children.length > 3) {
      els.toastContainer.firstChild.remove();
    }

    setTimeout(() => {
      toast.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(() => toast.remove(), 260);
    }, 3200);
  }

  function showAlertBanner(icon, title, meta, variantClass = '') {
    els.alertBannerIcon.textContent = icon;
    els.alertBannerTitle.textContent = title;
    els.alertBannerMeta.textContent = meta;
    els.alertBanner.className = `alert-banner ${variantClass}`.trim();

    clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(() => {
      els.alertBanner.classList.add('hidden');
    }, 4800);
  }

  function vibratePattern(pattern) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  /* ========================================================================
   * Hands-Free Voice Alerts (Web Speech API)
   * ======================================================================== */
  function unlockSpeech() {
    if (!('speechSynthesis' in window) || state.speechUnlocked) return;
    try {
      const utter = new SpeechSynthesisUtterance('');
      utter.volume = 0;
      window.speechSynthesis.speak(utter);
      window.speechSynthesis.resume();
      state.speechUnlocked = true;
    } catch {
      // Ignore autoplay errors gracefully
    }
  }

  function speakAlert(text, { interrupt = true } = {}) {
    if (!state.settings.voiceEnabled) return;
    if (!('speechSynthesis' in window)) return;
    try {
      if (interrupt) window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'en-IN';
      utter.rate = 1.02;
      utter.pitch = 1.0;
      utter.volume = 1.0;
      window.speechSynthesis.speak(utter);
    } catch (err) {
      console.warn('Speech synthesis failed:', err);
    }
  }

  function checkProximityAlerts(lat, lng) {
    if (!state.isRiding && !state.isSimulating) return;
    const now = Date.now();

    let closest = null;
    let closestDist = Infinity;

    for (const h of state.hazards) {
      // Skip hazards logged seconds ago so you don't get warned about the bump you just hit
      const createdMs = Date.parse(h.timestamp);
      if (Number.isFinite(createdMs) && now - createdMs < NEW_HAZARD_GRACE_MS) continue;

      const lastAlerted = state.hazardAlertTimes.get(h.id) || 0;
      if (now - lastAlerted < HAZARD_ALERT_COOLDOWN_MS) continue;

      const dist = haversineMeters(lat, lng, h.lat, h.lng);
      if (dist <= VOICE_ALERT_RADIUS_M && dist < closestDist) {
        closest = h;
        closestDist = dist;
      }
    }

    if (!closest) return;

    state.hazardAlertTimes.set(closest.id, now);
    const cat = getHazardCategory(closest.type);
    const roundedDist = Math.max(5, Math.round(closestDist));

    let speechMsg = 'Warning, hazard ahead';
    let bannerTitle = 'WARNING: Hazard Ahead';
    let bannerClass = '';

    if (cat === 'pothole') {
      speechMsg = 'Warning, pothole ahead';
      bannerTitle = `WARNING: Pothole (Pallam) Ahead`;
      bannerClass = '';
    } else if (cat === 'breaker') {
      speechMsg = 'Speed breaker ahead';
      bannerTitle = `Speed Breaker (Medu) Ahead`;
      bannerClass = 'banner-medu';
    } else {
      speechMsg = 'Warning, road debris ahead';
      bannerTitle = `Stone / Debris Ahead`;
      bannerClass = 'banner-debris';
    }

    const meta = `${roundedDist} m away · ${closest.severity} severity · ×${closest.confirmations || 1} verified`;
    showAlertBanner(getHazardEmoji(closest.type), bannerTitle, meta, bannerClass);
    speakAlert(speechMsg);
    vibratePattern([180, 90, 180]);
  }

  /* ========================================================================
   * Hazard Logging + Crowd Verify (15m Deduplication)
   * ======================================================================== */
  function logHazard({ type, severity, peakZ = null, source = 'auto', lat, lng }) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      showToast('Waiting for GPS location before pinning hazard.', 'error');
      return null;
    }

    const nowIso = new Date().toISOString();
    const cat = getHazardCategory(type);

    // Crowd Verify: check if any saved hazard lies within 15 meters
    let match = null;
    let matchDist = Infinity;
    for (const h of state.hazards) {
      const d = haversineMeters(lat, lng, h.lat, h.lng);
      if (d <= CROWD_VERIFY_RADIUS_M && d < matchDist) {
        match = h;
        matchDist = d;
      }
    }

    if (match) {
      match.confirmations = (Number(match.confirmations) || 1) + 1;
      match.lastConfirmedAt = nowIso;
      if (severityRank(severity) > severityRank(match.severity)) {
        match.severity = severity;
      }
      if (peakZ !== null && Math.abs(peakZ) > Math.abs(Number(match.peakZ) || 0)) {
        match.peakZ = Number(peakZ.toFixed(2));
      }

      saveHazards();
      state.rideHazardCount += 1;
      recordRideSeverity(severity);
      enqueueHazardSync(match, 'verify');
      updateDashboardReadouts();
      upsertHazardMarker(match);
      renderHazardList();

      showAlertBanner(
        '✓',
        `Crowd Verified: ${match.type}`,
        `Confirmed ×${match.confirmations} (within ${Math.round(matchDist)} m of existing pin)`,
        'banner-verify'
      );
      showToast(`Crowd Verify: ${match.type} confirmed ×${match.confirmations}`, 'success');
      vibratePattern([90]);
      return { hazard: match, verified: true };
    }

    // Create new hazard record
    const hazard = {
      id: generateId(),
      type,
      severity,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      timestamp: nowIso,
      lastConfirmedAt: nowIso,
      confirmations: 1,
      peakZ: peakZ !== null ? Number(peakZ.toFixed(2)) : null,
      source,
      origin: 'local',
      synced: false
    };

    state.hazards.unshift(hazard);
    saveHazards();
    enqueueHazardSync(hazard, 'upsert');

    if (state.isRiding || state.isSimulating || source === 'manual') {
      state.rideHazardCount += 1;
      recordRideSeverity(severity);
    }

    updateDashboardReadouts();
    upsertHazardMarker(hazard);
    renderHazardList();

    const bannerClass = cat === 'breaker' ? 'banner-medu' : cat === 'debris' ? 'banner-debris' : '';
    const peakNote = peakZ !== null ? ` · Z ${peakZ > 0 ? '+' : ''}${peakZ.toFixed(1)} m/s²` : '';
    showAlertBanner(
      getHazardEmoji(type),
      `Logged: ${type} (${severity})`,
      `${hazard.lat.toFixed(5)}, ${hazard.lng.toFixed(5)}${peakNote}`,
      bannerClass
    );
    showToast(`Pinned ${type} (${severity})`, cat);
    vibratePattern(cat === 'pothole' ? [140, 60, 140] : [120]);
    return { hazard, verified: false };
  }

  function deleteHazard(id) {
    const idx = state.hazards.findIndex((h) => h.id === id);
    if (idx === -1) return;
    const removed = state.hazards[idx];
    state.hazards.splice(idx, 1);
    state.hazardAlertTimes.delete(id);
    removeFromSyncQueue(id);
    saveHazards();

    const marker = hazardMarkers.get(id);
    if (marker && map) {
      map.removeLayer(marker);
      hazardMarkers.delete(id);
    }

    updateDashboardReadouts();
    renderHazardList();
    showToast(`Removed ${removed.type} pin`, 'info');
  }

  function locateHazard(id) {
    const h = state.hazards.find((item) => item.id === id);
    if (!h || !map) return;

    setFollowRider(false);
    map.setView([h.lat, h.lng], Math.max(map.getZoom(), 18), { animate: true });
    const marker = hazardMarkers.get(id);
    if (marker) {
      marker.openPopup();
    }
    els.mapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ========================================================================
   * Vertical Acceleration Processing & Auto-Classification
   * ======================================================================== */
  function processAccelSample(linearZ, source = 'auto') {
    const clampedDisplay = Math.max(-25, Math.min(25, linearZ));
    state.lastAccelZ = clampedDisplay;

    let marker = null;

    if (state.isRiding || state.isSimulating) {
      const profile = getActiveSensitivity();
      const absZ = Math.abs(linearZ);
      const now = Date.now();

      if (absZ >= profile.threshold && now - state.lastDetectionTime >= DETECTION_COOLDOWN_MS) {
        state.lastDetectionTime = now;

        // Classify by spike direction: negative drop = Pothole (Pallam), positive surge = Speed Breaker (Medu)
        const isPothole = linearZ < 0;
        const type = isPothole ? 'Pothole (Pallam)' : 'Speed Breaker (Medu)';
        marker = isPothole ? 'pothole' : 'breaker';

        let severity = 'Low';
        if (absZ >= profile.high) severity = 'High';
        else if (absZ >= profile.med) severity = 'Medium';

        if (state.currentPosition) {
          logHazard({
            type,
            severity,
            peakZ: linearZ,
            source,
            lat: state.currentPosition.lat,
            lng: state.currentPosition.lng
          });
        } else {
          showToast(`${type} spike detected (${linearZ.toFixed(1)} m/s²), waiting for GPS…`, marker);
        }
      }
    }

    // Push into ring buffer for real-time Canvas chart
    state.waveform.push({ z: clampedDisplay, marker });
    if (state.waveform.length > WAVEFORM_POINTS) {
      state.waveform.shift();
    }
    state.waveformNeedsDraw = true;

    // Update live numeric readout & bar
    els.accelValue.textContent = (clampedDisplay >= 0 ? '+' : '') + clampedDisplay.toFixed(1);
    const pct = Math.min(50, (Math.abs(clampedDisplay) / WAVEFORM_MAX_G) * 50);
    if (clampedDisplay >= 0) {
      els.accelMeterBar.style.left = '50%';
      els.accelMeterBar.style.width = `${pct}%`;
      els.accelMeterBar.style.backgroundColor = clampedDisplay >= getActiveSensitivity().threshold ? '#f97316' : '#38bdf8';
    } else {
      els.accelMeterBar.style.left = `${50 - pct}%`;
      els.accelMeterBar.style.width = `${pct}%`;
      els.accelMeterBar.style.backgroundColor = Math.abs(clampedDisplay) >= getActiveSensitivity().threshold ? '#ef4444' : '#38bdf8';
    }
  }

  function handleDeviceMotion(event) {
    // Ignore hardware motion noise while running laptop simulation mode
    if (state.isSimulating) return;

    let z = null;
    if (event.acceleration && typeof event.acceleration.z === 'number' && !Number.isNaN(event.acceleration.z)) {
      z = event.acceleration.z;
    } else if (
      event.accelerationIncludingGravity &&
      typeof event.accelerationIncludingGravity.z === 'number' &&
      !Number.isNaN(event.accelerationIncludingGravity.z)
    ) {
      const rawZ = event.accelerationIncludingGravity.z;
      if (state.gravityBaseline === null) {
        state.gravityBaseline = rawZ;
      } else {
        // High-pass filter to isolate dynamic vertical bumps from gravity / mount tilt
        state.gravityBaseline = 0.92 * state.gravityBaseline + 0.08 * rawZ;
      }
      z = rawZ - state.gravityBaseline;
    }

    if (z === null) return;
    processAccelSample(z, 'auto');
  }

  async function requestMotionPermissionIfNeeded() {
    if (!('DeviceMotionEvent' in window)) {
      setPill(els.motionStatusPill, 'Motion: Unavailable', 'warn');
      return false;
    }

    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      try {
        const result = await DeviceMotionEvent.requestPermission();
        if (result !== 'granted') {
          setPill(els.motionStatusPill, 'Motion: Denied', 'err');
          showToast('Motion sensor permission denied. Enable it in Safari Settings.', 'error');
          return false;
        }
      } catch (err) {
        setPill(els.motionStatusPill, 'Motion: Blocked', 'err');
        console.warn('Motion permission error:', err);
        return false;
      }
    }

    if (!state.motionBound) {
      window.addEventListener('devicemotion', handleDeviceMotion, { passive: true });
      state.motionBound = true;
    }
    setPill(els.motionStatusPill, 'Motion: Active', 'ok');
    return true;
  }

  /* ========================================================================
   * GPS Tracking
   * ======================================================================== */
  function updatePosition({ lat, lng, accuracy = null, speedKmh = null, source = 'gps' }) {
    const now = Date.now();
    let computedSpeed = speedKmh;
    let speedLabel = source === 'demo' ? 'Simulated speed' : 'GPS speed';

    if ((computedSpeed === null || !Number.isFinite(computedSpeed)) && state.lastGpsFix && source === 'gps') {
      const dtSec = (now - state.lastGpsFix.time) / 1000;
      if (dtSec >= 0.8 && dtSec <= 20) {
        const dist = haversineMeters(state.lastGpsFix.lat, state.lastGpsFix.lng, lat, lng);
        if (dist > 1.2) {
          computedSpeed = (dist / dtSec) * 3.6;
          speedLabel = 'Calculated';
        } else {
          computedSpeed = 0;
        }
      }
    }

    if (!Number.isFinite(computedSpeed) || computedSpeed < 0.8) {
      computedSpeed = 0;
    }

    state.lastGpsFix = { lat, lng, time: now };
    state.currentPosition = {
      lat,
      lng,
      accuracy,
      speedKmh: computedSpeed,
      source
    };

    els.speedValue.textContent = Math.round(computedSpeed);
    els.speedSource.textContent = speedLabel;
    els.gpsCoordsValue.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    els.gpsAccuracyMeta.textContent =
      source === 'demo'
        ? 'Demo GPS (Anna Salai)'
        : accuracy != null
          ? `Accuracy ±${Math.round(accuracy)} m`
          : 'Live GPS fix';

    if (source === 'demo') {
      setPill(els.gpsStatusPill, 'GPS: Demo Route', 'demo');
    } else {
      setPill(els.gpsStatusPill, `GPS: ±${accuracy != null ? Math.round(accuracy) : '?'}m`, 'ok');
    }

    // Track cumulative ride distance while riding or simulating (Phase 5)
    if (state.isRiding || state.isSimulating) {
      if (state.lastRideTrackPt) {
        const step = haversineMeters(
          state.lastRideTrackPt.lat,
          state.lastRideTrackPt.lng,
          lat,
          lng
        );
        if (step >= 2 && step <= 250) {
          state.rideDistanceMeters += step;
        }
      }
      state.lastRideTrackPt = { lat, lng };
    }

    updateRiderMarker(lat, lng, accuracy);
    checkProximityAlerts(lat, lng);
    if (state.hudActive) updateHudUI();
  }

  function startGpsWatch() {
    if (!('geolocation' in navigator)) {
      setPill(els.gpsStatusPill, 'GPS: Unsupported', 'err');
      showToast('Geolocation not supported on this device.', 'error');
      return;
    }

    if (state.watchId !== null) return;
    setPill(els.gpsStatusPill, 'GPS: Acquiring…', 'warn');

    state.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (state.isSimulating) return;
        const speedMs = pos.coords.speed;
        const speedKmh = typeof speedMs === 'number' && speedMs >= 0 ? speedMs * 3.6 : null;
        updatePosition({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speedKmh,
          source: 'gps'
        });
      },
      (err) => {
        if (state.isSimulating) return;
        let msg = 'GPS unavailable';
        if (err.code === 1) msg = 'GPS Denied';
        else if (err.code === 2) msg = 'GPS Signal Lost';
        else if (err.code === 3) msg = 'GPS Timeout';
        setPill(els.gpsStatusPill, msg, 'err');
        els.gpsAccuracyMeta.textContent = msg;
        if (err.code === 1) {
          showToast('Location permission denied. Use Demo Mode on laptop.', 'error');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 12000
      }
    );
  }

  function stopGpsWatch() {
    if (state.watchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
    if (!state.isSimulating) {
      setPill(els.gpsStatusPill, 'GPS: Waiting', '');
    }
  }

  /* ========================================================================
   * Screen Wake Lock (keeps screen on while riding)
   * ======================================================================== */
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      els.wakeStatusPill.classList.remove('hidden');
      setPill(els.wakeStatusPill, 'Screen Awake', 'ok');
      state.wakeLock.addEventListener('release', () => {
        els.wakeStatusPill.classList.add('hidden');
      });
    } catch {
      // Optional enhancement; ignore quietly
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLock) {
      try {
        await state.wakeLock.release();
      } catch {
        // Ignore
      }
      state.wakeLock = null;
    }
    els.wakeStatusPill.classList.add('hidden');
  }

  /* ========================================================================
   * Start / Stop Live Ride
   * ======================================================================== */
  async function toggleRide() {
    if (state.isRiding) {
      stopRide();
    } else {
      await startRide();
    }
  }

  async function startRide() {
    if (state.isSimulating) {
      stopSimulation();
    }

    unlockSpeech();
    state.isRiding = true;
    state.rideHazardCount = 0;
    state.rideSeverityCounts = { high: 0, medium: 0, low: 0 };
    state.rideStartTime = Date.now();
    state.rideDistanceMeters = 0;
    state.lastRideTrackPt = null;
    state.gravityBaseline = null;
    state.lastDetectionTime = 0;

    updateModeUI();
    updateDashboardReadouts();
    startGpsWatch();
    startCloudPolling();
    await requestMotionPermissionIfNeeded();
    await requestWakeLock();

    showToast('Live ride started. Listening for bumps & alerts.', 'success');
    speakAlert('RoadGuard active. Ride safely.', { interrupt: true });
  }

  function stopRide() {
    const savedRide = recordCompletedRide('live');
    state.isRiding = false;
    stopGpsWatch();
    stopCloudPolling();
    if (state.motionBound) {
      window.removeEventListener('devicemotion', handleDeviceMotion);
      state.motionBound = false;
    }
    setPill(els.motionStatusPill, 'Motion: Ready', '');
    releaseWakeLock();
    exitHudMode();
    updateModeUI();
    showToast(
      savedRide
        ? `Ride saved (${savedRide.distanceKm.toFixed(2)} km · Score ${savedRide.safetyScore}/100).`
        : `Ride stopped. ${state.rideHazardCount} hazard event(s) logged this ride.`,
      'info'
    );
  }

  /* ========================================================================
   * Laptop Demo Mode ("Simulate Ride & Bump")
   * ======================================================================== */
  function initDemoRouteMetrics() {
    state.simRouteCumulative = [0];
    let total = 0;
    for (let i = 0; i < DEMO_ROUTE.length; i++) {
      const a = DEMO_ROUTE[i];
      const b = DEMO_ROUTE[(i + 1) % DEMO_ROUTE.length];
      total += haversineMeters(a[0], a[1], b[0], b[1]);
      state.simRouteCumulative.push(total);
    }
    state.simRouteTotalMeters = total;
  }

  function interpolateDemoRoute(distanceMeters) {
    const d = ((distanceMeters % state.simRouteTotalMeters) + state.simRouteTotalMeters) % state.simRouteTotalMeters;
    for (let i = 0; i < DEMO_ROUTE.length; i++) {
      const startDist = state.simRouteCumulative[i];
      const endDist = state.simRouteCumulative[i + 1];
      if (d >= startDist && d <= endDist) {
        const segLen = Math.max(0.001, endDist - startDist);
        const t = (d - startDist) / segLen;
        const a = DEMO_ROUTE[i];
        const b = DEMO_ROUTE[(i + 1) % DEMO_ROUTE.length];
        return {
          lat: a[0] + (b[0] - a[0]) * t,
          lng: a[1] + (b[1] - a[1]) * t
        };
      }
    }
    return { lat: DEMO_ROUTE[0][0], lng: DEMO_ROUTE[0][1] };
  }

  function queueSimSpike(kind) {
    const profile = getActiveSensitivity();
    if (kind === 'pothole') {
      const peak = -(profile.threshold + 2.2 + Math.random() * 5.2);
      state.simSpikeQueue.push(
        peak * 0.45,
        peak,
        peak * 0.65,
        Math.abs(peak) * 0.4, // rebound upward after dropping into pothole
        -peak * 0.15,
        0.5
      );
    } else {
      const peak = profile.threshold + 2.0 + Math.random() * 4.8;
      state.simSpikeQueue.push(
        peak * 0.48,
        peak,
        peak * 0.72,
        -peak * 0.32, // settling downward off speed breaker
        0.6,
        0
      );
    }
  }

  function seedSampleHazardsIfRouteEmpty() {
    const startPt = DEMO_ROUTE[0];
    const hasNearby = state.hazards.some(
      (h) => haversineMeters(startPt[0], startPt[1], h.lat, h.lng) < 280
    );
    if (hasNearby) return 0;

    const p1 = interpolateDemoRoute(75);
    const p2 = interpolateDemoRoute(170);
    const oldTime = new Date(Date.now() - 3600 * 1000).toISOString();

    const samples = [
      {
        id: generateId(),
        type: 'Pothole (Pallam)',
        severity: 'High',
        lat: Number(p1.lat.toFixed(6)),
        lng: Number(p1.lng.toFixed(6)),
        timestamp: oldTime,
        lastConfirmedAt: oldTime,
        confirmations: 3,
        peakZ: -12.4,
        source: 'demo'
      },
      {
        id: generateId(),
        type: 'Speed Breaker (Medu)',
        severity: 'Medium',
        lat: Number(p2.lat.toFixed(6)),
        lng: Number(p2.lng.toFixed(6)),
        timestamp: oldTime,
        lastConfirmedAt: oldTime,
        confirmations: 2,
        peakZ: 9.8,
        source: 'demo'
      }
    ];

    state.hazards.unshift(...samples);
    saveHazards();
    samples.forEach((h) => upsertHazardMarker(h));
    renderHazardList();
    updateDashboardReadouts();
    return samples.length;
  }

  function toggleSimulation() {
    if (state.isSimulating) {
      stopSimulation();
    } else {
      startSimulation();
    }
  }

  function startSimulation() {
    if (state.isRiding) {
      stopRide();
    }

    unlockSpeech();
    state.isSimulating = true;
    state.rideHazardCount = 0;
    state.rideSeverityCounts = { high: 0, medium: 0, low: 0 };
    state.rideStartTime = Date.now();
    state.rideDistanceMeters = 0;
    state.lastRideTrackPt = null;
    state.simTickCount = 0;
    state.simRouteDist = 0;
    state.simNextBumpIn = 34; // Wait a few seconds so voice alert fires first for sample pothole
    state.simSpikeQueue = [];
    state.lastDetectionTime = 0;

    const seeded = seedSampleHazardsIfRouteEmpty();
    if (map && typeof L !== 'undefined') {
      if (demoRouteLine) map.removeLayer(demoRouteLine);
      demoRouteLine = L.polyline([...DEMO_ROUTE, DEMO_ROUTE[0]], {
        color: '#38bdf8',
        weight: 3,
        opacity: 0.42,
        dashArray: '8 8'
      }).addTo(map);
    }

    setPill(els.motionStatusPill, 'Motion: Simulated', 'demo');
    updateModeUI();
    setFollowRider(true);

    // Move immediately to route start
    const initial = interpolateDemoRoute(0);
    updatePosition({
      lat: initial.lat,
      lng: initial.lng,
      accuracy: 4,
      speedKmh: 36,
      source: 'demo'
    });
    if (map) map.setView([initial.lat, initial.lng], 17, { animate: true });

    const note = seeded
      ? 'Demo started · 2 sample hazards ahead for instant voice alert!'
      : 'Demo started · Simulating ride along Chennai loop.';
    showToast(note, 'success');

    // Run simulation loop every 150ms for silky waveform + movement
    state.simTimer = setInterval(() => {
      state.simTickCount += 1;

      const speedKmh = 35 + Math.sin(state.simTickCount * 0.08) * 6; // 29–41 km/h realistic city ride
      const stepMeters = (speedKmh / 3.6) * 0.15;
      state.simRouteDist = (state.simRouteDist + stepMeters) % state.simRouteTotalMeters;

      const pt = interpolateDemoRoute(state.simRouteDist);
      updatePosition({
        lat: pt.lat,
        lng: pt.lng,
        accuracy: 4,
        speedKmh,
        source: 'demo'
      });

      // Realistic road vibration baseline + queued bump pulses
      let z =
        Math.sin(state.simTickCount * 0.65) * 0.75 +
        Math.cos(state.simTickCount * 1.9) * 0.45 +
        (Math.random() - 0.5) * 0.9;

      if (state.simSpikeQueue.length > 0) {
        z += state.simSpikeQueue.shift();
      } else {
        state.simNextBumpIn -= 1;
        if (state.simNextBumpIn <= 0) {
          queueSimSpike(Math.random() < 0.55 ? 'pothole' : 'breaker');
          state.simNextBumpIn = 32 + Math.floor(Math.random() * 18); // every ~5–7.5s
        }
      }

      processAccelSample(z, 'demo');
    }, 150);
  }

  function stopSimulation() {
    const savedRide = recordCompletedRide('demo');
    state.isSimulating = false;
    if (state.simTimer) {
      clearInterval(state.simTimer);
      state.simTimer = null;
    }
    state.simSpikeQueue = [];

    if (demoRouteLine && map) {
      map.removeLayer(demoRouteLine);
      demoRouteLine = null;
    }

    setPill(els.motionStatusPill, 'Motion: Ready', '');
    setPill(els.gpsStatusPill, 'GPS: Waiting', '');
    exitHudMode();
    updateModeUI();
    showToast(
      savedRide
        ? `Demo ride saved (${savedRide.distanceKm.toFixed(2)} km · Score ${savedRide.safetyScore}/100).`
        : 'Demo simulation stopped.',
      'info'
    );
  }

  /* ========================================================================
   * Quick Manual Log ("Log Stone / Debris")
   * ======================================================================== */
  function handleManualDebrisLog() {
    if (state.currentPosition) {
      logHazard({
        type: 'Stone / Debris',
        severity: 'Medium',
        peakZ: null,
        source: state.isSimulating ? 'demo' : 'manual',
        lat: state.currentPosition.lat,
        lng: state.currentPosition.lng
      });
      return;
    }

    if (!('geolocation' in navigator)) {
      showToast('GPS unavailable. Start Demo Mode to test logging.', 'error');
      return;
    }

    showToast('Getting GPS fix to pin debris…', 'info');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        updatePosition({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speedKmh: typeof pos.coords.speed === 'number' && pos.coords.speed >= 0 ? pos.coords.speed * 3.6 : 0,
          source: 'gps'
        });
        logHazard({
          type: 'Stone / Debris',
          severity: 'Medium',
          peakZ: null,
          source: 'manual',
          lat: pos.coords.latitude,
          lng: pos.coords.longitude
        });
      },
      () => {
        showToast('Could not get GPS fix. Allow location or try Demo Mode.', 'error');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  /* ========================================================================
   * Real-Time Waveform Canvas Chart
   * ======================================================================== */
  function resizeWaveformCanvas() {
    const canvas = els.accelChart;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    state.waveformNeedsDraw = true;
  }

  function drawWaveform() {
    if (!state.waveformNeedsDraw) return;
    state.waveformNeedsDraw = false;

    const canvas = els.accelChart;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const midY = h / 2;
    const padY = h * 0.08;
    const usableHalf = midY - padY;

    const yForZ = (z) => {
      const clamped = Math.max(-WAVEFORM_MAX_G, Math.min(WAVEFORM_MAX_G, z));
      return midY - (clamped / WAVEFORM_MAX_G) * usableHalf;
    };

    // Background
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (const g of [-12, -6, 6, 12]) {
      const y = yForZ(g);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Center zero line
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    // Dynamic sensitivity threshold lines
    const thresh = getActiveSensitivity().threshold;
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1.5;

    ctx.strokeStyle = 'rgba(249, 115, 22, 0.72)';
    const yPos = yForZ(thresh);
    ctx.beginPath();
    ctx.moveTo(0, yPos);
    ctx.lineTo(w, yPos);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
    const yNeg = yForZ(-thresh);
    ctx.beginPath();
    ctx.moveTo(0, yNeg);
    ctx.lineTo(w, yNeg);
    ctx.stroke();
    ctx.restore();

    // Axis threshold labels
    const fontSize = Math.max(10, Math.round(h * 0.075));
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillStyle = 'rgba(253, 186, 116, 0.9)';
    ctx.fillText(`+${thresh.toFixed(1)} Medu`, 8, Math.max(fontSize + 2, yPos - 5));
    ctx.fillStyle = 'rgba(252, 165, 165, 0.9)';
    ctx.fillText(`-${thresh.toFixed(1)} Pallam`, 8, Math.min(h - 6, yNeg + fontSize + 3));

    // Waveform line
    const pts = state.waveform;
    const stepX = w / (WAVEFORM_POINTS - 1);

    ctx.lineWidth = Math.max(2, w / 260);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#f97316');
    grad.addColorStop(0.32, '#38bdf8');
    grad.addColorStop(0.68, '#38bdf8');
    grad.addColorStop(1, '#ef4444');
    ctx.strokeStyle = grad;

    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = i * stepX;
      const y = yForZ(pts[i].z);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Highlight detected bump dots directly on the waveform
    for (let i = 0; i < pts.length; i++) {
      if (!pts[i].marker) continue;
      const x = i * stepX;
      const y = yForZ(pts[i].z);
      ctx.fillStyle = pts[i].marker === 'pothole' ? '#ef4444' : '#f97316';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(4, h * 0.036), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function startAnimationLoop() {
    function loop() {
      drawWaveform();
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }

  /* ========================================================================
   * Interactive Hazard Map (Leaflet.js + OpenStreetMap)
   * ======================================================================== */
  function initMap() {
    if (typeof L === 'undefined') {
      els.mapOfflineNotice.classList.remove('hidden');
      els.mapOfflineNotice.textContent = 'Leaflet map could not load (offline?). Hazard logging and CSV export still work normally.';
      return;
    }

    const startCenter = state.hazards.length
      ? [state.hazards[0].lat, state.hazards[0].lng]
      : DEFAULT_CENTER;

    map = L.map(els.mapEl, {
      zoomControl: true,
      attributionControl: true
    }).setView(startCenter, 15);

    applyMapTheme();

    const tileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    });

    tileLayer.on('tileerror', () => {
      if (!navigator.onLine) {
        els.mapOfflineNotice.classList.remove('hidden');
      }
    });
    tileLayer.on('load', () => {
      els.mapOfflineNotice.classList.add('hidden');
    });
    tileLayer.addTo(map);

    // Pause auto-follow if the rider manually drags the map
    map.on('dragstart', () => {
      setFollowRider(false);
    });

    // Plot all saved hazards from localStorage
    state.hazards.forEach((h) => upsertHazardMarker(h));
  }

  function applyMapTheme() {
    if (state.settings.darkTiles) {
      els.mapEl.classList.add('dark-tiles');
      els.mapThemeBtn.textContent = 'Day Map';
    } else {
      els.mapEl.classList.remove('dark-tiles');
      els.mapThemeBtn.textContent = 'Dark Map';
    }
  }

  function setFollowRider(enabled) {
    state.followRider = enabled;
    els.mapFollowBtn.classList.toggle('active', enabled);
  }

  function updateRiderMarker(lat, lng, accuracy) {
    if (!map || typeof L === 'undefined') return;

    if (!riderMarker) {
      const riderIcon = L.divIcon({
        className: '',
        html: '<div class="rider-marker-wrap"><div class="rider-pulse"></div><div class="rider-core"></div></div>',
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      });
      riderMarker = L.marker([lat, lng], { icon: riderIcon, zIndexOffset: 1000 })
        .addTo(map)
        .bindPopup('<div class="popup-title">🏍️ You (Live Location)</div>');
    } else {
      riderMarker.setLatLng([lat, lng]);
    }

    if (accuracy && Number.isFinite(accuracy)) {
      const radius = Math.min(accuracy, 150);
      if (!riderAccuracyCircle) {
        riderAccuracyCircle = L.circle([lat, lng], {
          radius,
          color: '#38bdf8',
          weight: 1,
          fillColor: '#38bdf8',
          fillOpacity: 0.12
        }).addTo(map);
      } else {
        riderAccuracyCircle.setLatLng([lat, lng]);
        riderAccuracyCircle.setRadius(radius);
      }
    }

    if (state.followRider) {
      map.panTo([lat, lng], { animate: true, duration: 0.35 });
    }
  }

  function buildPopupHtml(h) {
    const peakRow =
      h.peakZ !== null && h.peakZ !== undefined
        ? `<div class="popup-row"><span>Peak Z-Accel</span><strong>${Number(h.peakZ) > 0 ? '+' : ''}${Number(h.peakZ).toFixed(1)} m/s²</strong></div>`
        : '';
    const originText =
      h.origin === 'cloud'
        ? '☁ Shared Cloud Pin'
        : h.source === 'demo'
          ? '🧪 Demo (Local)'
          : h.synced
            ? '✓ Synced to Cloud'
            : isCloudConfigured()
              ? '⏳ Pending Sync'
              : 'Local Only';
    return `
      <div class="popup-title">${getHazardEmoji(h.type)} ${escapeHtml(h.type)}</div>
      <div class="popup-row"><span>Severity</span><strong>${escapeHtml(h.severity)}</strong></div>
      <div class="popup-row"><span>Confirmed</span><strong>×${Number(h.confirmations) || 1} rider(s)</strong></div>
      <div class="popup-row"><span>Status</span><strong>${escapeHtml(originText)}</strong></div>
      <div class="popup-row"><span>Logged</span><strong>${escapeHtml(formatTimestamp(h.timestamp))}</strong></div>
      <div class="popup-row"><span>GPS</span><strong>${h.lat.toFixed(5)}, ${h.lng.toFixed(5)}</strong></div>
      ${peakRow}
      <button type="button" class="popup-delete-btn" data-delete-id="${escapeHtml(h.id)}">🗑 Delete Hazard Pin</button>
    `;
  }

  function upsertHazardMarker(h) {
    if (!map || typeof L === 'undefined') return;
    const color = getHazardColor(h);
    const radius = h.severity === 'High' ? 11 : h.severity === 'Medium' ? 9 : 8;
    const weight = Math.min(5, 2 + Math.floor(((Number(h.confirmations) || 1) - 1) / 2));

    let marker = hazardMarkers.get(h.id);
    if (marker) {
      marker.setLatLng([h.lat, h.lng]);
      marker.setStyle({
        color: '#ffffff',
        weight,
        fillColor: color,
        fillOpacity: 0.92
      });
      marker.setRadius(radius);
      marker.setPopupContent(buildPopupHtml(h));
      return;
    }

    marker = L.circleMarker([h.lat, h.lng], {
      radius,
      color: '#ffffff',
      weight,
      fillColor: color,
      fillOpacity: 0.92
    })
      .addTo(map)
      .bindPopup(buildPopupHtml(h));

    hazardMarkers.set(h.id, marker);
  }

  function fitAllHazards() {
    if (!map || typeof L === 'undefined') return;
    const pts = state.hazards.map((h) => [h.lat, h.lng]);
    if (state.currentPosition) {
      pts.push([state.currentPosition.lat, state.currentPosition.lng]);
    }
    if (!pts.length) {
      showToast('No hazards pinned yet to fit on map.', 'info');
      return;
    }
    setFollowRider(false);
    map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 17 });
  }

  /* ========================================================================
   * Phase 3: Optional Supabase Cloud Sync (Offline-First + Sync Queue)
   * ======================================================================== */
  function toCloudRow(hazard) {
    return {
      id: String(hazard.id),
      type: dbTypeFromHazard(hazard.type),
      severity: ['Low', 'Medium', 'High'].includes(hazard.severity) ? hazard.severity : 'Medium',
      lat: Number(hazard.lat),
      lng: Number(hazard.lng),
      peak_z: hazard.peakZ !== null && hazard.peakZ !== undefined ? Number(hazard.peakZ) : null,
      confirmations: Math.max(1, Number(hazard.confirmations) || 1),
      source: hazard.source === 'manual' ? 'manual' : 'auto',
      created_at: hazard.timestamp || new Date().toISOString(),
      last_confirmed_at: hazard.lastConfirmedAt || hazard.timestamp || new Date().toISOString()
    };
  }

  function fromCloudRow(row) {
    return {
      id: String(row.id),
      type: displayTypeFromDb(row.type),
      severity: ['Low', 'Medium', 'High'].includes(row.severity) ? row.severity : 'Medium',
      lat: Number(row.lat),
      lng: Number(row.lng),
      peakZ: row.peak_z !== null && row.peak_z !== undefined ? Number(row.peak_z) : null,
      confirmations: Math.max(1, Number(row.confirmations) || 1),
      source: row.source === 'manual' ? 'manual' : 'auto',
      timestamp: row.created_at || new Date().toISOString(),
      lastConfirmedAt: row.last_confirmed_at || row.created_at || new Date().toISOString(),
      origin: 'cloud',
      synced: true
    };
  }

  function getQueuedIds() {
    return new Set(state.syncQueue.map((item) => item.hazardId));
  }

  function removeFromSyncQueue(hazardId) {
    const before = state.syncQueue.length;
    state.syncQueue = state.syncQueue.filter((item) => item.hazardId !== hazardId);
    if (state.syncQueue.length !== before) {
      saveSyncQueue();
      updateCloudStatusUI();
    }
  }

  function enqueueHazardSync(hazard, op = 'upsert') {
    if (!isSyncableHazard(hazard)) return;

    const payload = toCloudRow(hazard);
    const existingIdx = state.syncQueue.findIndex((item) => item.hazardId === hazard.id);

    if (existingIdx !== -1) {
      // Coalesce repeated offline updates; preserve 'upsert' if the row was never inserted
      const mergedOp = state.syncQueue[existingIdx].op === 'upsert' ? 'upsert' : op;
      state.syncQueue[existingIdx] = {
        op: mergedOp,
        hazardId: hazard.id,
        payload,
        queuedAt: new Date().toISOString()
      };
    } else {
      state.syncQueue.push({
        op,
        hazardId: hazard.id,
        payload,
        queuedAt: new Date().toISOString()
      });
    }

    hazard.synced = false;
    saveSyncQueue();
    updateCloudStatusUI();

    if (isCloudConfigured() && navigator.onLine) {
      flushSyncQueue({ quiet: true });
    }
  }

  async function supabaseFetch(path, options = {}, overrideConfig = null) {
    const cfg = overrideConfig || state.cloudConfig;
    const baseUrl = normalizeSupabaseUrl(cfg.url);
    const key = String(cfg.anonKey || '').trim();
    if (!baseUrl || !key) {
      throw new Error('Supabase not configured');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CLOUD_FETCH_TIMEOUT_MS);

    try {
      const headers = {
        apikey: key,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      };
      // Legacy anon keys are JWTs (eyJ...) and use Authorization: Bearer;
      // new Supabase Publishable keys (sb_publishable_...) authenticate via apikey alone.
      if (key.startsWith('eyJ')) {
        headers.Authorization = `Bearer ${key}`;
      }

      const res = await fetch(`${baseUrl}/rest/v1/${path}`, {
        ...options,
        headers,
        signal: controller.signal
      });
      return res;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function pushQueueItem(item) {
    if (item.op === 'verify') {
      const patchBody = {
        confirmations: item.payload.confirmations,
        severity: item.payload.severity,
        peak_z: item.payload.peak_z,
        last_confirmed_at: item.payload.last_confirmed_at
      };
      const patchRes = await supabaseFetch(
        `hazards?id=eq.${encodeURIComponent(item.hazardId)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(patchBody)
        }
      );

      if (patchRes.ok) {
        const updatedRows = await patchRes.json().catch(() => []);
        if (Array.isArray(updatedRows) && updatedRows.length > 0) {
          return true;
        }
        // Row didn't exist on server yet — fall back to full upsert
      } else {
        throw new Error(`HTTP ${patchRes.status}`);
      }
    }

    const upsertRes = await supabaseFetch('hazards', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(item.payload)
    });

    if (!upsertRes.ok) {
      throw new Error(`HTTP ${upsertRes.status}`);
    }
    return true;
  }

  async function flushSyncQueue({ quiet = true } = {}) {
    if (!isCloudConfigured() || !navigator.onLine) {
      state.cloudState = 'offline';
      updateCloudStatusUI();
      return { pushed: 0, ok: false };
    }
    if (!state.syncQueue.length) {
      return { pushed: 0, ok: true };
    }

    let pushed = 0;
    const remaining = [];

    for (const item of state.syncQueue) {
      try {
        await pushQueueItem(item);
        pushed += 1;
        const localMatch = state.hazards.find((h) => h.id === item.hazardId);
        if (localMatch) localMatch.synced = true;
      } catch {
        remaining.push(item);
      }
    }

    state.syncQueue = remaining;
    saveSyncQueue();
    if (pushed > 0) {
      saveHazards();
      renderHazardList();
    }

    if (remaining.length === 0) {
      state.cloudState = 'connected';
      state.cloudLastSync = new Date().toISOString();
      if (!quiet && pushed > 0) {
        showToast(`Synced ${pushed} offline hazard(s) to cloud.`, 'success');
      }
    } else {
      state.cloudState = 'offline';
    }

    updateCloudStatusUI();
    return { pushed, ok: remaining.length === 0 };
  }

  async function fetchNearbyCloudHazards({ quiet = true } = {}) {
    if (!isCloudConfigured() || !navigator.onLine) {
      state.cloudState = 'offline';
      updateCloudStatusUI();
      return { added: 0, updated: 0, ok: false };
    }

    let query = 'hazards?select=*&order=created_at.desc&limit=200';
    if (state.currentPosition && state.currentPosition.source !== 'demo') {
      const { lat, lng } = state.currentPosition;
      const minLat = (lat - CLOUD_NEARBY_DELTA_DEG).toFixed(5);
      const maxLat = (lat + CLOUD_NEARBY_DELTA_DEG).toFixed(5);
      const minLng = (lng - CLOUD_NEARBY_DELTA_DEG).toFixed(5);
      const maxLng = (lng + CLOUD_NEARBY_DELTA_DEG).toFixed(5);
      query = `hazards?select=*&lat=gte.${minLat}&lat=lte.${maxLat}&lng=gte.${minLng}&lng=lte.${maxLng}&order=created_at.desc&limit=300`;
    }

    try {
      const res = await supabaseFetch(query, { method: 'GET' });
      if (!res.ok) {
        state.cloudState = 'error';
        updateCloudStatusUI();
        if (!quiet) showToast(`Cloud fetch failed (HTTP ${res.status}). Staying in Local Mode.`, 'error');
        return { added: 0, updated: 0, ok: false };
      }

      const rows = await res.json();
      if (!Array.isArray(rows)) {
        return { added: 0, updated: 0, ok: false };
      }

      const pendingIds = getQueuedIds();
      let added = 0;
      let updated = 0;

      for (const row of rows) {
        if (!row || !Number.isFinite(Number(row.lat)) || !Number.isFinite(Number(row.lng))) continue;
        const remote = fromCloudRow(row);

        // 1. Exact ID match
        const byId = state.hazards.find((h) => h.id === remote.id);
        if (byId) {
          if (pendingIds.has(byId.id)) continue; // Keep unsynced local update until flushed
          let changed = false;
          if (remote.confirmations > (Number(byId.confirmations) || 1)) {
            byId.confirmations = remote.confirmations;
            changed = true;
          }
          if (severityRank(remote.severity) > severityRank(byId.severity)) {
            byId.severity = remote.severity;
            changed = true;
          }
          if (
            remote.peakZ !== null &&
            Math.abs(remote.peakZ) > Math.abs(Number(byId.peakZ) || 0)
          ) {
            byId.peakZ = remote.peakZ;
            changed = true;
          }
          if (
            remote.lastConfirmedAt &&
            Date.parse(remote.lastConfirmedAt) > Date.parse(byId.lastConfirmedAt || byId.timestamp || 0)
          ) {
            byId.lastConfirmedAt = remote.lastConfirmedAt;
            changed = true;
          }
          if (!byId.synced) {
            byId.synced = true;
            changed = true;
          }
          if (changed) {
            upsertHazardMarker(byId);
            updated += 1;
          }
          continue;
        }

        // 2. Spatial deduplication (within 15 m of an existing non-demo local pin)
        const nearby = state.hazards.find(
          (h) => h.source !== 'demo' && haversineMeters(h.lat, h.lng, remote.lat, remote.lng) <= CROWD_VERIFY_RADIUS_M
        );
        if (nearby) {
          let changed = false;
          if (remote.confirmations > (Number(nearby.confirmations) || 1)) {
            nearby.confirmations = remote.confirmations;
            changed = true;
          }
          if (severityRank(remote.severity) > severityRank(nearby.severity)) {
            nearby.severity = remote.severity;
            changed = true;
          }
          if (changed) {
            upsertHazardMarker(nearby);
            updated += 1;
          }
          continue;
        }

        // 3. New shared hazard from another rider
        state.hazards.push(remote);
        upsertHazardMarker(remote);
        added += 1;
      }

      if (added > 0 || updated > 0) {
        state.hazards.sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0));
        saveHazards();
        renderHazardList();
      }

      state.cloudState = 'connected';
      state.cloudLastSync = new Date().toISOString();
      updateCloudStatusUI();

      if (!quiet) {
        showToast(
          added > 0 || updated > 0
            ? `Cloud synced: ${added} new pin(s), ${updated} updated.`
            : 'Cloud connected — map is up to date.',
          'success'
        );
      }
      return { added, updated, ok: true };
    } catch {
      state.cloudState = 'offline';
      updateCloudStatusUI();
      if (!quiet) showToast('Could not reach Supabase. Continuing in Local Mode.', 'info');
      return { added: 0, updated: 0, ok: false };
    }
  }

  async function syncWithCloud({ quiet = true } = {}) {
    if (!isCloudConfigured()) {
      state.cloudState = 'offline';
      updateCloudStatusUI();
      return;
    }
    if (!navigator.onLine) {
      state.cloudState = 'offline';
      updateCloudStatusUI();
      if (!quiet) showToast('No internet connection — changes queued locally.', 'info');
      return;
    }
    if (state.cloudSyncInFlight) return;

    state.cloudSyncInFlight = true;
    try {
      await flushSyncQueue({ quiet });
      await fetchNearbyCloudHazards({ quiet });
    } finally {
      state.cloudSyncInFlight = false;
    }
  }

  function startCloudPolling() {
    stopCloudPolling();
    if (!isCloudConfigured()) return;
    state.cloudPollTimer = setInterval(() => {
      syncWithCloud({ quiet: true });
    }, CLOUD_SYNC_INTERVAL_MS);
  }

  function stopCloudPolling() {
    if (state.cloudPollTimer) {
      clearInterval(state.cloudPollTimer);
      state.cloudPollTimer = null;
    }
  }

  function updateCloudStatusUI() {
    const queued = state.syncQueue.length;
    const configured = isCloudConfigured();

    let badgeLabel = 'Offline (Local Mode)';
    let badgeClass = 'cloud-status-btn cloud-offline';
    let detailLabel = 'Offline (Local Mode)';

    if (!configured) {
      detailLabel = 'Not Configured';
    } else if (!navigator.onLine) {
      badgeLabel = queued > 0 ? `Offline (Local Mode) · ${queued}` : 'Offline (Local Mode)';
      badgeClass = queued > 0 ? 'cloud-status-btn cloud-pending' : 'cloud-status-btn cloud-offline';
      detailLabel = 'No Internet (Queued)';
    } else if (state.cloudState === 'connected') {
      badgeLabel = queued > 0 ? `Cloud: Connected (${queued} queued)` : 'Cloud: Connected';
      badgeClass = 'cloud-status-btn cloud-connected';
      detailLabel = 'Cloud: Connected';
    } else if (state.cloudState === 'connecting') {
      badgeLabel = 'Connecting…';
      badgeClass = 'cloud-status-btn cloud-pending';
      detailLabel = 'Connecting…';
    } else if (state.cloudState === 'error') {
      badgeLabel = 'Offline (Local Mode)';
      badgeClass = 'cloud-status-btn cloud-pending';
      detailLabel = 'Check URL / Key';
    } else if (queued > 0) {
      badgeLabel = `Offline (Local Mode) · ${queued}`;
      badgeClass = 'cloud-status-btn cloud-pending';
      detailLabel = 'Queued (Offline)';
    }

    els.cloudStatusBtn.className = badgeClass;
    els.cloudStatusText.textContent = badgeLabel;
    els.cloudDetailStatus.textContent = detailLabel;
    els.cloudQueueCount.textContent = String(queued);
    els.cloudLastSync.textContent = state.cloudLastSync
      ? new Date(state.cloudLastSync).toLocaleTimeString('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        })
      : 'Never';
  }

  function openCloudModal() {
    els.supabaseUrlInput.value = state.cloudConfig.url || '';
    els.supabaseKeyInput.value = state.cloudConfig.anonKey || '';
    els.supabaseKeyInput.type = 'password';
    els.toggleKeyVisibilityBtn.textContent = 'Show';
    updateCloudStatusUI();
    els.cloudModal.classList.remove('hidden');
  }

  function closeCloudModal() {
    els.cloudModal.classList.add('hidden');
  }

  async function handleSaveCloudConfig(e) {
    e.preventDefault();
    const url = normalizeSupabaseUrl(els.supabaseUrlInput.value);
    const anonKey = String(els.supabaseKeyInput.value || '').trim();

    if (!url || !anonKey) {
      showToast('Enter both SUPABASE_URL and SUPABASE_ANON_KEY (or tap Clear).', 'error');
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      showToast('SUPABASE_URL must start with https://', 'error');
      return;
    }
    if (anonKey.startsWith('sb_secret_')) {
      showToast('That is a SECRET key! Copy the Publishable key (sb_publishable_...) instead.', 'error');
      return;
    }

    state.cloudConfig = { url, anonKey };
    saveCloudConfig();
    state.cloudState = 'connecting';
    updateCloudStatusUI();

    try {
      const res = await supabaseFetch('hazards?select=id&limit=1', { method: 'GET' });
      if (!res.ok) {
        let detail = '';
        try {
          const errJson = await res.json();
          detail = errJson.message || errJson.error || errJson.hint || '';
        } catch {
          // Ignore non-JSON body
        }
        state.cloudState = 'error';
        updateCloudStatusUI();
        showToast(
          `Supabase HTTP ${res.status}${detail ? ': ' + detail : '. Verify URL, key & SQL schema.'}`,
          'error'
        );
        return;
      }

      state.cloudState = 'connected';
      updateCloudStatusUI();
      showToast('Connected to Supabase!', 'success');
      await syncWithCloud({ quiet: false });
      if (state.isRiding) startCloudPolling();
    } catch {
      state.cloudState = 'offline';
      updateCloudStatusUI();
      showToast('Keys saved! Offline right now — sync will resume automatically.', 'info');
    }
  }

  function handleClearCloudConfig() {
    state.cloudConfig = { url: '', anonKey: '' };
    state.cloudState = 'offline';
    state.cloudLastSync = null;
    saveCloudConfig();
    stopCloudPolling();
    els.supabaseUrlInput.value = '';
    els.supabaseKeyInput.value = '';
    updateCloudStatusUI();
    showToast('Cloud sync disconnected. Running in Local Mode.', 'info');
  }

  /* ========================================================================
   * Export CSV for Highway Reporting (e.g., NHAI)
   * ======================================================================== */
  function csvCell(val) {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportHazardsCsv() {
    if (!state.hazards.length) {
      showToast('No hazards to export yet.', 'info');
      return;
    }

    const headers = [
      'ID',
      'Type',
      'Severity',
      'Latitude',
      'Longitude',
      'Timestamp_ISO',
      'Local_Time',
      'Confirmations',
      'Peak_Z_ms2',
      'Source',
      'Google_Maps_Link'
    ];

    const rows = state.hazards.map((h) => {
      const mapsLink = `https://www.google.com/maps?q=${h.lat},${h.lng}`;
      return [
        h.id,
        h.type,
        h.severity,
        h.lat,
        h.lng,
        h.timestamp,
        formatTimestamp(h.timestamp),
        h.confirmations || 1,
        h.peakZ !== null && h.peakZ !== undefined ? h.peakZ : '',
        h.source || 'auto',
        mapsLink
      ]
        .map(csvCell)
        .join(',');
    });

    // UTF-8 BOM ensures Excel opens Unicode cleanly
    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `RoadGuard_India_Hazards_${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    showToast(`Exported ${state.hazards.length} hazard(s) to CSV.`, 'success');
  }

  /* ========================================================================
   * UI Rendering & Sync
   * ======================================================================== */
  function setPill(el, text, modeClass) {
    el.textContent = text;
    el.className = 'mini-pill' + (modeClass ? ` ${modeClass}` : '');
  }

  function updateVoiceUI() {
    const on = state.settings.voiceEnabled;
    els.voiceToggleBtn.setAttribute('aria-pressed', String(on));
    els.voiceIcon.textContent = on ? '🔊' : '🔇';
    setPill(els.voiceStatusPill, on ? 'Voice: ON' : 'Voice: MUTED', on ? 'ok' : 'warn');
    if (els.hudVoiceBtn) {
      els.hudVoiceBtn.setAttribute('aria-pressed', String(on));
      els.hudVoiceBtn.classList.toggle('muted', !on);
      els.hudVoiceIcon.textContent = on ? '🔊' : '🔇';
      els.hudVoiceText.textContent = on ? 'Voice Mute' : 'Voice Unmute';
    }
  }

  function updateSensitivityUI() {
    const p = getActiveSensitivity();
    els.sensitivitySlider.value = String(state.settings.sensitivity);
    els.sensitivityLabel.textContent = `${p.label} (${p.threshold.toFixed(1)} m/s²)`;
    state.waveformNeedsDraw = true;
  }

  function updateModeUI() {
    // Ride button
    els.rideToggleBtn.classList.toggle('active', state.isRiding);
    els.rideToggleBtn.setAttribute('aria-pressed', String(state.isRiding));
    els.rideBtnIcon.textContent = state.isRiding ? '■' : '▶';
    els.rideBtnLabel.textContent = state.isRiding ? 'STOP RIDE' : 'START RIDE';
    els.rideBtnSub.textContent = state.isRiding
      ? 'Monitoring road bumps & voice alerts active'
      : 'Enable GPS, Motion Sensor & Voice Alerts';

    // Simulation button
    els.simulateBtn.classList.toggle('active', state.isSimulating);
    els.simulateBtn.setAttribute('aria-pressed', String(state.isSimulating));
    els.simulateIcon.textContent = state.isSimulating ? '⏹' : '🧪';
    els.simulateLabel.textContent = state.isSimulating ? 'Stop Simulation' : 'Simulate Ride & Bump';
    els.simulateSub.textContent = state.isSimulating
      ? 'Running demo GPS loop & auto spikes'
      : 'Test GPS, chart, map & voice on laptop';
    els.simControls.classList.toggle('hidden', !state.isSimulating);

    // Header badge & Phase 5 HUD button visibility
    els.hudModeBtn.classList.toggle('hidden', !state.isRiding && !state.isSimulating);
    if (state.isRiding) {
      els.statusBadge.className = 'status-badge status-live';
      els.statusText.textContent = 'LIVE RIDE';
    } else if (state.isSimulating) {
      els.statusBadge.className = 'status-badge status-demo';
      els.statusText.textContent = 'DEMO MODE';
    } else {
      els.statusBadge.className = 'status-badge status-idle';
      els.statusText.textContent = 'IDLE';
    }
  }

  /* ========================================================================
   * Phase 5: Minimal Riding HUD, Heatmap, Ride History & SOS Share
   * ======================================================================== */
  function enterHudMode() {
    if (!state.isRiding && !state.isSimulating) {
      showToast('Start a ride or Demo Mode to open HUD Mode.', 'info');
      return;
    }
    state.hudActive = true;
    els.hudOverlay.classList.remove('hidden');
    updateVoiceUI();
    updateHudUI();
  }

  function exitHudMode() {
    state.hudActive = false;
    els.hudOverlay.classList.add('hidden');
  }

  function updateHudUI() {
    if (!state.hudActive) return;

    els.hudModeLabel.textContent = state.isSimulating ? 'DEMO HUD' : 'LIVE HUD';
    els.hudHazardCount.textContent = `${state.rideHazardCount} Hazard${state.rideHazardCount === 1 ? '' : 's'}`;
    const spd = state.currentPosition ? Math.round(state.currentPosition.speedKmh || 0) : 0;
    els.hudSpeedValue.textContent = String(spd);

    let nearest = null;
    let nearestDist = Infinity;
    if (state.currentPosition) {
      const now = Date.now();
      for (const h of state.hazards) {
        const createdMs = Date.parse(h.timestamp);
        if (Number.isFinite(createdMs) && now - createdMs < 8000) continue;
        const d = haversineMeters(state.currentPosition.lat, state.currentPosition.lng, h.lat, h.lng);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = h;
        }
      }
    }

    if (nearest && nearestDist <= HUD_LOOKAHEAD_RADIUS_M) {
      const rounded = Math.max(5, Math.round(nearestDist));
      const cat = getHazardCategory(nearest.type);
      const shortName = cat === 'pothole' ? 'Pothole' : cat === 'breaker' ? 'Speed Breaker' : 'Debris';
      const isWarn = nearestDist <= HUD_WARN_RADIUS_M;

      els.hudOverlay.classList.toggle('hud-warn', isWarn);
      els.hudOverlay.classList.toggle('hud-safe', !isWarn);
      els.hudAlertCard.classList.toggle('hud-card-warn', isWarn);
      els.hudAlertCard.classList.toggle('hud-card-safe', !isWarn);
      els.hudAlertIcon.textContent = isWarn ? '⚠️' : getHazardEmoji(nearest.type);
      els.hudAlertText.textContent = `${rounded} m — ${shortName} Ahead`;
      els.hudAlertSub.textContent = `${nearest.severity} severity · ×${Number(nearest.confirmations) || 1} verified`;
    } else {
      els.hudOverlay.classList.add('hud-safe');
      els.hudOverlay.classList.remove('hud-warn');
      els.hudAlertCard.classList.add('hud-card-safe');
      els.hudAlertCard.classList.remove('hud-card-warn');
      els.hudAlertIcon.textContent = '✓';
      els.hudAlertText.textContent = 'Path Clear';
      els.hudAlertSub.textContent = nearest
        ? `Nearest saved hazard: ${formatDistance(nearestDist)}`
        : 'Monitoring road ahead';
    }
  }

  function refreshHeatmapLayer() {
    if (!map) return;
    if (!state.heatmapEnabled) {
      if (heatmapLayer) {
        map.removeLayer(heatmapLayer);
        heatmapLayer = null;
      }
      return;
    }

    if (typeof L === 'undefined' || typeof L.heatLayer !== 'function') {
      state.heatmapEnabled = false;
      els.mapHeatmapBtn.classList.remove('active');
      els.mapHeatmapBtn.setAttribute('aria-pressed', 'false');
      showToast('Heatmap plugin unavailable (offline?). Showing standard pins.', 'info');
      return;
    }

    const points = state.hazards.map((h) => {
      const base = h.severity === 'High' ? 1.0 : h.severity === 'Medium' ? 0.65 : 0.35;
      const boost = Math.min(0.4, Math.max(0, (Number(h.confirmations) || 1) - 1) * 0.15);
      return [h.lat, h.lng, Math.min(1.0, base + boost)];
    });

    if (heatmapLayer) {
      heatmapLayer.setLatLngs(points);
      return;
    }

    heatmapLayer = L.heatLayer(points, {
      radius: 30,
      blur: 22,
      maxZoom: 17,
      gradient: {
        0.25: '#39C95A',
        0.55: '#facc15',
        0.8: '#f97316',
        1.0: '#A31C1B'
      }
    }).addTo(map);
  }

  function toggleHeatmap() {
    if (!map) {
      showToast('Map is unavailable right now.', 'info');
      return;
    }
    if (!state.heatmapEnabled && (typeof L === 'undefined' || typeof L.heatLayer !== 'function')) {
      showToast('Heatmap requires Leaflet.heat CDN (unavailable offline). Standard pins still work.', 'info');
      return;
    }
    state.heatmapEnabled = !state.heatmapEnabled;
    els.mapHeatmapBtn.classList.toggle('active', state.heatmapEnabled);
    els.mapHeatmapBtn.setAttribute('aria-pressed', String(state.heatmapEnabled));
    refreshHeatmapLayer();
    showToast(
      state.heatmapEnabled
        ? `Heatmap ON (${state.hazards.length} hazard point${state.hazards.length === 1 ? '' : 's'})`
        : 'Heatmap OFF',
      'info'
    );
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (hrs > 0) return `${hrs}h ${mins}m`;
    if (mins > 0) return `${mins}m ${rem}s`;
    return `${rem}s`;
  }

  function recordCompletedRide(mode) {
    if (!state.rideStartTime) return null;
    const endedAt = Date.now();
    const durationSec = Math.max(1, Math.round((endedAt - state.rideStartTime) / 1000));
    const distanceKm = Number((state.rideDistanceMeters / 1000).toFixed(2));
    const scoreInfo = computeRoadSafetyScore();

    const summary = {
      id: 'ride_' + endedAt.toString(36) + '_' + Math.random().toString(36).slice(2, 5),
      mode,
      startedAt: new Date(state.rideStartTime).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      durationSec,
      distanceKm,
      hazardsDetected: state.rideHazardCount,
      safetyScore: scoreInfo.score,
      safetyLabel: scoreInfo.label
    };

    state.rideHistory.unshift(summary);
    if (state.rideHistory.length > 50) {
      state.rideHistory = state.rideHistory.slice(0, 50);
    }
    state.rideStartTime = null;
    state.rideDistanceMeters = 0;
    state.lastRideTrackPt = null;
    saveRideHistory();
    return summary;
  }

  function renderRideHistory() {
    const total = state.rideHistory.length;
    els.rideHistoryCount.textContent = `${total} ride${total === 1 ? '' : 's'} recorded`;

    if (!total) {
      els.rideHistoryList.innerHTML = `
        <div class="empty-state">
          <p>No rides saved yet.</p>
          <small>Stop a live ride or Demo Mode session to log its summary here.</small>
        </div>
      `;
      return;
    }

    els.rideHistoryList.innerHTML = state.rideHistory
      .map((r) => {
        const cls =
          r.safetyScore < 50 ? 'score-hazardous' : r.safetyScore < 80 ? 'score-caution' : 'score-smooth';
        const modeBadge = r.mode === 'demo' ? '<span class="verify-badge">DEMO</span>' : '<span class="cloud-badge">LIVE</span>';
        const scoreBadgeCls = r.safetyScore < 50 ? 'sev-high' : r.safetyScore < 80 ? 'sev-medium' : 'sev-low';
        return `
          <div class="history-item ${cls}">
            <div class="history-item-main">
              <div class="history-item-top">
                <span class="history-date">${escapeHtml(formatTimestamp(r.startedAt))}</span>
                ${modeBadge}
                <span class="sev-badge ${scoreBadgeCls}">${r.safetyScore}/100 · ${escapeHtml(r.safetyLabel)}</span>
              </div>
              <div class="history-stats">
                Duration: ${escapeHtml(formatDuration(r.durationSec))} · Distance: ${Number(r.distanceKm || 0).toFixed(2)} km · Hazards: ${Number(r.hazardsDetected) || 0}
              </div>
            </div>
            <button type="button" class="item-btn item-btn-del" data-delete-ride-id="${escapeHtml(r.id)}" aria-label="Delete ride">✕</button>
          </div>
        `;
      })
      .join('');
  }

  function openRideHistoryModal() {
    renderRideHistory();
    els.rideHistoryModal.classList.remove('hidden');
  }

  function closeRideHistoryModal() {
    els.rideHistoryModal.classList.add('hidden');
  }

  function deleteRideHistoryItem(rideId) {
    state.rideHistory = state.rideHistory.filter((r) => r.id !== rideId);
    saveRideHistory();
    renderRideHistory();
    showToast('Ride removed from history.', 'info');
  }

  function populateSosModal(pos) {
    if (!pos) {
      els.sosCoordsText.textContent = 'Waiting for GPS fix…';
      els.sosMapsLink.classList.add('hidden');
      const fallbackMsg = 'Emergency! I need assistance on the road. My GPS is still loading — please call me right away.';
      state.sosShareUrl = '';
      state.sosMessageText = fallbackMsg;
      els.sosMessagePreview.value = fallbackMsg;
      els.sosWhatsAppBtn.href = `https://wa.me/?text=${encodeURIComponent(fallbackMsg)}`;
      els.sosSmsBtn.href = `sms:?body=${encodeURIComponent(fallbackMsg)}`;
      return;
    }

    const latStr = pos.lat.toFixed(6);
    const lngStr = pos.lng.toFixed(6);
    const mapsUrl = `https://www.google.com/maps?q=${latStr},${lngStr}`;
    const msg = `EMERGENCY (RoadGuard India): I need help at this location.\nGPS: ${latStr}, ${lngStr}\nGoogle Maps: ${mapsUrl}`;

    state.sosShareUrl = mapsUrl;
    state.sosMessageText = msg;
    els.sosCoordsText.textContent = `${latStr}, ${lngStr}`;
    els.sosMapsLink.href = mapsUrl;
    els.sosMapsLink.classList.remove('hidden');
    els.sosMessagePreview.value = msg;
    els.sosWhatsAppBtn.href = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    els.sosSmsBtn.href = `sms:?body=${encodeURIComponent(msg)}`;
  }

  function openSosModal() {
    populateSosModal(state.currentPosition);
    els.sosModal.classList.remove('hidden');

    if (!state.currentPosition && 'geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const coords = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            speedKmh: 0,
            source: 'gps'
          };
          updatePosition(coords);
          populateSosModal(state.currentPosition);
        },
        () => {
          els.sosCoordsText.textContent = 'GPS unavailable — enable location or try Demo Mode';
        },
        { enableHighAccuracy: true, timeout: 8000 }
      );
    }
  }

  function closeSosModal() {
    els.sosModal.classList.add('hidden');
  }

  async function copySosLink() {
    const text = state.sosShareUrl || state.sosMessageText;
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(state.sosShareUrl ? 'Google Maps SOS link copied!' : 'SOS message copied!', 'success');
        return;
      }
    } catch {
      // Fallback below
    }
    els.sosMessagePreview.focus();
    els.sosMessagePreview.select();
    try {
      document.execCommand('copy');
      showToast('SOS message copied!', 'success');
    } catch {
      showToast('Select the message box and press Ctrl+C.', 'info');
    }
  }

  function recordRideSeverity(severity) {
    const key = String(severity || 'Medium').toLowerCase();
    if (key === 'high') state.rideSeverityCounts.high += 1;
    else if (key === 'low') state.rideSeverityCounts.low += 1;
    else state.rideSeverityCounts.medium += 1;
  }

  function computeRoadSafetyScore() {
    const { high, medium, low } = state.rideSeverityCounts;
    const totalDeduct = high * 15 + medium * 8 + low * 4;
    const score = Math.max(0, Math.min(100, 100 - totalDeduct));

    let label = 'Smooth';
    let cardClass = 'safety-score-card score-smooth';
    if (score < 50) {
      label = 'Hazardous Road';
      cardClass = 'safety-score-card score-hazardous';
    } else if (score < 80) {
      label = 'Moderate Caution';
      cardClass = 'safety-score-card score-caution';
    }

    return { score, label, cardClass, high, medium, low, totalDeduct };
  }

  function updateSafetyScoreUI() {
    if (!els.safetyScoreCard) return;
    const info = computeRoadSafetyScore();
    els.safetyScoreCard.className = info.cardClass;
    els.safetyScoreValue.textContent = String(info.score);
    els.safetyScoreBadge.textContent = info.label;
    els.safetyScoreBar.style.width = `${info.score}%`;

    const rideTotal = info.high + info.medium + info.low;
    if (rideTotal === 0) {
      els.safetyScoreMeta.textContent = state.hazards.length
        ? `Current ride · Smooth so far (${state.hazards.length} saved pin${state.hazards.length === 1 ? '' : 's'} on map)`
        : 'Current ride · No hazards deducted yet';
    } else {
      els.safetyScoreMeta.textContent =
        `Current ride: ${info.high} High (−${info.high * 15}) · ${info.medium} Med (−${info.medium * 8}) · ${info.low} Low (−${info.low * 4})`;
    }
  }

  /* ========================================================================
   * Phase 4: Authority Hazard Report (Printable PDF + Formal Complaint Text)
   * ======================================================================== */
  function generateReportId() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `RGI-${y}${m}${day}-${rand}`;
  }

  function getAuthorityReportData() {
    const hazards = [...state.hazards];
    const bySeverity = { High: 0, Medium: 0, Low: 0 };
    const byType = { pothole: 0, medu: 0, stone: 0 };
    let crowdVerifiedCount = 0;

    for (const h of hazards) {
      if (h.severity === 'High') bySeverity.High += 1;
      else if (h.severity === 'Low') bySeverity.Low += 1;
      else bySeverity.Medium += 1;

      const cat = getHazardCategory(h.type);
      if (cat === 'pothole') byType.pothole += 1;
      else if (cat === 'breaker') byType.medu += 1;
      else byType.stone += 1;

      if ((Number(h.confirmations) || 1) >= 2) {
        crowdVerifiedCount += 1;
      }
    }

    hazards.sort((a, b) => {
      const sDiff = severityRank(b.severity) - severityRank(a.severity);
      if (sDiff !== 0) return sDiff;
      const tDiff = getHazardCategory(a.type).localeCompare(getHazardCategory(b.type));
      if (tDiff !== 0) return tDiff;
      return (Number(b.confirmations) || 1) - (Number(a.confirmations) || 1);
    });

    return {
      reportId: generateReportId(),
      generatedAt: new Date().toISOString(),
      hazards,
      total: hazards.length,
      crowdVerifiedCount,
      bySeverity,
      byType,
      scoreInfo: computeRoadSafetyScore()
    };
  }

  function buildComplaintText(data) {
    const dateText = formatTimestamp(data.generatedAt);
    const topItems = data.hazards.slice(0, 5);
    const locationLines = topItems
      .map((h, idx) => {
        const mapsUrl = `https://www.google.com/maps?q=${h.lat},${h.lng}`;
        return `${idx + 1}. [${h.severity}] ${h.type} (Verified x${Number(h.confirmations) || 1}) — ${h.lat.toFixed(5)}, ${h.lng.toFixed(5)}\n   Map: ${mapsUrl}`;
      })
      .join('\n');

    const moreNote =
      data.total > topItems.length
        ? `\n...and ${data.total - topItems.length} more hazard(s) listed in Report ${data.reportId} (attached PDF/CSV).`
        : '';

    return [
      'To,',
      'The Project Director / Executive Engineer,',
      'NHAI / State Highways Department / Local Municipal Corporation',
      '',
      `Subject: Urgent Road Hazard & Repair Report for Two-Wheeler Safety [Ref: ${data.reportId}]`,
      '',
      'Respected Sir/Madam,',
      '',
      `I am reporting ${data.total} road hazard(s) logged via RoadGuard India on ${dateText}.`,
      `Summary: ${data.bySeverity.High} High, ${data.bySeverity.Medium} Medium, ${data.bySeverity.Low} Low severity.`,
      `Types: ${data.byType.pothole} Pothole (Pallam), ${data.byType.medu} Speed Breaker (Medu), ${data.byType.stone} Stone/Debris.`,
      `Crowd-Verified Locations (2+ confirmations): ${data.crowdVerifiedCount}`,
      `Current Ride Road Safety Score: ${data.scoreInfo.score}/100 (${data.scoreInfo.label})`,
      '',
      'Priority Hazard Coordinates:',
      locationLines,
      moreNote,
      '',
      'These conditions pose a serious risk to two-wheeler riders and commuters. Kindly inspect and arrange repair / proper marking at the earliest.',
      '',
      'Thank you,',
      'Concerned Commuter (Submitted via RoadGuard India)'
    ]
      .filter((line) => line !== '' || true)
      .join('\n');
  }

  function openReportModal() {
    if (!state.hazards.length) {
      showToast('No hazards logged yet. Start a ride, Demo Mode, or log debris first.', 'info');
      return;
    }

    const data = getAuthorityReportData();
    const complaintText = buildComplaintText(data);
    state.lastComplaintText = complaintText;

    const rowsHtml = data.hazards
      .map((h, i) => {
        const mapsUrl = `https://www.google.com/maps?q=${h.lat},${h.lng}`;
        const sevClass = `sev-badge sev-${String(h.severity || 'medium').toLowerCase()}`;
        const confirms = Number(h.confirmations) || 1;
        return `
          <tr>
            <td>${i + 1}</td>
            <td>${escapeHtml(h.type)}</td>
            <td><span class="${sevClass}">${escapeHtml(h.severity)}</span></td>
            <td>${h.lat.toFixed(5)}, ${h.lng.toFixed(5)}</td>
            <td><a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener">Open Map</a></td>
            <td>×${confirms}${confirms >= 2 ? ' <span class="verify-badge">Verified</span>' : ''}</td>
            <td>${escapeHtml(formatTimestamp(h.timestamp))}</td>
          </tr>
        `;
      })
      .join('');

    els.authorityReportContent.innerHTML = `
      <div class="report-doc-header">
        <div>
          <h3>RoadGuard India — Road Hazard Report</h3>
          <p>For submission to NHAI, State Highways Dept. or Local Municipal Corporation</p>
        </div>
        <div class="report-meta-block">
          <div>Report ID: <strong>${escapeHtml(data.reportId)}</strong></div>
          <div>Date: ${escapeHtml(formatTimestamp(data.generatedAt))}</div>
          <div>Ride Safety Score: <strong>${data.scoreInfo.score}/100 (${escapeHtml(data.scoreInfo.label)})</strong></div>
        </div>
      </div>

      <div class="report-kpi-grid">
        <div class="report-kpi">
          <span>Total Hazards Found</span>
          <strong>${data.total}</strong>
        </div>
        <div class="report-kpi kpi-verify">
          <span>Crowd-Verified (≥2)</span>
          <strong>${data.crowdVerifiedCount}</strong>
        </div>
        <div class="report-kpi kpi-high">
          <span>High Severity</span>
          <strong>${data.bySeverity.High}</strong>
        </div>
        <div class="report-kpi">
          <span>Medium / Low</span>
          <strong>${data.bySeverity.Medium} / ${data.bySeverity.Low}</strong>
        </div>
      </div>

      <div class="report-breakdown-grid">
        <div class="breakdown-card">
          <h4>Grouped by Severity</h4>
          <div class="breakdown-pills">
            <span class="breakdown-pill">High: ${data.bySeverity.High}</span>
            <span class="breakdown-pill">Medium: ${data.bySeverity.Medium}</span>
            <span class="breakdown-pill">Low: ${data.bySeverity.Low}</span>
          </div>
        </div>
        <div class="breakdown-card">
          <h4>Grouped by Hazard Type</h4>
          <div class="breakdown-pills">
            <span class="breakdown-pill">Pothole (Pallam): ${data.byType.pothole}</span>
            <span class="breakdown-pill">Speed Breaker (Medu): ${data.byType.medu}</span>
            <span class="breakdown-pill">Stone / Debris: ${data.byType.stone}</span>
          </div>
        </div>
      </div>

      <div>
        <h4 class="report-section-title">Logged Hazards (${data.total})</h4>
        <div class="report-table-wrap">
          <table class="report-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Type</th>
                <th>Severity</th>
                <th>GPS Coordinates</th>
                <th>Google Maps</th>
                <th>Confirmations</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>

      <div class="report-complaint-box">
        <h4 class="report-section-title">Formal Complaint Message (Ready to Copy / Print)</h4>
        <textarea id="complaintTextArea" class="complaint-textarea" readonly>${escapeHtml(complaintText)}</textarea>
        <div class="complaint-print-text">${escapeHtml(complaintText)}</div>
      </div>
    `;

    els.reportModal.classList.remove('hidden');
  }

  function closeReportModal() {
    els.reportModal.classList.add('hidden');
  }

  async function copyComplaintText() {
    const text = state.lastComplaintText;
    if (!text) return;

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('Complaint message copied to clipboard!', 'success');
        return;
      }
    } catch {
      // Fallback below
    }

    const ta = document.getElementById('complaintTextArea');
    if (ta) {
      ta.focus();
      ta.select();
      try {
        document.execCommand('copy');
        showToast('Complaint message copied to clipboard!', 'success');
        return;
      } catch {
        // Ignore
      }
    }
    showToast('Select the complaint text box and press Ctrl+C to copy.', 'info');
  }

  function updateDashboardReadouts() {
    els.rideHazardsValue.textContent = String(state.rideHazardCount);
    els.totalHazardsMeta.textContent = `${state.hazards.length} saved total`;

    const totalConfirms = state.hazards.reduce((sum, h) => sum + (Number(h.confirmations) || 1), 0);
    els.logCountText.textContent = `${state.hazards.length} ${state.hazards.length === 1 ? 'pin' : 'pins'}`;
    els.verifyCountText.textContent = `${totalConfirms} confirmation${totalConfirms === 1 ? '' : 's'}`;
    updateSafetyScoreUI();
    if (state.heatmapEnabled) refreshHeatmapLayer();
    if (state.hudActive) updateHudUI();
  }

  function renderHazardList() {
    updateDashboardReadouts();

    if (!state.hazards.length) {
      els.hazardList.innerHTML = `
        <div class="empty-state">
          <p>No hazards logged yet.</p>
          <small>Tap <strong>Start Ride</strong> on your phone or <strong>Simulate Ride &amp; Bump</strong> to test on a laptop.</small>
        </div>
      `;
      return;
    }

    const pendingIds = getQueuedIds();
    const html = state.hazards
      .map((h) => {
        const cat = getHazardCategory(h.type);
        let itemClass = 'hazard-item';
        if (cat === 'pothole' && h.severity !== 'High') itemClass += ` type-pothole-${h.severity.toLowerCase()}`;
        else if (cat === 'breaker') itemClass += ' type-breaker';
        else if (cat === 'debris') itemClass += ' type-debris';

        const sevClass = `sev-badge sev-${String(h.severity || 'medium').toLowerCase()}`;
        const confirms = Number(h.confirmations) || 1;
        const cloudTag =
          h.origin === 'cloud' ? '<span class="cloud-badge">☁ Cloud</span>' : '';
        const queueTag =
          pendingIds.has(h.id) ? '<span class="queue-badge">⏳ Queued</span>' : '';
        const distText = state.currentPosition
          ? ` · ${formatDistance(haversineMeters(state.currentPosition.lat, state.currentPosition.lng, h.lat, h.lng))} away`
          : '';
        const peakText =
          h.peakZ !== null && h.peakZ !== undefined
            ? ` · ${Number(h.peakZ) > 0 ? '+' : ''}${Number(h.peakZ).toFixed(1)} m/s²`
            : '';

        return `
          <div class="${itemClass}">
            <div class="hazard-item-main">
              <div class="hazard-item-top">
                <span class="hazard-item-title">${getHazardEmoji(h.type)} ${escapeHtml(h.type)}</span>
                <span class="${sevClass}">${escapeHtml(h.severity)}</span>
                ${confirms > 1 ? `<span class="verify-badge">✓ ×${confirms}</span>` : ''}
                ${cloudTag}
                ${queueTag}
              </div>
              <div class="hazard-item-meta">
                ${escapeHtml(formatTimestamp(h.timestamp))} · ${h.lat.toFixed(5)}, ${h.lng.toFixed(5)}${escapeHtml(peakText)}${escapeHtml(distText)}
              </div>
            </div>
            <div class="hazard-item-btns">
              <button type="button" class="item-btn" data-locate-id="${escapeHtml(h.id)}">Map</button>
              <button type="button" class="item-btn item-btn-del" data-delete-id="${escapeHtml(h.id)}" aria-label="Delete hazard">✕</button>
            </div>
          </div>
        `;
      })
      .join('');

    els.hazardList.innerHTML = html;
  }

  /* ========================================================================
   * Event Listeners & PWA Hooks
   * ======================================================================== */
  function bindEvents() {
    els.rideToggleBtn.addEventListener('click', toggleRide);
    els.simulateBtn.addEventListener('click', toggleSimulation);
    els.logDebrisBtn.addEventListener('click', handleManualDebrisLog);

    els.simPotholeBtn.addEventListener('click', () => {
      if (!state.isSimulating) return;
      queueSimSpike('pothole');
    });

    els.simBreakerBtn.addEventListener('click', () => {
      if (!state.isSimulating) return;
      queueSimSpike('breaker');
    });

    els.simVoiceBtn.addEventListener('click', () => {
      unlockSpeech();
      speakAlert('Warning, pothole ahead');
      showAlertBanner('⚠️', 'Voice Alert Test', 'Spoke: "Warning, pothole ahead"', '');
    });

    els.sensitivitySlider.addEventListener('input', (e) => {
      state.settings.sensitivity = Number(e.target.value);
      saveSettings();
      updateSensitivityUI();
    });

    els.voiceToggleBtn.addEventListener('click', () => {
      state.settings.voiceEnabled = !state.settings.voiceEnabled;
      saveSettings();
      updateVoiceUI();
      if (state.settings.voiceEnabled) {
        unlockSpeech();
        showToast('Voice alerts enabled.', 'success');
      } else {
        if ('speechSynthesis' in window) window.speechSynthesis.cancel();
        showToast('Voice alerts muted.', 'info');
      }
    });

    els.mapFollowBtn.addEventListener('click', () => {
      const next = !state.followRider;
      setFollowRider(next);
      if (next && state.currentPosition && map) {
        map.panTo([state.currentPosition.lat, state.currentPosition.lng], { animate: true });
      }
    });

    els.mapHeatmapBtn.addEventListener('click', toggleHeatmap);
    els.mapFitBtn.addEventListener('click', fitAllHazards);

    // Phase 5: HUD Mode, Ride History & SOS Share
    els.hudModeBtn.addEventListener('click', enterHudMode);
    els.hudExitBtn.addEventListener('click', exitHudMode);
    els.hudVoiceBtn.addEventListener('click', () => {
      els.voiceToggleBtn.click();
    });

    els.rideHistoryBtn.addEventListener('click', openRideHistoryModal);
    els.rideHistoryCloseBtn.addEventListener('click', closeRideHistoryModal);
    els.rideHistoryModal.addEventListener('click', (e) => {
      if (e.target === els.rideHistoryModal) closeRideHistoryModal();
    });
    els.clearHistoryBtn.addEventListener('click', () => {
      if (!state.rideHistory.length) {
        showToast('No saved rides to clear.', 'info');
        return;
      }
      if (!window.confirm(`Delete all ${state.rideHistory.length} saved ride summary record(s)?`)) return;
      state.rideHistory = [];
      saveRideHistory();
      renderRideHistory();
      showToast('Ride history cleared.', 'info');
    });

    els.sosBtn.addEventListener('click', openSosModal);
    els.sosModalCloseBtn.addEventListener('click', closeSosModal);
    els.sosModal.addEventListener('click', (e) => {
      if (e.target === els.sosModal) closeSosModal();
    });
    els.sosCopyBtn.addEventListener('click', copySosLink);

    els.mapThemeBtn.addEventListener('click', () => {
      state.settings.darkTiles = !state.settings.darkTiles;
      saveSettings();
      applyMapTheme();
    });

    els.generateReportBtn.addEventListener('click', openReportModal);
    els.reportModalCloseBtn.addEventListener('click', closeReportModal);
    els.reportModal.addEventListener('click', (e) => {
      if (e.target === els.reportModal) closeReportModal();
    });
    els.printReportBtn.addEventListener('click', () => {
      window.print();
    });
    els.copyComplaintBtn.addEventListener('click', copyComplaintText);

    els.exportCsvBtn.addEventListener('click', exportHazardsCsv);

    els.clearAllBtn.addEventListener('click', () => {
      if (!state.hazards.length) {
        showToast('No saved hazards to clear.', 'info');
        return;
      }
      if (!window.confirm(`Delete all ${state.hazards.length} saved hazard pin(s)? This cannot be undone.`)) {
        return;
      }
      state.hazards = [];
      state.rideHazardCount = 0;
      state.rideSeverityCounts = { high: 0, medium: 0, low: 0 };
      state.hazardAlertTimes.clear();
      state.syncQueue = [];
      saveSyncQueue();
      saveHazards();
      hazardMarkers.forEach((m) => map && map.removeLayer(m));
      hazardMarkers.clear();
      updateCloudStatusUI();
      renderHazardList();
      showToast('All local hazards cleared.', 'info');
    });

    // Cloud Config Modal events
    els.cloudStatusBtn.addEventListener('click', openCloudModal);
    els.cloudModalCloseBtn.addEventListener('click', closeCloudModal);
    els.cloudModal.addEventListener('click', (e) => {
      if (e.target === els.cloudModal) closeCloudModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (state.hudActive) {
        exitHudMode();
      } else if (!els.sosModal.classList.contains('hidden')) {
        closeSosModal();
      } else if (!els.rideHistoryModal.classList.contains('hidden')) {
        closeRideHistoryModal();
      } else if (!els.cloudModal.classList.contains('hidden')) {
        closeCloudModal();
      } else if (!els.reportModal.classList.contains('hidden')) {
        closeReportModal();
      }
    });
    els.toggleKeyVisibilityBtn.addEventListener('click', () => {
      const showing = els.supabaseKeyInput.type === 'text';
      els.supabaseKeyInput.type = showing ? 'password' : 'text';
      els.toggleKeyVisibilityBtn.textContent = showing ? 'Show' : 'Hide';
    });
    els.cloudConfigForm.addEventListener('submit', handleSaveCloudConfig);
    els.cloudSyncNowBtn.addEventListener('click', () => {
      if (!isCloudConfigured()) {
        showToast('Paste your Supabase keys and tap Save & Connect first.', 'info');
        return;
      }
      syncWithCloud({ quiet: false });
    });
    els.cloudClearBtn.addEventListener('click', handleClearCloudConfig);

    // Auto-flush offline sync queue whenever internet returns
    window.addEventListener('online', () => {
      updateCloudStatusUI();
      if (isCloudConfigured()) {
        syncWithCloud({ quiet: false });
      }
    });
    window.addEventListener('offline', () => {
      state.cloudState = 'offline';
      updateCloudStatusUI();
    });

    // Delegated actions for popup delete buttons, hazard list buttons, and ride history delete
    document.addEventListener('click', (e) => {
      const delRideBtn = e.target.closest('[data-delete-ride-id]');
      if (delRideBtn) {
        deleteRideHistoryItem(delRideBtn.getAttribute('data-delete-ride-id'));
        return;
      }
      const delBtn = e.target.closest('[data-delete-id]');
      if (delBtn) {
        deleteHazard(delBtn.getAttribute('data-delete-id'));
        return;
      }
      const locBtn = e.target.closest('[data-locate-id]');
      if (locBtn) {
        locateHazard(locBtn.getAttribute('data-locate-id'));
      }
    });

    // Responsive canvas & map resize
    window.addEventListener('resize', () => {
      resizeWaveformCanvas();
      if (map) map.invalidateSize();
    });

    // Re-acquire Wake Lock if user returns to the app during an active ride
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.isRiding) {
        requestWakeLock();
      }
    });

    // PWA Install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      els.installBtn.classList.remove('hidden');
    });

    els.installBtn.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      try {
        await state.deferredInstallPrompt.userChoice;
      } finally {
        state.deferredInstallPrompt = null;
        els.installBtn.classList.add('hidden');
      }
    });

    window.addEventListener('appinstalled', () => {
      els.installBtn.classList.add('hidden');
      showToast('RoadGuard India installed!', 'success');
    });
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      return;
    }
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
    });
  }

  /* ========================================================================
   * Bootstrap
   * ======================================================================== */
  function init() {
    loadState();
    initDemoRouteMetrics();
    updateVoiceUI();
    updateSensitivityUI();
    updateModeUI();
    updateCloudStatusUI();
    initMap();
    renderHazardList();
    resizeWaveformCanvas();
    bindEvents();
    startAnimationLoop();
    registerServiceWorker();

    // Silent initial cloud sync if keys are configured and online
    if (isCloudConfigured() && navigator.onLine) {
      syncWithCloud({ quiet: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
