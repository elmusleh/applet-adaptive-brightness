/**
 * Step change simulation: tests responsiveness after fixes
 */

const BRIGHTNESS = { MIN: 1, MAX: 100, DEFAULT_MIN: 10, DEFAULT_MAX: 100 };
const BRIGHTNESS_AUTO = { MIN_APPLY_DELTA: 2 };
const SMOOTHING = { MIN: 0, MAX: 0.95, DEFAULT: 0.7 };
const UNINITIALIZED_VALUE = -1;
const RAW_LUX_WINDOW_SIZE = 9;

const RESPONSE_CURVES = {
    logarithmic: (n, luxRange) => Math.log(n * luxRange + 1) / Math.log(luxRange + 1),
};

const SETTINGS = {
    min_brightness: 10,
    max_brightness: 100,
    smoothing_factor: 0.7,
    max_lux: 700,
    min_lux: 10,
    response_curve: "logarithmic",
    lux_change_threshold: 3,
};

function _median(values) {
    if (!values || values.length === 0) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2;
    return sorted[mid];
}

function _luxToBrightness(lux) {
    if (!isFinite(lux) || lux < 0 || SETTINGS.max_lux <= 0) return SETTINGS.min_brightness;
    if (lux <= SETTINGS.min_lux) return SETTINGS.min_brightness;
    if (lux >= SETTINGS.max_lux) return SETTINGS.max_brightness;
    const luxRange = SETTINGS.max_lux - SETTINGS.min_lux;
    const linearNorm = (lux - SETTINGS.min_lux) / luxRange;
    let normalized = RESPONSE_CURVES.logarithmic(linearNorm, luxRange);
    normalized = Math.max(0, Math.min(1, normalized));
    const brightness = Math.round(
        SETTINGS.min_brightness + normalized * (SETTINGS.max_brightness - SETTINGS.min_brightness)
    );
    return Math.max(BRIGHTNESS.MIN, Math.min(BRIGHTNESS.MAX, brightness));
}

function runStep(sensorFn) {
    let _brightness = null;
    let _previousBrightness = UNINITIALIZED_VALUE;
    let _lastAppliedLux = UNINITIALIZED_VALUE;
    let _rawLuxWindow = [];
    let _luxEMA = null;

    const rows = [];
    for (let t = 0; t < 60; t++) {
        const lux = sensorFn(t);
        _rawLuxWindow.push(lux);
        if (_rawLuxWindow.length > RAW_LUX_WINDOW_SIZE) _rawLuxWindow.shift();
        const filteredLux = _rawLuxWindow.length >= RAW_LUX_WINDOW_SIZE
            ? _median(_rawLuxWindow)
            : lux;

        if (_luxEMA === null) _luxEMA = filteredLux;
        else {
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
            if (converged) skipped = true;
        }

        let applied = false;
        if (!skipped) {
            _lastAppliedLux = smoothedLux;
            if (_brightness === null) _brightness = targetBrightness;
            else {
                const smoothness = Math.max(SMOOTHING.MIN, Math.min(SMOOTHING.MAX, SETTINGS.smoothing_factor));
                const responsiveness = 1 - smoothness;
                _brightness = _brightness + (targetBrightness - _brightness) * responsiveness;
            }
            const finalBrightness = Math.max(BRIGHTNESS.MIN, Math.min(BRIGHTNESS.MAX, Math.round(_brightness)));
            const targetDelta = _previousBrightness >= 0
                ? Math.abs(finalBrightness - _previousBrightness)
                : Infinity;
            if (_previousBrightness < 0 || targetDelta >= BRIGHTNESS_AUTO.MIN_APPLY_DELTA) {
                applied = true;
                _previousBrightness = finalBrightness;
            }
            rows.push({t, lux, filteredLux, smoothedLux, target: targetBrightness, final: finalBrightness, applied});
        } else {
            rows.push({t, lux, filteredLux, smoothedLux, target: targetBrightness, final: Math.round(_brightness || 0), applied: false});
        }
    }
    return rows;
}

// Scenario 1: Sudden step from dark (10 lux) to bright (100 lux) at tick 20
function stepSensor(t) {
    return t < 20 ? 10 + (Math.random()-0.5)*2 : 100 + (Math.random()-0.5)*5;
}

// Scenario 2: Gradual sunrise (10→100 over 60 ticks)
function gradualSensor(t) {
    const base = 10 + (90 * t / 60);
    return base + (Math.random()-0.5)*3;
}

// Scenario 3: Back to the user's case (noisy 7-12)
function noisySensor(t) {
    const base = (t % 7 < 4) ? 7 : 12;
    return base + (Math.random()-0.5)*2;
}

console.log("=== Step change (10→100 at tick 20) ===");
runStep(stepSensor).forEach(r => {
    if (r.applied || r.t < 5 || (r.t >= 18 && r.t <= 30)) {
        console.log(`tick ${r.t.toString().padStart(2)}: raw=${r.lux.toFixed(1)} filt=${r.filteredLux.toFixed(1)} ema=${r.smoothedLux.toFixed(1)} target=${r.target}% final=${r.final}% ${r.applied ? 'APPLIED' : ''}`);
    }
});

console.log("\n=== Gradual sunrise (10→100 over 60s) ===");
runStep(gradualSensor).forEach(r => {
    if (r.applied || r.t % 10 === 0) {
        console.log(`tick ${r.t.toString().padStart(2)}: raw=${r.lux.toFixed(1)} filt=${r.filteredLux.toFixed(1)} ema=${r.smoothedLux.toFixed(1)} target=${r.target}% final=${r.final}% ${r.applied ? 'APPLIED' : ''}`);
    }
});

console.log("\n=== User's case (noisy 7-12) ===");
runStep(noisySensor).forEach(r => {
    if (r.applied || r.t < 15) {
        console.log(`tick ${r.t.toString().padStart(2)}: raw=${r.lux.toFixed(1)} filt=${r.filteredLux.toFixed(1)} ema=${r.smoothedLux.toFixed(1)} target=${r.target}% final=${r.final}% ${r.applied ? 'APPLIED' : ''}`);
    }
});
