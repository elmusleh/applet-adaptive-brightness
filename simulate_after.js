/**
 * Simulation of the FIXED adaptive-brightness algorithm
 */

const BRIGHTNESS = { MIN: 1, MAX: 100, DEFAULT_MIN: 10, DEFAULT_MAX: 100 };
const BRIGHTNESS_AUTO = { MIN_APPLY_DELTA: 2 };
const SMOOTHING = { MIN: 0, MAX: 0.95, DEFAULT: 0.7 };
const UNINITIALIZED_VALUE = -1;
const RAW_LUX_WINDOW_SIZE = 9;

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
    const u1 = Math.random();
    const u2 = Math.random();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const val = 10 + z * 2;
    return Math.max(0, Math.min(20, val));
}

function runSimulation(useGaussian) {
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
        const lux = useGaussian ? getSensorLuxGaussian(t) : getSensorLux(t);

        _rawLuxWindow.push(lux);
        if (_rawLuxWindow.length > RAW_LUX_WINDOW_SIZE) _rawLuxWindow.shift();
        const filteredLux = _rawLuxWindow.length >= RAW_LUX_WINDOW_SIZE
            ? _median(_rawLuxWindow)
            : lux;

        // Lux EMA smoothing
        if (_luxEMA === null) {
            _luxEMA = filteredLux;
        } else {
            const emaFactor = Math.max(SMOOTHING.MIN, Math.min(SMOOTHING.MAX, SETTINGS.smoothing_factor));
            _luxEMA = _luxEMA * emaFactor + filteredLux * (1 - emaFactor);
        }
        const smoothedLux = _luxEMA;

        const luxDelta = Math.abs(smoothedLux - _lastAppliedLux);
        const deadBand = Math.max(0, SETTINGS.lux_change_threshold);
        let targetBrightness = _luxToBrightness(smoothedLux);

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
            // FIX: update anchor unconditionally (no more bypass bug)
            _lastAppliedLux = smoothedLux;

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

            rows.push({ t, raw: lux, filt: filteredLux, smoothLux: smoothedLux, target: targetBrightness, smooth: _brightness, final: finalBrightness, applied });
        } else {
            rows.push({ t, raw: lux, filt: filteredLux, smoothLux: smoothedLux, target: targetBrightness, smooth: _brightness, final: Math.round(_brightness || 0), applied: false });
        }
    }

    const avgJump = totalJumps > 0 ? (totalJumpMagnitude / totalJumps).toFixed(2) : "0";
    const uniqueBrightnesses = [...new Set(rows.map(r => r.final))].sort((a, b) => a - b);
    const brightnessRange = uniqueBrightnesses.length > 0 ? `${uniqueBrightnesses[0]}-${uniqueBrightnesses[uniqueBrightnesses.length - 1]}` : "N/A";

    return { rows, totalApplied, totalJumps, avgJump, brightnessRange, uniqueCount: uniqueBrightnesses.length };
}

console.log("=== AFTER FIXES ===\n");

const bimodal = runSimulation(false);
console.log(`Bimodal (7↔12): applied=${bimodal.totalApplied}/300, jumps=${bimodal.totalJumps}, avg_jump=${bimodal.avgJump}%, range=${bimodal.brightnessRange}, unique_vals=${bimodal.uniqueCount}`);
console.log("First 20 applied: " + bimodal.rows.filter(r => r.applied).map(r => r.final).slice(0, 20).join(", "));

const gaussian = runSimulation(true);
console.log(`\nGaussian (mean=10, std=2): applied=${gaussian.totalApplied}/300, jumps=${gaussian.totalJumps}, avg_jump=${gaussian.avgJump}%, range=${gaussian.brightnessRange}, unique_vals=${gaussian.uniqueCount}`);
console.log("First 20 applied: " + gaussian.rows.filter(r => r.applied).map(r => r.final).slice(0, 20).join(", "));
