/**
 * Comparison simulation: before vs after fixes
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

function runVariant(name, opts) {
    const RAW_LUX_WINDOW_SIZE = opts.rawLuxWindowSize || 5;
    const FIX_ANCHOR = opts.fixAnchor || false;
    const RATE_LIMIT = opts.rateLimit || null; // max % change per poll
    const LUX_THRESHOLD = opts.luxThreshold || SETTINGS.lux_change_threshold;

    let _brightness = null;
    let _previousBrightness = UNINITIALIZED_VALUE;
    let _lastAppliedLux = UNINITIALIZED_VALUE;
    let _rawLuxWindow = [];

    const rows = [];
    let totalApplied = 0;
    let totalJumps = 0;
    let totalJumpMagnitude = 0;
    let prevAppliedBrightness = null;

    for (let t = 0; t < 300; t++) {
        const lux = getSensorLux(t);

        _rawLuxWindow.push(lux);
        if (_rawLuxWindow.length > RAW_LUX_WINDOW_SIZE) _rawLuxWindow.shift();
        const filteredLux = _rawLuxWindow.length >= RAW_LUX_WINDOW_SIZE
            ? _median(_rawLuxWindow)
            : lux;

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
            // Anchor update logic
            if (FIX_ANCHOR) {
                // Always update anchor when we compute (both normal and bypass paths)
                _lastAppliedLux = filteredLux;
            } else {
                // Original buggy logic: only update when dead-band NOT active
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

            // Rate limiter
            if (RATE_LIMIT !== null && _previousBrightness >= 0) {
                const delta = finalBrightness - _previousBrightness;
                if (Math.abs(delta) > RATE_LIMIT) {
                    finalBrightness = _previousBrightness + Math.sign(delta) * RATE_LIMIT;
                    _brightness = finalBrightness; // sync smoothed to limited value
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

console.log("--- Comparison: 300 ticks, sensor 7↔12 ---\n");

const before = runVariant("BEFORE (window=5, buggy anchor)", { rawLuxWindowSize: 5, fixAnchor: false });
const w9 = runVariant("window=9 only", { rawLuxWindowSize: 9, fixAnchor: false });
const w11 = runVariant("window=11 only", { rawLuxWindowSize: 11, fixAnchor: false });
const anchorFix = runVariant("anchor fix only", { rawLuxWindowSize: 5, fixAnchor: true });
const w9anchor = runVariant("window=9 + anchor fix", { rawLuxWindowSize: 9, fixAnchor: true });
const w11anchor = runVariant("window=11 + anchor fix", { rawLuxWindowSize: 11, fixAnchor: true });
const rate2 = runVariant("window=5 + anchor fix + rate-limit 2%", { rawLuxWindowSize: 5, fixAnchor: true, rateLimit: 2 });
const rate1 = runVariant("window=5 + anchor fix + rate-limit 1%", { rawLuxWindowSize: 5, fixAnchor: true, rateLimit: 1 });
const w9rate2 = runVariant("window=9 + anchor fix + rate-limit 2%", { rawLuxWindowSize: 9, fixAnchor: true, rateLimit: 2 });
const w11rate1 = runVariant("window=11 + anchor fix + rate-limit 1%", { rawLuxWindowSize: 11, fixAnchor: true, rateLimit: 1 });
const threshold5 = runVariant("threshold=5 + window=5 + anchor fix", { rawLuxWindowSize: 5, fixAnchor: true, luxThreshold: 5 });
const threshold7 = runVariant("threshold=7 + window=5 + anchor fix", { rawLuxWindowSize: 5, fixAnchor: true, luxThreshold: 7 });
const threshold7w9 = runVariant("threshold=7 + window=9 + anchor fix", { rawLuxWindowSize: 9, fixAnchor: true, luxThreshold: 7 });

console.log("\n--- Brightness sequences (first 30 applied values) ---");
function seq(name, rows) {
    const vals = rows.filter(r => r.applied).map(r => r.final);
    console.log(`${name}: ${vals.slice(0, 30).join(", ")}`);
}

seq("BEFORE", before);
seq("w11+anchor", w11anchor);
seq("w11+anchor+rate1", w11rate1);
seq("threshold7+w9+anchor", threshold7w9);
