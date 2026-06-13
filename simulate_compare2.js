/**
 * Comparison simulation v2: testing lux EMA smoothing
 */

const BRIGHTNESS = { MIN: 1, MAX: 100, DEFAULT_MIN: 10, DEFAULT_MAX: 100 };
const BRIGHTNESS_AUTO = { MIN_APPLY_DELTA: 2 };
const SMOOTHING = { MIN: 0, MAX: 0.95, DEFAULT: 0.7 };
const UNINITIALIZED_VALUE = -1;

const SIGMOIDAL_CENTER = 0.5;
const SIGMOIDAL_STEEPNESS = -10;
const LOG_OFFSET = 1;

const RESPONSE_CURVES = {
    linear: (n) => n,
    sigmoidal: (n) => 1 / (1 + Math.exp(SIGMOIDAL_STEEPNESS * (n - SIGMOIDAL_CENTER))),
    logarithmic: (n, luxRange) => Math.log(n * luxRange + LOG_OFFSET) / Math.log(luxRange + LOG_OFFSET),
};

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

function _median(values) {
    if (!values || values.length === 0) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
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

function getSensorLux(tick) {
    const base = (tick % 7 < 4) ? 7 : 12;
    const jitter = (Math.random() - 0.5) * 2;
    return Math.max(0, base + jitter);
}

function getSensorLuxGaussian(tick) {
    // Gaussian around 10 with std=2, clipped to [0, 20]
    const u1 = Math.random();
    const u2 = Math.random();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const val = 10 + z * 2;
    return Math.max(0, Math.min(20, val));
}

function runVariant(name, opts) {
    const RAW_LUX_WINDOW_SIZE = opts.rawLuxWindowSize || 5;
    const FIX_ANCHOR = opts.fixAnchor || false;
    const RATE_LIMIT = opts.rateLimit || null;
    const LUX_THRESHOLD = opts.luxThreshold || SETTINGS.lux_change_threshold;
    const LUX_EMA_FACTOR = opts.luxEMAFactor !== undefined ? opts.luxEMAFactor : null;
    const USE_GAUSSIAN = opts.useGaussian || false;

    let _brightness = null;
    let _previousBrightness = UNINITIALIZED_VALUE;
    let _lastAppliedLux = UNINITIALIZED_VALUE;
    let _rawLuxWindow = [];
    let _luxEMA = null;

    const rows = [];
    let totalApplied = 0;
    let totalJumps = 0;
    let totalJumpMagnitude = 0;
    let prevAppliedBrightness = null;

    for (let t = 0; t < 300; t++) {
        const lux = USE_GAUSSIAN ? getSensorLuxGaussian(t) : getSensorLux(t);

        _rawLuxWindow.push(lux);
        if (_rawLuxWindow.length > RAW_LUX_WINDOW_SIZE) _rawLuxWindow.shift();
        let filteredLux = _rawLuxWindow.length >= RAW_LUX_WINDOW_SIZE
            ? _median(_rawLuxWindow)
            : lux;

        // Lux EMA smoothing
        if (LUX_EMA_FACTOR !== null) {
            if (_luxEMA === null) _luxEMA = filteredLux;
            else _luxEMA = _luxEMA * LUX_EMA_FACTOR + filteredLux * (1 - LUX_EMA_FACTOR);
            filteredLux = _luxEMA;
        }

        const luxDelta = Math.abs(filteredLux - _lastAppliedLux);
        const deadBand = Math.max(0, LUX_THRESHOLD);
        let targetBrightness = _luxToBrightness(filteredLux);

        let skipped = false;
        if (_lastAppliedLux >= 0 && deadBand > 0 && luxDelta < deadBand) {
            const currentSmoothed = _brightness !== null ? Math.round(_brightness) : null;
            const converged = currentSmoothed !== null &&
                Math.abs(currentSmoothed - targetBrightness) < BRIGHTNESS_AUTO.MIN_APPLY_DELTA;
            if (converged) {
                skipped = true;
            }
        }

        if (!skipped) {
            if (FIX_ANCHOR) {
                _lastAppliedLux = filteredLux;
            } else {
                if (!(_lastAppliedLux >= 0 && deadBand > 0 && luxDelta < deadBand)) {
                    _lastAppliedLux = filteredLux;
                }
            }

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

            let finalBrightness = Math.max(BRIGHTNESS.MIN, Math.min(BRIGHTNESS.MAX, Math.round(_brightness)));

            if (RATE_LIMIT !== null && _previousBrightness >= 0) {
                const delta = finalBrightness - _previousBrightness;
                if (Math.abs(delta) > RATE_LIMIT) {
                    finalBrightness = _previousBrightness + Math.sign(delta) * RATE_LIMIT;
                    _brightness = finalBrightness;
                }
            }

            const targetDelta = _previousBrightness >= 0
                ? Math.abs(finalBrightness - _previousBrightness)
                : Infinity;

            let applied = false;
            if (_previousBrightness < 0 || targetDelta >= BRIGHTNESS_AUTO.MIN_APPLY_DELTA) {
                applied = true;
                totalApplied++;
                if (prevAppliedBrightness !== null) {
                    const d = Math.abs(finalBrightness - prevAppliedBrightness);
                    if (d >= 1) {
                        totalJumps++;
                        totalJumpMagnitude += d;
                    }
                }
                prevAppliedBrightness = finalBrightness;
                _previousBrightness = finalBrightness;
            }

            rows.push({ t, raw: lux, filt: filteredLux, target: targetBrightness, smooth: _brightness, final: finalBrightness, applied });
        } else {
            rows.push({ t, raw: lux, filt: filteredLux, target: targetBrightness, smooth: _brightness, final: Math.round(_brightness || 0), applied: false });
        }
    }

    const avgJump = totalJumps > 0 ? (totalJumpMagnitude / totalJumps).toFixed(2) : "0";
    const uniqueBrightnesses = [...new Set(rows.map(r => r.final))].sort((a, b) => a - b);
    const brightnessRange = uniqueBrightnesses.length > 0 ? `${uniqueBrightnesses[0]}-${uniqueBrightnesses[uniqueBrightnesses.length - 1]}` : "N/A";

    console.log(`${name}: applied=${totalApplied}/300, jumps=${totalJumps}, avg_jump=${avgJump}%, range=${brightnessRange}, unique_vals=${uniqueBrightnesses.length}`);
    return rows;
}

console.log("--- Bimodal sensor (7↔12) ---\n");
runVariant("BEFORE", { rawLuxWindowSize: 5, fixAnchor: false });
runVariant("window=11", { rawLuxWindowSize: 11, fixAnchor: false });
runVariant("anchor fix", { rawLuxWindowSize: 5, fixAnchor: true });
runVariant("lux EMA 0.5", { rawLuxWindowSize: 5, fixAnchor: true, luxEMAFactor: 0.5 });
runVariant("lux EMA 0.7", { rawLuxWindowSize: 5, fixAnchor: true, luxEMAFactor: 0.7 });
runVariant("lux EMA 0.8", { rawLuxWindowSize: 5, fixAnchor: true, luxEMAFactor: 0.8 });
runVariant("lux EMA 0.9", { rawLuxWindowSize: 5, fixAnchor: true, luxEMAFactor: 0.9 });
runVariant("window=11 + anchor + luxEMA 0.7", { rawLuxWindowSize: 11, fixAnchor: true, luxEMAFactor: 0.7 });
runVariant("window=11 + anchor + luxEMA 0.8", { rawLuxWindowSize: 11, fixAnchor: true, luxEMAFactor: 0.8 });
runVariant("window=11 + anchor + luxEMA 0.9", { rawLuxWindowSize: 11, fixAnchor: true, luxEMAFactor: 0.9 });

console.log("\n--- Gaussian sensor (mean=10, std=2) ---\n");
runVariant("BEFORE gaussian", { rawLuxWindowSize: 5, fixAnchor: false, useGaussian: true });
runVariant("window=11 gaussian", { rawLuxWindowSize: 11, fixAnchor: false, useGaussian: true });
runVariant("luxEMA 0.7 gaussian", { rawLuxWindowSize: 5, fixAnchor: true, luxEMAFactor: 0.7, useGaussian: true });
runVariant("w11+anchor+luxEMA0.8 gaussian", { rawLuxWindowSize: 11, fixAnchor: true, luxEMAFactor: 0.8, useGaussian: true });

console.log("\n--- Applied sequences (first 20) for best candidates ---");
function seq(name, rows) {
    const vals = rows.filter(r => r.applied).map(r => r.final);
    console.log(`${name}: ${vals.slice(0, 20).join(", ")}`);
}

const bimodalBefore = runVariant("BEFORE seq", { rawLuxWindowSize: 5, fixAnchor: false });
const bimodalEMA = runVariant("luxEMA0.8 seq", { rawLuxWindowSize: 5, fixAnchor: true, luxEMAFactor: 0.8 });
const bimodalW11EMA = runVariant("w11+a+luxEMA0.8 seq", { rawLuxWindowSize: 11, fixAnchor: true, luxEMAFactor: 0.8 });

seq("BEFORE", bimodalBefore);
seq("luxEMA0.8", bimodalEMA);
seq("w11+a+luxEMA0.8", bimodalW11EMA);
