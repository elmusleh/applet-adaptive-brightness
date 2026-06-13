#!/bin/bash
# Production readiness checks for adaptive-brightness@el-musleh
set -euo pipefail
cd "$(dirname "$0")"
ROOT="files/adaptive-brightness@el-musleh"
FAIL=0

pass() { echo "   ✓ $1"; }
fail() { echo "   ✗ $1"; FAIL=1; }

echo "Production Readiness Test Suite"
echo "================================"
echo ""

echo "1️⃣  Lint and structure..."
if npm run lint --silent 2>&1 | grep -E "[[:space:]]error[[:space:]]" | grep -qv "0 errors"; then
    fail "ESLint reported errors"
else
    pass "ESLint (0 errors)"
fi
./TEST_DEVELOPMENT.sh >/dev/null 2>&1 && pass "TEST_DEVELOPMENT.sh" || fail "TEST_DEVELOPMENT.sh"

echo ""
echo "2️⃣  Cinnamon spice validation..."
if (cd .. && ./validate-spice adaptive-brightness@el-musleh >/dev/null 2>&1); then
    pass "validate-spice"
else
    fail "validate-spice"
fi

echo ""
echo "3️⃣  Settings sync (gschema ↔ settings-schema ↔ applet.js)..."
if python3 - <<'PY'
import json, re, sys
from pathlib import Path

root = Path("files/adaptive-brightness@el-musleh")
schema = json.loads((root / "settings-schema.json").read_text())
gschema = (root / "org.cinnamon.applet.adaptive-brightness@el-musleh.gschema.xml").read_text()
applet = (root / "applet.js").read_text()
meta = json.loads((root / "metadata.json").read_text())

# Keys in gschema
gkeys = set(re.findall(r'name="([^"]+)"', gschema))
gkeys = {k for k in gkeys if not k.startswith("org.")}

# Settings schema keys (exclude UI-only types)
skip_types = {"separator", "header", "label", "button"}
ss_keys = {k for k, v in schema.items() if v.get("type") not in skip_types}

missing_in_ss = gkeys - ss_keys
missing_in_gs = ss_keys - gkeys
if missing_in_ss:
    print(f"   ✗ gschema keys missing from settings-schema: {sorted(missing_in_ss)}")
    sys.exit(1)
if missing_in_gs:
    print(f"   ✗ settings-schema keys missing from gschema: {sorted(missing_in_gs)}")
    sys.exit(1)

# Default parity for numeric/string settings
pairs = [
    ("min-brightness", "min_brightness", 10),
    ("max-brightness", "max_brightness", 100),
    ("min-lux", "min_lux", 10),
    ("max-lux", "max_lux", 700),
    ("poll-interval", "poll_interval", 1000),
    ("smoothing-factor", None, 0.7),
    ("lux-change-threshold", "lux_change_threshold", 3),
    ("log-level", "log_level", "off"),
    ("label-display-mode", "label_display_mode", "brightness"),
    ("response-curve", "response_curve", "logarithmic"),
    ("show-label", "show_label", "live_status"),
]
errors = []
for key, prop, expected in pairs:
    ss_val = schema[key]["default"]
    m = re.search(rf'<key[^>]+name="{key}"[^>]*>.*?<default>([^<]+)</default>', gschema, re.S)
    if not m:
        errors.append(f"missing gschema default for {key}")
        continue
    gs_raw = m.group(1).strip().strip("'")
    if isinstance(expected, float):
        if abs(float(ss_val) - float(gs_raw)) > 0.001:
            errors.append(f"{key}: schema={ss_val} gschema={gs_raw}")
    elif str(ss_val) != gs_raw:
        errors.append(f"{key}: schema={ss_val} gschema={gs_raw}")
    if prop:
        if f"{prop} = " not in applet and f'this.{prop} = ' not in applet:
            errors.append(f"applet.js missing default for {prop}")

# Callback methods exist
for key, val in schema.items():
    cb = val.get("callback")
    if cb and f"{cb}(" not in applet and f"{cb}()" not in applet:
        errors.append(f"callback {cb} for {key} not found in applet.js")

if errors:
    for e in errors:
        print(f"   ✗ {e}")
    sys.exit(1)
print("   ✓ All settings keys and defaults aligned")
PY
then
    pass "Settings three-source sync"
else
    fail "Settings three-source sync"
fi

echo ""
echo "4️⃣  Comprehensive logic unit tests..."
if python3 - <<'PY'
import math, sys

BRIGHTNESS_MIN, BRIGHTNESS_MAX = 1, 100
BRIGHTNESS_AUTO_MIN_APPLY_DELTA = 2
SMOOTHING_MIN, SMOOTHING_MAX = 0, 1
LOG_OFFSET = 1
UNINITIALIZED_VALUE = -1
MANUAL_OVERRIDE_COOLDOWN_US = 5 * 1000000

ZONE = {"DARK_ROOM": "DARK_ROOM", "INDOOR": "INDOOR", "OUTDOOR": "OUTDOOR"}
ZONE_THRESHOLDS = {
    "DARK_ROOM": {"max": 30},
    "INDOOR": {"min": 30, "max": 800},
    "OUTDOOR": {"min": 800},
}
ZONE_PERCENTILE_LOW = 5
ZONE_PERCENTILE_HIGH = 95
ZONE_WINDOW_SIZE = 30
ZONE_MIN_SAMPLES_RATIO = 0.5

errors = []

def assert_eq(actual, expected, msg):
    if actual != expected:
        errors.append(f"{msg}: expected {expected}, got {actual}")

def assert_true(cond, msg):
    if not cond:
        errors.append(f"{msg}: condition failed")

def assert_near(actual, expected, tol, msg):
    if abs(actual - expected) > tol:
        errors.append(f"{msg}: expected ~{expected}, got {actual}")

# ── Helpers ──
def clamp(v, lo, hi):
    return max(lo, min(hi, v))

def percentile(sorted_arr, p):
    if not sorted_arr:
        return 0
    idx = max(0, math.ceil((p / 100) * len(sorted_arr)) - 1)
    return sorted_arr[idx]

# ── Response curves ──
def curve_linear(n, lr, eff_min=None):
    return n

def curve_sigmoidal(n, lr, eff_min=None):
    return 1 / (1 + math.exp(-10 * (n - 0.5)))

def curve_logarithmic(n, lr, eff_min):
    if eff_min > 0:
        k = lr / eff_min
        return math.log(n * k + LOG_OFFSET) / math.log(k + LOG_OFFSET)
    return math.log(n * lr + LOG_OFFSET) / math.log(lr + LOG_OFFSET)

RESPONSE_CURVES = {
    "linear": curve_linear,
    "sigmoidal": curve_sigmoidal,
    "logarithmic": curve_logarithmic,
}

def lux_to_brightness(lux, min_lux, max_lux, min_b, max_b, curve="logarithmic"):
    if not math.isfinite(lux) or lux < 0 or not math.isfinite(max_lux) or max_lux <= 0:
        return min_b
    if lux <= min_lux:
        return min_b
    if lux >= max_lux:
        return max_b
    lr = max_lux - min_lux
    if lr <= 0:
        return min_b
    n = (lux - min_lux) / lr
    fn = RESPONSE_CURVES.get(curve, curve_logarithmic)
    norm = clamp(fn(n, lr, min_lux), 0, 1)
    return clamp(round(min_b + norm * (max_b - min_b)), BRIGHTNESS_MIN, BRIGHTNESS_MAX)

# ── Inverse curve helpers (for preview dialog) ──
def lux_for_brightness_linear(target_b, min_lux, max_lux, min_b, max_b):
    b_range = max_b - min_b
    lr = max_lux - min_lux
    if b_range <= 0 or lr <= 0:
        return None
    norm = (target_b - min_b) / b_range
    return round(min_lux + norm * lr)

def lux_for_brightness_logarithmic(target_b, min_lux, max_lux, min_b, max_b):
    b_range = max_b - min_b
    if b_range <= 0 or min_lux <= 0:
        return None
    norm = (target_b - min_b) / b_range
    return round(min_lux * math.exp(norm * math.log(max_lux / min_lux)))

def lux_for_brightness_sigmoidal(target_b, min_lux, max_lux, min_b, max_b):
    b_range = max_b - min_b
    lr = max_lux - min_lux
    if b_range <= 0 or lr <= 0:
        return None
    norm = (target_b - min_b) / b_range
    if norm <= 0.01 or norm >= 0.99:
        return None
    n = 0.5 - math.log(1 / norm - 1) / 10
    n = clamp(n, 0, 1)
    return round(min_lux + n * lr)

def smooth_brightness(old, target, factor):
    s = clamp(factor, SMOOTHING_MIN, SMOOTHING_MAX)
    return old + (target - old) * (1 - s)

def parse_brightnessctl_machine(stdout):
    parts = stdout.strip().split(',')
    for part in parts:
        if '%' in part:
            pct = int(part.replace('%', ''))
            return clamp(pct, BRIGHTNESS_MIN, BRIGHTNESS_MAX)
    if len(parts) >= 5:
        cur, mx = int(parts[2]), int(parts[4])
        if mx > 0:
            return clamp(round(cur / mx * 100), BRIGHTNESS_MIN, BRIGHTNESS_MAX)
    return None

def is_manual_override(curr, prev, last_adopted, last_time, now):
    if curr is None or prev < 0:
        return False
    delta = abs(curr - prev)
    if delta < BRIGHTNESS_AUTO_MIN_APPLY_DELTA:
        return False
    if last_adopted >= 0 and abs(curr - last_adopted) < BRIGHTNESS_AUTO_MIN_APPLY_DELTA and (now - last_time) < MANUAL_OVERRIDE_COOLDOWN_US * 6:
        return False
    return True

def should_skip_dead_band(lux, last_applied, threshold):
    if last_applied == UNINITIALIZED_VALUE:
        return False
    if threshold <= 0:
        return False
    return abs(lux - last_applied) < threshold

def detect_zone(lux):
    if lux <= ZONE_THRESHOLDS["DARK_ROOM"]["max"]:
        return ZONE["DARK_ROOM"]
    if lux >= ZONE_THRESHOLDS["OUTDOOR"]["min"]:
        return ZONE["OUTDOOR"]
    return ZONE["INDOOR"]

def get_zone_effective_range(zone, global_min, global_max, lux_window):
    if zone == ZONE["DARK_ROOM"]:
        eff_min, eff_max = global_min, min(global_max, ZONE_THRESHOLDS["DARK_ROOM"]["max"])
    elif zone == ZONE["INDOOR"]:
        eff_min, eff_max = max(global_min, ZONE_THRESHOLDS["INDOOR"]["min"]), min(global_max, ZONE_THRESHOLDS["INDOOR"]["max"])
    elif zone == ZONE["OUTDOOR"]:
        eff_min, eff_max = max(global_min, ZONE_THRESHOLDS["OUTDOOR"]["min"]), global_max
    else:
        eff_min, eff_max = global_min, global_max

    if len(lux_window) >= ZONE_WINDOW_SIZE * ZONE_MIN_SAMPLES_RATIO:
        s = sorted(lux_window)
        p_low = percentile(s, ZONE_PERCENTILE_LOW)
        p_high = percentile(s, ZONE_PERCENTILE_HIGH)
        eff_min = max(eff_min, p_low)
        eff_max = min(eff_max, p_high)
    return {"min": eff_min, "max": eff_max}

def adaptive_calibration_sample(lux, min_lux, max_lux, above_count, below_count, peak_lux, min_lux_seen):
    damped_min = max(0, min_lux)
    damped_max = max(100, max_lux)
    new_above = above_count + 1 if lux > damped_max else 0
    new_below = below_count + 1 if lux < damped_min else 0
    new_peak = max(peak_lux, lux) if lux > damped_max else peak_lux
    new_min = min(min_lux_seen, lux) if lux < damped_min else min_lux_seen
    return {"above": new_above, "below": new_below, "peak": new_peak, "min": new_min}

def validate_settings(min_b, max_b, min_lux, max_lux, smoothing):
    v_min_b = clamp(min_b, BRIGHTNESS_MIN, BRIGHTNESS_MAX)
    v_max_b = clamp(max_b, v_min_b, BRIGHTNESS_MAX)
    v_smooth = clamp(smoothing, SMOOTHING_MIN, SMOOTHING_MAX)
    v_min_lux = max(0, min_lux)
    v_max_lux = min(5000, max_lux)
    min_gap = max(10, v_max_lux * 0.05)
    if v_max_lux < v_min_lux + min_gap:
        v_max_lux = v_min_lux + min_gap
    return {"min_b": v_min_b, "max_b": v_max_b, "min_lux": v_min_lux, "max_lux": v_max_lux, "smooth": v_smooth}

def format_label(mode, brightness, lux):
    if mode == "brightness":
        return f"{brightness}%" if brightness is not None else ""
    if mode == "lux":
        return f"{lux:.0f} lux" if lux is not None else ""
    b = f"{brightness}%" if brightness is not None else "--"
    l = f"{lux:.0f} lux" if lux is not None else "--"
    return f"{b} | {l}"

# ═══════════════════════════════════════════════════════════════════════════
#  A. Lux-to-Brightness Mapping
# ═══════════════════════════════════════════════════════════════════════════

# Logarithmic floor/ceiling
assert_eq(lux_to_brightness(1, 1, 700, 5, 100), 5, "A1: log floor")
assert_eq(lux_to_brightness(0, 1, 700, 5, 100), 5, "A2: log below floor")
assert_eq(lux_to_brightness(700, 1, 700, 5, 100), 100, "A3: log ceiling")
assert_eq(lux_to_brightness(1000, 1, 700, 5, 100), 100, "A4: log above ceiling")

# Exact RESEARCH.md examples
assert_eq(lux_to_brightness(10, 1, 700, 5, 100), 38, "A5: log lux=10")
assert_eq(lux_to_brightness(50, 1, 700, 5, 100), 62, "A6: log lux=50")
assert_eq(lux_to_brightness(200, 1, 700, 5, 100), 82, "A7: log lux=200")
assert_eq(lux_to_brightness(500, 1, 700, 5, 100), 95, "A8: log lux=500")

# Weber-Fechner fix: min-lux=10 gives lower brightness at low lux than old hardcoded +1 offset
assert_eq(lux_to_brightness(50, 10, 700, 10, 100), 44, "A8b: log lux=50 min=10")
assert_eq(lux_to_brightness(100, 10, 700, 10, 100), 59, "A8c: log lux=100 min=10")

# User config (1% min)
assert_eq(lux_to_brightness(1, 1, 700, 1, 100), 1, "A9: user config floor")
assert_eq(lux_to_brightness(700, 1, 700, 1, 100), 100, "A10: user config ceiling")

# Edge cases
assert_eq(lux_to_brightness(-5, 1, 700, 5, 100), 5, "A11: negative lux")
assert_eq(lux_to_brightness(float('nan'), 1, 700, 5, 100), 5, "A12: NaN lux")
assert_eq(lux_to_brightness(50, 100, 100, 5, 100), 5, "A13: zero luxRange")
assert_eq(lux_to_brightness(50, 1, -10, 5, 100), 5, "A14: invalid maxLux")

# Linear
assert_eq(lux_to_brightness(1, 1, 700, 5, 100, "linear"), 5, "A15: linear floor")
assert_eq(lux_to_brightness(700, 1, 700, 5, 100, "linear"), 100, "A16: linear ceiling")
assert_near(lux_to_brightness(350, 1, 700, 5, 100, "linear"), 52.5, 1, "A17: linear midpoint")

# Sigmoidal
assert_eq(lux_to_brightness(1, 1, 700, 5, 100, "sigmoidal"), 5, "A18: sigmoid floor")
assert_eq(lux_to_brightness(700, 1, 700, 5, 100, "sigmoidal"), 100, "A19: sigmoid ceiling")
b_mid = lux_to_brightness(350, 1, 700, 5, 100, "sigmoidal")
assert_true(48 <= b_mid <= 55, f"A20: sigmoid midpoint ({b_mid})")

# ═══════════════════════════════════════════════════════════════════════════
#  B. Smoothing
# ═══════════════════════════════════════════════════════════════════════════
assert_near(smooth_brightness(33, 100, 0.0), 100, 0.01, "B1: factor=0 instant")
assert_near(smooth_brightness(33, 100, 1.0), 33, 0.01, "B2: factor=1 frozen")
assert_near(smooth_brightness(33, 100, 0.7), 53.1, 0.2, "B3: factor=0.7 step")

# Convergence
val = 33
for _ in range(20):
    val = smooth_brightness(val, 100, 0.7)
assert_true(val > 99, f"B4: convergence after 20 polls ({val})")

# ═══════════════════════════════════════════════════════════════════════════
#  C. Manual Override Detection
# ═══════════════════════════════════════════════════════════════════════════
assert_eq(is_manual_override(33, 32, -1, 0, 0), False, "C1: delta < 2")
assert_eq(is_manual_override(35, 32, -1, 0, 0), True, "C2: delta >= 2")
assert_eq(is_manual_override(30, 32, -1, 0, 0), True, "C3: delta >= 2 (negative)")
assert_eq(is_manual_override(50, -1, -1, 0, 0), False, "C4: uninitialized prev")
assert_eq(is_manual_override(None, 50, -1, 0, 0), False, "C5: null curr")

# Debounce
now = 1000 * 1000000
adopted_time = now - 10 * 1000000
assert_eq(is_manual_override(32, 1, 32, adopted_time, now), False, "C6: debounce same within 30s")
assert_eq(is_manual_override(50, 1, 32, adopted_time, now), True, "C7: debounce different brightness")
adopted_time_old = now - 35 * 1000000
assert_eq(is_manual_override(32, 1, 32, adopted_time_old, now), True, "C8: debounce expired")

# ═══════════════════════════════════════════════════════════════════════════
#  D. Dead-Band
# ═══════════════════════════════════════════════════════════════════════════
assert_eq(should_skip_dead_band(1, UNINITIALIZED_VALUE, 3), False, "D1: first poll")
assert_eq(should_skip_dead_band(5, 3, 3), True, "D2: delta < threshold")
assert_eq(should_skip_dead_band(7, 3, 3), False, "D3: delta >= threshold")
assert_eq(should_skip_dead_band(5, 3, 0), False, "D4: threshold=0")

# ═══════════════════════════════════════════════════════════════════════════
#  E. Zone Detection
# ═══════════════════════════════════════════════════════════════════════════
assert_eq(detect_zone(10), ZONE["DARK_ROOM"], "E1: dark room")
assert_eq(detect_zone(100), ZONE["INDOOR"], "E2: indoor")
assert_eq(detect_zone(1000), ZONE["OUTDOOR"], "E3: outdoor")
assert_eq(detect_zone(30), ZONE["DARK_ROOM"], "E4: boundary dark")
assert_eq(detect_zone(800), ZONE["OUTDOOR"], "E5: boundary outdoor")

# Effective ranges
r = get_zone_effective_range(ZONE["DARK_ROOM"], 1, 700, [])
assert_eq(r["min"], 1, "E6: dark room min")
assert_eq(r["max"], 30, "E7: dark room max")

r = get_zone_effective_range(ZONE["INDOOR"], 1, 700, [])
assert_eq(r["min"], 30, "E8: indoor min")
assert_eq(r["max"], 700, "E9: indoor max")

r = get_zone_effective_range(ZONE["OUTDOOR"], 1, 700, [])
assert_eq(r["min"], 800, "E10: outdoor min")
assert_eq(r["max"], 700, "E11: outdoor max clamped")

# Percentile window
window = [50 + i * 10 for i in range(30)]  # 50..340
r = get_zone_effective_range(ZONE["INDOOR"], 1, 700, window)
assert_true(r["min"] > 50, f"E12: percentile min ({r['min']})")
assert_true(r["max"] < 700, f"E13: percentile max ({r['max']})")

# ═══════════════════════════════════════════════════════════════════════════
#  F. Adaptive Calibration
# ═══════════════════════════════════════════════════════════════════════════
s = adaptive_calibration_sample(750, 1, 700, 0, 0, 0, float('inf'))
assert_eq(s["above"], 1, "F1: above count")
assert_eq(s["below"], 0, "F2: below count")
assert_eq(s["peak"], 750, "F3: peak lux")

s = adaptive_calibration_sample(0, 1, 700, 0, 0, 0, float('inf'))
assert_eq(s["above"], 0, "F4: above count")
assert_eq(s["below"], 1, "F5: below count")
assert_eq(s["min"], 0, "F6: min lux")

s = adaptive_calibration_sample(350, 1, 700, 5, 3, 800, 0)
assert_eq(s["above"], 0, "F7: in-range resets above")
assert_eq(s["below"], 0, "F8: in-range resets below")
assert_eq(s["peak"], 800, "F9: peak preserved")
assert_eq(s["min"], 0, "F10: min preserved")

# Consecutive above
state = {"above": 0, "below": 0, "peak": 0, "min": float('inf')}
for lux in [750, 800, 900]:
    s = adaptive_calibration_sample(lux, 1, 700, state["above"], state["below"], state["peak"], state["min"])
    state.update(s)
assert_eq(state["above"], 3, "F11: consecutive above")
assert_eq(state["peak"], 900, "F12: peak tracked")

# ═══════════════════════════════════════════════════════════════════════════
#  G. Brightnessctl Parsing
# ═══════════════════════════════════════════════════════════════════════════
assert_eq(parse_brightnessctl_machine("intel_backlight,backlight,132,33%,400"), 33, "G1: parse %")
assert_eq(parse_brightnessctl_machine("intel_backlight,backlight,400,100%,400"), 100, "G2: parse 100%")
assert_eq(parse_brightnessctl_machine("intel_backlight,backlight,132,,400"), 33, "G3: raw/max fallback")
assert_eq(parse_brightnessctl_machine("intel_backlight,backlight,0,,400"), 1, "G4: clamp min")
assert_eq(parse_brightnessctl_machine("intel_backlight,backlight,500,125%,400"), 100, "G5: clamp max")
assert_eq(parse_brightnessctl_machine(""), None, "G6: empty")
assert_eq(parse_brightnessctl_machine("foo"), None, "G7: malformed")
assert_eq(parse_brightnessctl_machine("intel_backlight,backlight,200,unknown,400"), 50, "G8: no % fallback")

# ═══════════════════════════════════════════════════════════════════════════
#  J. Settings Validation
# ═══════════════════════════════════════════════════════════════════════════
v = validate_settings(0, 100, 1, 700, 0.7)
assert_eq(v["min_b"], 1, "J1: min_b clamp low")
v = validate_settings(150, 100, 1, 700, 0.7)
assert_eq(v["min_b"], 100, "J2: min_b clamp high")

v = validate_settings(50, 30, 1, 700, 0.7)
assert_eq(v["max_b"], 50, "J3: max_b clamp to min_b")

v = validate_settings(5, 100, 1, 2, 0.7)
assert_true(v["max_lux"] >= v["min_lux"] + 10, f"J4: gap enforced ({v['max_lux']} - {v['min_lux']})")

v = validate_settings(5, 100, 1, 700, -0.5)
assert_eq(v["smooth"], 0, "J5: smoothing clamp low")
v = validate_settings(5, 100, 1, 700, 1.5)
assert_eq(v["smooth"], 1, "J6: smoothing clamp high")

# ═══════════════════════════════════════════════════════════════════════════
#  K. Label Formatting
# ═══════════════════════════════════════════════════════════════════════════
assert_eq(format_label("brightness", 32, 1), "32%", "K1: brightness mode")
assert_eq(format_label("brightness", None, 1), "", "K2: brightness null")
assert_eq(format_label("lux", 32, 1), "1 lux", "K3: lux mode")
assert_eq(format_label("lux", 32, None), "", "K4: lux null")
assert_eq(format_label("brightness_lux", 32, 1), "32% | 1 lux", "K5: combined")
assert_eq(format_label("brightness_lux", None, 1), "-- | 1 lux", "K6: combined null bright")
assert_eq(format_label("brightness_lux", 32, None), "32% | --", "K7: combined null lux")

# ═══════════════════════════════════════════════════════════════════════════
#  L. Inverse Curve Preview
# ═══════════════════════════════════════════════════════════════════════════
assert_eq(lux_for_brightness_linear(20, 10, 700, 10, 100), 87, "L1: linear 20%")
assert_eq(lux_for_brightness_linear(40, 10, 700, 10, 100), 240, "L2: linear 40%")
assert_eq(lux_for_brightness_linear(60, 10, 700, 10, 100), 393, "L3: linear 60%")
assert_eq(lux_for_brightness_linear(80, 10, 700, 10, 100), 547, "L4: linear 80%")

assert_eq(lux_for_brightness_logarithmic(20, 10, 700, 10, 100), 16, "L5: log 20%")
assert_eq(lux_for_brightness_logarithmic(40, 10, 700, 10, 100), 41, "L6: log 40%")
assert_eq(lux_for_brightness_logarithmic(60, 10, 700, 10, 100), 106, "L7: log 60%")
assert_eq(lux_for_brightness_logarithmic(80, 10, 700, 10, 100), 272, "L8: log 80%")

assert_eq(lux_for_brightness_sigmoidal(20, 10, 700, 10, 100), 212, "L9: sigmoid 20%")
assert_eq(lux_for_brightness_sigmoidal(40, 10, 700, 10, 100), 307, "L10: sigmoid 40%")
assert_eq(lux_for_brightness_sigmoidal(60, 10, 700, 10, 100), 370, "L11: sigmoid 60%")
assert_eq(lux_for_brightness_sigmoidal(80, 10, 700, 10, 100), 441, "L12: sigmoid 80%")

# Edge cases
assert_eq(lux_for_brightness_linear(50, 10, 10, 10, 100), None, "L13: linear invalid range")
assert_eq(lux_for_brightness_logarithmic(50, 0, 700, 10, 100), None, "L14: log minLux=0")
assert_eq(lux_for_brightness_sigmoidal(50, 10, 10, 10, 100), None, "L15: sigmoid invalid range")

# Round-trip: forward then inverse (±5 lux for linear/log, ±15 for sigmoidal)
for curve_name, inv_fn, tol in [
    ("linear", lux_for_brightness_linear, 5),
    ("logarithmic", lux_for_brightness_logarithmic, 5),
    ("sigmoidal", lux_for_brightness_sigmoidal, 15),
]:
    for lux_val in [50, 100, 200, 500]:
        b = lux_to_brightness(lux_val, 10, 700, 10, 100, curve_name)
        inv = inv_fn(b, 10, 700, 10, 100)
        assert_true(inv is not None, f"L16: {curve_name} round-trip lux={lux_val} → b={b}% → inv=None")
        diff = abs(inv - lux_val)
        assert_true(diff <= tol, f"L17: {curve_name} round-trip lux={lux_val} → b={b}% → inv={inv} (diff={diff}, tol={tol})")

# ═══════════════════════════════════════════════════════════════════════════
#  Report
# ═══════════════════════════════════════════════════════════════════════════
if errors:
    for e in errors:
        print(f"   ✗ {e}")
    sys.exit(1)
else:
    print("ok")
PY
then
    pass "Comprehensive logic unit tests"
else
    fail "Comprehensive logic unit tests"
fi

echo ""
echo "5️⃣  Version consistency..."
if python3 - <<'PY'
import json, re
from pathlib import Path
meta = json.loads(Path("files/adaptive-brightness@el-musleh/metadata.json").read_text())
pkg = json.loads(Path("package.json").read_text())
changes = Path("CHANGES.md").read_text()
top = re.search(r"### v([\d.]+)", changes)
cv = top.group(1) if top else "?"
if meta["version"] != pkg["version"]:
    raise SystemExit(f"metadata {meta['version']} != package.json {pkg['version']}")
if meta["version"] != cv:
    raise SystemExit(f"metadata/package {meta['version']} != CHANGES top {cv}")
print("ok")
PY
then
    pass "Version tags"
else
    fail "Version tags"
fi

echo ""
echo "6️⃣  Required assets..."
for f in applet.js icon.png stylesheet.css screenshot.png; do
    if [ -f "$ROOT/$f" ] || [ -f "$f" ]; then pass "$f present"; else fail "$f missing"; fi
done

echo ""
if [ $FAIL -eq 0 ]; then
    echo "✅ Production checks passed (manual Cinnamon QA still recommended)."
    exit 0
else
    echo "❌ Production checks failed — fix issues above before release."
    exit 1
fi
