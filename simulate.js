/**
 * Simulation of adaptive-brightness@el-musleh _do_loop logic
 * Reproduces the exact algorithm with user settings and noisy sensor data.
 */

// ── Replicated constants ──
const POLL_INTERVAL = { MIN: 100, DEFAULT: 1000, MAX: 60000 };
const BRIGHTNESS = { MIN: 1, MAX: 100, DEFAULT_MIN: 10, DEFAULT_MAX: 100 };
const BRIGHTNESS_AUTO = { MIN_APPLY_DELTA: 2 };
const SMOOTHING = { MIN: 0, MAX: 0.95, DEFAULT: 0.7 };
const LUX = {
    DEFAULT_MAX: 700,
    DEFAULT_MIN: 10,
    MIN_MAX: 100,
    MIN_MIN: 0,
    MAX_MIN: 5000,
    MIN_RANGE_RATIO: 0.20,
    MIN_GAP: 10,
    MAX_DAMPED_GAP: 1000,
    GAP_ENFORCEMENT_RATIO: 0.05
};
const LUX_CHANGE_THRESHOLD = { DEFAULT: 3, MIN: 0, MAX: 50 };
const CALIBRATION_EXPECTED_SAMPLES = 50;

const SIGMOIDAL_CENTER = 0.5;
const SIGMOIDAL_STEEPNESS = -10;
const LOG_OFFSET = 1;
const PERCENTAGE_TO_NORMALIZED = 0.01;

const UNINITIALIZED_VALUE = -1;
const INITIAL_COUNTER_VALUE = 0;

const RAW_LUX_WINDOW_SIZE = 5;

const RESPONSE_CURVES = {
    linear: (n) => n,
    sigmoidal: (n) => 1 / (1 + Math.exp(SIGMOIDAL_STEEPNESS * (n - SIGMOIDAL_CENTER))),
    logarithmic: (n, luxRange) => Math.log(n * luxRange + LOG_OFFSET) / Math.log(luxRange + LOG_OFFSET),
};

// ── User settings ──
const SETTINGS = {
    min_brightness: 10,
    max_brightness: 100,
    smoothing_factor: 0.7,
    max_lux: 700,
    min_lux: 10,
    response_curve: "logarithmic",
    lux_change_threshold: 3,
    poll_interval: 1000,
};

// ── State variables (mirroring applet instance) ──
let _brightness = null;
let _previousBrightness = UNINITIALIZED_VALUE;
let _lastLux = UNINITIALIZED_VALUE;
let _lastAppliedLux = UNINITIALIZED_VALUE;
let _rawLuxWindow = [];

// ── Helper functions (replicated exactly) ──
function _median(values) {
    if (!values || values.length === 0) return 0;
    const sorted = values.slice().sort(function (a, b) { return a - b; });
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) {
        return (sorted[mid - 1] + sorted[mid]) / 2;
    }
    return sorted[mid];
}

function _luxToBrightness(lux) {
    if (!isFinite(lux) || lux < 0 || !isFinite(SETTINGS.max_lux) || SETTINGS.max_lux <= 0) {
        return SETTINGS.min_brightness;
    }
    const effMin = SETTINGS.min_lux;
    const effMax = SETTINGS.max_lux;

    if (lux <= effMin) return SETTINGS.min_brightness;
    if (lux >= effMax) return SETTINGS.max_brightness;

    const luxRange = effMax - effMin;
    if (luxRange <= 0) return SETTINGS.min_brightness;
    const linearNorm = (lux - effMin) / luxRange;
    const curveFn = RESPONSE_CURVES[SETTINGS.response_curve] || RESPONSE_CURVES.logarithmic;
    let normalized = curveFn(linearNorm, luxRange);

    normalized = Math.max(0, Math.min(1, normalized));
    const brightness = Math.round(
        SETTINGS.min_brightness + normalized * (SETTINGS.max_brightness - SETTINGS.min_brightness)
    );
    return Math.max(BRIGHTNESS.MIN, Math.min(BRIGHTNESS.MAX, brightness));
}

// ── Simulated sensor: oscillates 7↔12 with noise ──
function getSensorLux(tick) {
    // Pattern: roughly switches between ~7 and ~12 every few seconds
    // plus small random jitter to simulate real sensor noise
    const base = (tick % 7 < 4) ? 7 : 12;
    const jitter = (Math.random() - 0.5) * 2; // ±1 lux noise
    return Math.max(0, base + jitter);
}

// ── Simulate one _do_loop iteration ──
function doLoop(lux, tick) {
    const result = {
        tick,
        rawLux: lux,
        filteredLux: null,
        targetBrightness: null,
        smoothed: null,
        finalBrightness: null,
        applied: false,
        deadBandSkipped: false,
        deadBandBypassed: false,
    };

    // Median-filter raw lux
    _rawLuxWindow.push(lux);
    if (_rawLuxWindow.length > RAW_LUX_WINDOW_SIZE) {
        _rawLuxWindow.shift();
    }
    const filteredLux = _rawLuxWindow.length >= RAW_LUX_WINDOW_SIZE
        ? _median(_rawLuxWindow)
        : lux;
    result.filteredLux = filteredLux;

    // Lux dead-band
    const luxDelta = Math.abs(filteredLux - _lastAppliedLux);
    const deadBand = Math.max(0, SETTINGS.lux_change_threshold);
    let targetBrightness = _luxToBrightness(filteredLux);
    result.targetBrightness = targetBrightness;

    if (_lastAppliedLux >= 0 && deadBand > 0 && luxDelta < deadBand) {
        const currentSmoothed = _brightness !== null ? Math.round(_brightness) : null;
        const converged = currentSmoothed !== null &&
            Math.abs(currentSmoothed - targetBrightness) < BRIGHTNESS_AUTO.MIN_APPLY_DELTA;
        if (converged) {
            _lastLux = filteredLux;
            result.deadBandSkipped = true;
            result.smoothed = _brightness;
            result.finalBrightness = currentSmoothed;
            return result;
        }
        result.deadBandBypassed = true;
        // BUG: anchor NOT updated on bypass path
    }

    // Update dead-band anchor only when dead-band was NOT active
    if (!(_lastAppliedLux >= 0 && deadBand > 0 && luxDelta < deadBand)) {
        _lastAppliedLux = filteredLux;
    }

    // Exponential smoothing
    if (_brightness === null) {
        _brightness = targetBrightness;
    } else if (
        (targetBrightness === SETTINGS.min_brightness && _brightness <= SETTINGS.min_brightness + 2) ||
        (targetBrightness === SETTINGS.max_brightness && _brightness >= SETTINGS.max_brightness - 2)
    ) {
        _brightness = targetBrightness;
    } else {
        const smoothness = Math.max(SMOOTHING.MIN, Math.min(SMOOTHING.MAX, SETTINGS.smoothing_factor));
        const responsiveness = 1 - smoothness;
        if (responsiveness <= 0) {
            _brightness = targetBrightness;
        } else {
            _brightness = _brightness + (targetBrightness - _brightness) * responsiveness;
        }
    }

    const finalBrightness = Math.max(BRIGHTNESS.MIN, Math.min(BRIGHTNESS.MAX, Math.round(_brightness)));
    result.smoothed = _brightness;
    result.finalBrightness = finalBrightness;

    const targetDelta = _previousBrightness >= 0
        ? Math.abs(finalBrightness - _previousBrightness)
        : Infinity;

    if (_previousBrightness < 0 || targetDelta >= BRIGHTNESS_AUTO.MIN_APPLY_DELTA) {
        result.applied = true;
        _previousBrightness = finalBrightness;
    }

    _lastLux = filteredLux;
    return result;
}

// ── Run 5-minute simulation (300 ticks at 1s interval) ──
function runSimulation() {
    const TOTAL_TICKS = 300; // 5 minutes
    const rows = [];
    rows.push("tick,raw_lux,filtered_lux,target_bright,smoothed_bright,final_bright,applied,deadBandSkipped,deadBandBypassed");

    for (let t = 0; t < TOTAL_TICKS; t++) {
        const lux = getSensorLux(t);
        const res = doLoop(lux, t);
        rows.push([
            t,
            res.rawLux.toFixed(2),
            res.filteredLux.toFixed(2),
            res.targetBrightness,
            res.smoothed !== null ? res.smoothed.toFixed(2) : "null",
            res.finalBrightness,
            res.applied ? "1" : "0",
            res.deadBandSkipped ? "1" : "0",
            res.deadBandBypassed ? "1" : "0"
        ].join(","));
    }

    console.log(rows.join("\n"));
}

runSimulation();
