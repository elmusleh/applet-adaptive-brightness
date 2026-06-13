#!/usr/bin/env node
/**
 * Standalone algorithmic unit tests for adaptive-brightness@el-musleh.
 * Run with: node test/test_algorithms.js
 * No Cinnamon/GJS dependencies — pure math, logic, and parsing.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');

// ── Constants (mirrored from applet.js) ──
const BRIGHTNESS = { MIN: 1, MAX: 100, DEFAULT_MIN: 10, DEFAULT_MAX: 100 };
const BRIGHTNESS_AUTO = { MIN_APPLY_DELTA: 2 };
const SMOOTHING = { MIN: 0, MAX: 0.95, DEFAULT: 0.7 };
const LOG_OFFSET = 1;
const UNINITIALIZED_VALUE = -1;
const MANUAL_DEBOUNCE_WINDOW = { DEFAULT: 5, MIN: 5, MAX: 120 };

// ── Response curves (mirrored from applet.js) ──
const SIGMOIDAL_CENTER = 0.5;
const SIGMOIDAL_STEEPNESS = -10;

const RESPONSE_CURVES = {
    linear: (n, luxRange, effMin) => n,
    sigmoidal: (n, luxRange, effMin) => 1 / (1 + Math.exp(SIGMOIDAL_STEEPNESS * (n - SIGMOIDAL_CENTER))),
    logarithmic: (n, luxRange, effMin) => {
        if (effMin > 0) {
            const k = luxRange / effMin;
            return Math.log(n * k + LOG_OFFSET) / Math.log(k + LOG_OFFSET);
        }
        return Math.log(n * luxRange + LOG_OFFSET) / Math.log(luxRange + LOG_OFFSET);
    },
};

// ── Helper: clamp ──
function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
}

// ── Helper: percentile ──
function percentile(sortedArr, p) {
    if (sortedArr.length === 0) return 0;
    const idx = Math.ceil((p / 100) * sortedArr.length) - 1;
    return sortedArr[Math.max(0, idx)];
}

// ── A. Lux-to-Brightness Mapping ──
function luxToBrightness(lux, minLux, maxLux, minB, maxB, curve = 'logarithmic') {
    if (!isFinite(lux) || lux < 0 || !isFinite(maxLux) || maxLux <= 0) {
        return minB;
    }
    if (lux <= minLux) return minB;
    if (lux >= maxLux) return maxB;

    const luxRange = maxLux - minLux;
    if (luxRange <= 0) return minB;

    const linearNorm = (lux - minLux) / luxRange;
    const curveFn = RESPONSE_CURVES[curve] || RESPONSE_CURVES.logarithmic;
    let normalized = curveFn(linearNorm, luxRange, minLux);
    normalized = Math.max(0, Math.min(1, normalized));
    const brightness = Math.round(minB + normalized * (maxB - minB));
    return clamp(brightness, BRIGHTNESS.MIN, BRIGHTNESS.MAX);
}

// ── Inverse curve helpers (for preview dialog) ──
function luxForBrightnessLinear(targetB, minLux, maxLux, minB, maxB) {
    const bRange = maxB - minB;
    const luxRange = maxLux - minLux;
    if (bRange <= 0 || luxRange <= 0) return null;
    const norm = (targetB - minB) / bRange;
    return Math.round(minLux + norm * luxRange);
}

function luxForBrightnessLogarithmic(targetB, minLux, maxLux, minB, maxB) {
    const bRange = maxB - minB;
    if (bRange <= 0 || minLux <= 0) return null;
    const norm = (targetB - minB) / bRange;
    return Math.round(minLux * Math.exp(norm * Math.log(maxLux / minLux)));
}

function luxForBrightnessSigmoidal(targetB, minLux, maxLux, minB, maxB) {
    const bRange = maxB - minB;
    const luxRange = maxLux - minLux;
    if (bRange <= 0 || luxRange <= 0) return null;
    const norm = (targetB - minB) / bRange;
    if (norm <= 0.01 || norm >= 0.99) return null;
    let n = 0.5 - Math.log(1 / norm - 1) / 10;
    n = Math.max(0, Math.min(1, n));
    return Math.round(minLux + n * luxRange);
}

// ── B. Smoothing ──
function smoothBrightness(oldVal, target, factor) {
    const smoothness = clamp(factor, SMOOTHING.MIN, SMOOTHING.MAX);
    const responsiveness = 1 - smoothness;
    return oldVal + (target - oldVal) * responsiveness;
}

// ── C. Manual Override Detection ──
// minDelta mirrors applet's this.min_brightness_delta (default BRIGHTNESS_AUTO.MIN_APPLY_DELTA=2).
// debounceWindowUs mirrors applet's manual_debounce_window converted to microseconds.
function isManualOverride(currentBrightness, previousBrightness, lastAdopted, lastAdoptedTime, now,
    minDelta = BRIGHTNESS_AUTO.MIN_APPLY_DELTA,
    debounceWindowUs = MANUAL_DEBOUNCE_WINDOW.DEFAULT * 1000000) {
    if (currentBrightness === null || previousBrightness < 0) {
        return false;
    }
    const delta = Math.abs(currentBrightness - previousBrightness);
    if (delta < minDelta) {
        return false;
    }
    // Debounce repeated adoption
    if (lastAdopted >= 0 &&
        Math.abs(currentBrightness - lastAdopted) < minDelta &&
        (now - lastAdoptedTime) < debounceWindowUs) {
        return false; // debounced as external interference
    }
    return true;
}

// ── D. Dead-Band ──
function shouldSkipDeadBand(lux, lastAppliedLux, threshold) {
    if (lastAppliedLux === UNINITIALIZED_VALUE) return false;
    if (threshold <= 0) return false;
    const delta = Math.abs(lux - lastAppliedLux);
    return delta < threshold;
}

// ── E. Brightnessctl Parsing ──
function parseBrightnessctlMachine(stdout) {
    const parts = stdout.trim().split(',');
    for (let i = 0; i < parts.length; i++) {
        if (String(parts[i]).indexOf('%') >= 0) {
            const pct = parseInt(String(parts[i]).replace('%', ''), 10);
            if (Number.isFinite(pct)) {
                return clamp(pct, BRIGHTNESS.MIN, BRIGHTNESS.MAX);
            }
        }
    }
    if (parts.length >= 5) {
        const current = parseInt(parts[2], 10);
        const max = parseInt(parts[4], 10);
        if (Number.isFinite(current) && Number.isFinite(max) && max > 0) {
            return clamp(Math.round(current / max * 100), BRIGHTNESS.MIN, BRIGHTNESS.MAX);
        }
    }
    return null;
}

// ── J. Settings Validation ──
function validateSettings(minB, maxB, minLux, maxLux, smoothing) {
    const vMinB = clamp(minB, BRIGHTNESS.MIN, BRIGHTNESS.MAX);
    const vMaxB = clamp(maxB, vMinB, BRIGHTNESS.MAX);
    const vSmoothing = clamp(smoothing, SMOOTHING.MIN, SMOOTHING.MAX);

    let vMinLux = Math.max(0, minLux);
    let vMaxLux = Math.min(5000, maxLux);

    // Gap enforcement
    const minGap = Math.max(10, vMaxLux * 0.05);
    if (vMaxLux < vMinLux + minGap) {
        vMaxLux = vMinLux + minGap;
    }

    return {
        min_brightness: vMinB,
        max_brightness: vMaxB,
        min_lux: vMinLux,
        max_lux: vMaxLux,
        smoothing_factor: vSmoothing,
    };
}

// ── K. Label Formatting ──
function formatLabel(mode, brightness, lux) {
    if (mode === 'brightness') {
        return brightness !== null && brightness !== undefined ? `${brightness}%` : '';
    }
    if (mode === 'lux') {
        return lux !== null && lux !== undefined ? `${lux.toFixed(0)} lux` : '';
    }
    // brightness_lux
    const b = brightness !== null && brightness !== undefined ? `${brightness}%` : '--';
    const l = lux !== null && lux !== undefined ? `${lux.toFixed(0)} lux` : '--';
    return `${b} | ${l}`;
}

// ═══════════════════════════════════════════════════════════════════════════
//  TESTS
// ═══════════════════════════════════════════════════════════════════════════

// ── A. Lux-to-Brightness ──
describe('A. Lux-to-Brightness Mapping', () => {
    it('logarithmic: floor at min_lux', () => {
        assert.strictEqual(luxToBrightness(1, 1, 700, 5, 100, 'logarithmic'), 5);
        assert.strictEqual(luxToBrightness(0, 1, 700, 5, 100, 'logarithmic'), 5);
    });

    it('logarithmic: ceiling at max_lux', () => {
        assert.strictEqual(luxToBrightness(700, 1, 700, 5, 100, 'logarithmic'), 100);
        assert.strictEqual(luxToBrightness(1000, 1, 700, 5, 100, 'logarithmic'), 100);
    });

    it('logarithmic: exact RESEARCH.md examples', () => {
        // min-lux=1, max-lux=700, min-brightness=5%, max-brightness=100%
        assert.strictEqual(luxToBrightness(10, 1, 700, 5, 100, 'logarithmic'), 38);
        assert.strictEqual(luxToBrightness(50, 1, 700, 5, 100, 'logarithmic'), 62);
        assert.strictEqual(luxToBrightness(200, 1, 700, 5, 100, 'logarithmic'), 82);
        assert.strictEqual(luxToBrightness(500, 1, 700, 5, 100, 'logarithmic'), 95);
        // User config with min-lux=10 (Weber-Fechner fix: lower brightness at low lux)
        assert.strictEqual(luxToBrightness(50, 10, 700, 10, 100, 'logarithmic'), 44);
        assert.strictEqual(luxToBrightness(100, 10, 700, 10, 100, 'logarithmic'), 59);
    });

    it('logarithmic: user config (min-brightness=1%, max-brightness=100%)', () => {
        assert.strictEqual(luxToBrightness(1, 1, 700, 1, 100, 'logarithmic'), 1);
        assert.strictEqual(luxToBrightness(700, 1, 700, 1, 100, 'logarithmic'), 100);
        // At 1 lux with 1% min, should be 1% (not 32% — the bug we fixed)
        assert.strictEqual(luxToBrightness(1, 1, 700, 1, 100, 'logarithmic'), 1);
    });

    it('logarithmic edge cases', () => {
        assert.strictEqual(luxToBrightness(-5, 1, 700, 5, 100, 'logarithmic'), 5);
        assert.strictEqual(luxToBrightness(NaN, 1, 700, 5, 100, 'logarithmic'), 5);
        assert.strictEqual(luxToBrightness(50, 100, 100, 5, 100, 'logarithmic'), 5); // luxRange <= 0
        assert.strictEqual(luxToBrightness(50, 1, -10, 5, 100, 'logarithmic'), 5); // maxLux <= 0
    });

    it('linear: proportional mapping', () => {
        assert.strictEqual(luxToBrightness(1, 1, 700, 5, 100, 'linear'), 5);
        assert.strictEqual(luxToBrightness(700, 1, 700, 5, 100, 'linear'), 100);
        // Midpoint
        assert.strictEqual(luxToBrightness(350, 1, 700, 5, 100, 'linear'), 52); // ~52.5 rounds to 52 or 53
    });

    it('sigmoidal: center ~0.5, extremes ~0/~1', () => {
        assert.strictEqual(luxToBrightness(1, 1, 700, 5, 100, 'sigmoidal'), 5);
        assert.strictEqual(luxToBrightness(700, 1, 700, 5, 100, 'sigmoidal'), 100);
        // At n=0.5 (lux=350), sigmoid should be near 0.5 → ~52%
        const b = luxToBrightness(350, 1, 700, 5, 100, 'sigmoidal');
        assert.ok(b >= 48 && b <= 55, `sigmoidal midpoint was ${b}%`);
    });
});

// ── B. Smoothing ──
describe('B. Smoothing', () => {
    it('factor=0 → instant jump', () => {
        assert.strictEqual(smoothBrightness(33, 100, 0), 100);
    });

    it('factor=0.95 (MAX) → 5% step, not frozen', () => {
        const result = smoothBrightness(33, 100, 0.95);
        assert.ok(result > 33, `expected brightness to move above 33, got ${result}`);
        assert.ok(Math.abs(result - 36.35) < 0.2, `expected ~36.35, got ${result}`);
    });

    it('factor=1.0 is clamped to MAX=0.95 by smoothBrightness, still moves', () => {
        const result = smoothBrightness(33, 100, 1.0);
        assert.ok(result > 33, `factor=1.0 must not freeze brightness, got ${result}`);
    });

    it('factor=0.7 → 30% step toward target', () => {
        const result = smoothBrightness(33, 100, 0.7);
        assert.ok(Math.abs(result - 53.1) < 0.2, `smoothed value was ${result}`);
    });

    it('multiple polls converge', () => {
        let val = 33;
        for (let i = 0; i < 20; i++) {
            val = smoothBrightness(val, 100, 0.7);
        }
        assert.ok(val > 99, `after 20 polls value was ${val}`);
    });
});

// ── C. Manual Override Detection ──
describe('C. Manual Override Detection', () => {
    it('delta < MIN_APPLY_DELTA (2%) → not override', () => {
        assert.strictEqual(isManualOverride(33, 32, -1, 0, 0), false);
        assert.strictEqual(isManualOverride(33, 34, -1, 0, 0), false);
    });

    it('delta >= 2% → override detected', () => {
        assert.strictEqual(isManualOverride(35, 32, -1, 0, 0), true);
        assert.strictEqual(isManualOverride(30, 32, -1, 0, 0), true);
    });

    it('previousBrightness < 0 → never override', () => {
        assert.strictEqual(isManualOverride(50, -1, -1, 0, 0), false);
    });

    it('currentBrightness === null → never override', () => {
        assert.strictEqual(isManualOverride(null, 50, -1, 0, 0), false);
    });

    it('debounce: same brightness within 5s → suppressed', () => {
        const now = 1000 * 1000000; // 1000 seconds in us
        const adoptedTime = now - 2 * 1000000; // 2s ago (within 5s window)
        assert.strictEqual(isManualOverride(32, 1, 32, adoptedTime, now), false);
    });

    it('debounce: different brightness → fresh override', () => {
        const now = 1000 * 1000000;
        const adoptedTime = now - 2 * 1000000;
        assert.strictEqual(isManualOverride(50, 1, 32, adoptedTime, now), true);
    });

    it('debounce: same brightness after 5s → fresh override', () => {
        const now = 1000 * 1000000;
        const adoptedTime = now - 10 * 1000000; // 10s ago (past 5s window)
        assert.strictEqual(isManualOverride(32, 1, 32, adoptedTime, now), true);
    });
});

// ── D. Dead-Band ──
describe('D. Dead-Band (Lux Change Threshold)', () => {
    it('first poll (lastApplied === -1) → always compute', () => {
        assert.strictEqual(shouldSkipDeadBand(1, UNINITIALIZED_VALUE, 3), false);
    });

    it('lux delta < threshold → skip', () => {
        assert.strictEqual(shouldSkipDeadBand(5, 3, 3), true);
    });

    it('lux delta >= threshold → compute', () => {
        assert.strictEqual(shouldSkipDeadBand(7, 3, 3), false);
    });

    it('threshold = 0 → always compute', () => {
        assert.strictEqual(shouldSkipDeadBand(5, 3, 0), false);
    });
});

// ── E. Brightnessctl Parsing ──
describe('E. Brightnessctl Parsing', () => {
    it('parses % field', () => {
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,132,33%,400'), 33);
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,400,100%,400'), 100);
    });

    it('falls back to raw/max', () => {
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,132,,400'), 33);
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,0,,400'), 1); // clamped to MIN
    });

    it('clamps to [1, 100]', () => {
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,500,125%,400'), 100);
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,0,0%,400'), 1);
    });

    it('malformed → null', () => {
        assert.strictEqual(parseBrightnessctlMachine(''), null);
        assert.strictEqual(parseBrightnessctlMachine('foo'), null);
        assert.strictEqual(parseBrightnessctlMachine('a,b'), null);
    });

    it('missing % but valid raw/max', () => {
        assert.strictEqual(parseBrightnessctlMachine('intel_backlight,backlight,200,unknown,400'), 50);
    });
});

// ── F. Settings Validation ──
describe('F. Settings Validation', () => {
    it('clamps min_brightness to [1, 100]', () => {
        const v = validateSettings(0, 100, 1, 700, 0.7);
        assert.strictEqual(v.min_brightness, 1);
        const v2 = validateSettings(150, 100, 1, 700, 0.7);
        assert.strictEqual(v2.min_brightness, 100);
    });

    it('clamps max_brightness to [min_brightness, 100]', () => {
        const v = validateSettings(50, 30, 1, 700, 0.7);
        assert.strictEqual(v.max_brightness, 50);
    });

    it('enforces min/max lux gap', () => {
        const v = validateSettings(5, 100, 1, 2, 0.7);
        assert.ok(v.max_lux >= v.min_lux + 10, `gap too small: ${v.max_lux} - ${v.min_lux}`);
    });

    it('clamps smoothing to [0, 0.95]', () => {
        const v = validateSettings(5, 100, 1, 700, -0.5);
        assert.strictEqual(v.smoothing_factor, 0);
        const v2 = validateSettings(5, 100, 1, 700, 1.5);
        assert.strictEqual(v2.smoothing_factor, 0.95);
        const v3 = validateSettings(5, 100, 1, 700, 1.0);
        assert.strictEqual(v3.smoothing_factor, 0.95);
    });
});

// ── G. Label Formatting ──
describe('G. Label & Tooltip Formatting', () => {
    it('brightness mode', () => {
        assert.strictEqual(formatLabel('brightness', 32, 1), '32%');
        assert.strictEqual(formatLabel('brightness', null, 1), '');
    });

    it('lux mode', () => {
        assert.strictEqual(formatLabel('lux', 32, 1), '1 lux');
        assert.strictEqual(formatLabel('lux', 32, null), '');
    });

    it('brightness_lux mode', () => {
        assert.strictEqual(formatLabel('brightness_lux', 32, 1), '32% | 1 lux');
        assert.strictEqual(formatLabel('brightness_lux', null, 1), '-- | 1 lux');
        assert.strictEqual(formatLabel('brightness_lux', 32, null), '32% | --');
    });
});

// ── H. Integration-style: Full loop simulation ──
describe('H. Full adaptive loop simulation', () => {
    it('dark room → 1 lux → 1% brightness (logarithmic)', () => {
        const lux = 1;
        const target = luxToBrightness(lux, 1, 700, 1, 100, 'logarithmic');
        assert.strictEqual(target, 1);

        // No smoothing on first poll
        let brightness = target;

        // Manual override detection: previous uninitialized → false
        assert.strictEqual(isManualOverride(1, -1, -1, 0, 0), false);

        // Dead-band: first poll → compute
        assert.strictEqual(shouldSkipDeadBand(lux, UNINITIALIZED_VALUE, 3), false);

        // After applying, label shows 1% | 1 lux
        assert.strictEqual(formatLabel('brightness_lux', brightness, lux), '1% | 1 lux');
    });

    it('simulates external brightness daemon bouncing', () => {
        // Poll 1: applet applies 1%, system reports 1% → no override
        const prev = 1;
        const system = 1;
        assert.strictEqual(isManualOverride(system, prev, -1, 0, 0), false);

        // Poll 2: system snaps to 32% (external daemon)
        const system2 = 32;
        assert.strictEqual(isManualOverride(system2, prev, -1, 0, 0), true); // first time → override

        // Poll 3: system still at 32% (repeated)
        const now = 100 * 1000000;
        const adoptedTime = now - 2 * 1000000; // 2s ago
        assert.strictEqual(isManualOverride(system2, prev, 32, adoptedTime, now), false); // debounced
    });
});

// ── I. Inverse Curve Preview ──
describe('I. Inverse Curve Preview', () => {
    it('linear inverse: 20%, 40%, 60%, 80% with minLux=10, maxLux=700', () => {
        assert.strictEqual(luxForBrightnessLinear(20, 10, 700, 10, 100), 87);
        assert.strictEqual(luxForBrightnessLinear(40, 10, 700, 10, 100), 240);
        assert.strictEqual(luxForBrightnessLinear(60, 10, 700, 10, 100), 393);
        assert.strictEqual(luxForBrightnessLinear(80, 10, 700, 10, 100), 547);
    });

    it('logarithmic inverse: 20%, 40%, 60%, 80% with minLux=10, maxLux=700', () => {
        assert.strictEqual(luxForBrightnessLogarithmic(20, 10, 700, 10, 100), 16);
        assert.strictEqual(luxForBrightnessLogarithmic(40, 10, 700, 10, 100), 41);
        assert.strictEqual(luxForBrightnessLogarithmic(60, 10, 700, 10, 100), 106);
        assert.strictEqual(luxForBrightnessLogarithmic(80, 10, 700, 10, 100), 272);
    });

    it('sigmoidal inverse: 20%, 40%, 60%, 80% with minLux=10, maxLux=700', () => {
        assert.strictEqual(luxForBrightnessSigmoidal(20, 10, 700, 10, 100), 212);
        assert.strictEqual(luxForBrightnessSigmoidal(40, 10, 700, 10, 100), 307);
        assert.strictEqual(luxForBrightnessSigmoidal(60, 10, 700, 10, 100), 370);
        assert.strictEqual(luxForBrightnessSigmoidal(80, 10, 700, 10, 100), 441);
    });

    it('inverse edge cases: invalid ranges return null', () => {
        assert.strictEqual(luxForBrightnessLinear(50, 10, 10, 10, 100), null);
        assert.strictEqual(luxForBrightnessLogarithmic(50, 0, 700, 10, 100), null);
        assert.strictEqual(luxForBrightnessSigmoidal(50, 10, 10, 10, 100), null);
    });

    it('round-trip: forward then inverse returns original lux (±5 linear/log, ±15 sigmoidal)', () => {
        const minLux = 10, maxLux = 700, minB = 10, maxB = 100;
        for (const curve of ['linear', 'logarithmic', 'sigmoidal']) {
            const tol = curve === 'sigmoidal' ? 15 : 5;
            for (const lux of [50, 100, 200, 500]) {
                const b = luxToBrightness(lux, minLux, maxLux, minB, maxB, curve);
                let inv;
                if (curve === 'linear') inv = luxForBrightnessLinear(b, minLux, maxLux, minB, maxB);
                else if (curve === 'logarithmic') inv = luxForBrightnessLogarithmic(b, minLux, maxLux, minB, maxB);
                else inv = luxForBrightnessSigmoidal(b, minLux, maxLux, minB, maxB);
                assert.ok(inv !== null, `${curve} round-trip: lux=${lux} → brightness=${b}% → inv=null`);
                const diff = Math.abs(inv - lux);
                assert.ok(diff <= tol, `${curve} round-trip: lux=${lux} → brightness=${b}% → inv=${inv} (diff=${diff}, tol=${tol})`);
            }
        }
    });
});

console.log('All tests loaded. Running...');
