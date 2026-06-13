#!/bin/bash
# CLI test suite for adaptive-brightness-cli
# Tests commands that do NOT require the Cinnamon applet to be installed.
# (help, sensor, brightness get/set, validation errors)

set -uo pipefail
cd "$(dirname "$0")/.."

CLI="./adaptive-brightness-cli"
PASS=0
FAIL=0

pass() { echo "   ✓ $1"; ((PASS++)); }
fail() { echo "   ✗ $1"; ((FAIL++)); }
skip() { echo "   ⊘ $1 (schema not loaded)"; }

# Check if gsettings schema is available (system-wide or local compiled)
SCHEMA_AVAILABLE=false
if gsettings list-schemas 2>/dev/null | grep -qx "org.cinnamon.applet.adaptive-brightness@el-musleh"; then
    SCHEMA_AVAILABLE=true
elif [[ -f "files/adaptive-brightness@el-musleh/gschemas.compiled" ]]; then
    export GSETTINGS_SCHEMA_DIR="files/adaptive-brightness@el-musleh"
    SCHEMA_AVAILABLE=true
fi

echo "🖥️  CLI Test Suite"
echo "=================="
echo ""

# ── help ──
echo "1️⃣  help command..."
if $CLI help 2>&1 | grep -q "Usage:"; then
    pass "help prints usage"
else
    fail "help missing usage header"
fi

if $CLI --help 2>&1 | grep -q "Usage:"; then
    pass "--help flag works"
else
    fail "--help flag missing usage"
fi

# ── sensor ──
echo ""
echo "2️⃣  sensor command..."
SENSOR_OUT=$($CLI sensor 2>&1)
if [[ "$SENSOR_OUT" == *"lux"* ]]; then
    pass "sensor returns lux value"
else
    fail "sensor output missing 'lux': $SENSOR_OUT"
fi

# ── brightness get ──
echo ""
echo "3️⃣  brightness get..."
BRIGHT_OUT=$($CLI brightness get 2>&1)
if [[ "$BRIGHT_OUT" == *"%"* ]]; then
    pass "brightness get returns percentage"
else
    fail "brightness get missing %: $BRIGHT_OUT"
fi

# ── brightness set ──
echo ""
echo "4️⃣  brightness set..."
ORIG=$($CLI brightness get 2>&1 | tr -d '%')
$CLI brightness set 75 >/dev/null 2>&1
READ=$($CLI brightness get 2>&1 | tr -d '%')
if [[ "$READ" -eq 75 ]]; then
    pass "brightness set 75 → get 75%"
else
    fail "brightness set 75 → get ${READ}%"
fi
# Restore
$CLI brightness set "$ORIG" >/dev/null 2>&1
RESTORED=$($CLI brightness get 2>&1 | tr -d '%')
if [[ "$RESTORED" -eq "$ORIG" ]]; then
    pass "brightness restored to original"
else
    fail "brightness restore failed: expected ${ORIG}%, got ${RESTORED}%"
fi

# ── validation errors ──
echo ""
echo "5️⃣  validation errors..."

# Invalid response-curve
OUT=$($CLI set response-curve foo 2>&1)
if echo "$OUT" | grep -q "response-curve must be one of"; then
    pass "invalid response-curve rejected"
else
    fail "invalid response-curve accepted (output: $OUT)"
fi

# Invalid min-brightness range
OUT=$($CLI set min-brightness 150 2>&1)
if echo "$OUT" | grep -q "min-brightness must be an integer between"; then
    pass "min-brightness 150 rejected"
else
    fail "min-brightness 150 accepted (output: $OUT)"
fi

# Invalid log-level
OUT=$($CLI set log-level verbose 2>&1)
if echo "$OUT" | grep -q "log-level must be one of"; then
    pass "invalid log-level rejected"
else
    fail "invalid log-level accepted (output: $OUT)"
fi

# Invalid show-label
OUT=$($CLI set show-label hidden 2>&1)
if echo "$OUT" | grep -q "show-label must be one of"; then
    pass "invalid show-label rejected"
else
    fail "invalid show-label accepted (output: $OUT)"
fi

# ── status ──
echo ""
echo "6️⃣  status command..."
STATUS_OUT=$($CLI status 2>&1)
if [[ "$STATUS_OUT" == *"Brightness:"* && "$STATUS_OUT" == *"Sensor:"* ]]; then
    pass "status shows brightness and sensor"
else
    fail "status missing hardware sections"
fi
if [[ "$SCHEMA_AVAILABLE" == true ]]; then
    if [[ "$STATUS_OUT" == *"min-brightness:"* && "$STATUS_OUT" == *"max-brightness:"* ]]; then
        pass "status shows all brightness settings"
    else
        fail "status missing brightness settings"
    fi
    if [[ "$STATUS_OUT" == *"show-label:"* && "$STATUS_OUT" == *"label-display-mode:"* ]]; then
        pass "status shows all panel display settings"
    else
        fail "status missing panel display settings"
    fi
else
    skip "status shows all brightness settings"
    skip "status shows all panel display settings"
fi

# ── set validation for remaining keys ──
echo ""
echo "7️⃣  remaining set validations..."

OUT=$($CLI set smoothing-factor 1.5 2>&1)
if echo "$OUT" | grep -q "smoothing-factor must be a number between"; then
    pass "smoothing-factor 1.5 rejected"
else
    fail "smoothing-factor 1.5 accepted (output: $OUT)"
fi

OUT=$($CLI set poll-interval 50 2>&1)
if echo "$OUT" | grep -q "poll-interval must be an integer between"; then
    pass "poll-interval 50 rejected"
else
    fail "poll-interval 50 accepted (output: $OUT)"
fi

OUT=$($CLI set lux-change-threshold 60 2>&1)
if echo "$OUT" | grep -q "lux-change-threshold must be an integer between"; then
    pass "lux-change-threshold 60 rejected"
else
    fail "lux-change-threshold 60 accepted (output: $OUT)"
fi

# ── reset ──
echo ""
echo "8️⃣  reset command..."
if [[ "$SCHEMA_AVAILABLE" == true ]]; then
    # Save current min-brightness, then reset and verify it returns to default (10)
    ORIG_MIN=$($CLI get min-brightness 2>&1 | tr -d "'")
    $CLI set min-brightness 20 >/dev/null 2>&1
    $CLI reset >/dev/null 2>&1
    RESET_MIN=$($CLI get min-brightness 2>&1 | tr -d "'")
    if [[ "$RESET_MIN" -eq 10 ]]; then
        pass "reset restores min-brightness to default"
    else
        fail "reset left min-brightness at ${RESET_MIN} (expected 10)"
    fi
else
    skip "reset restores min-brightness to default"
fi

# ── Summary ──
echo ""
echo "=================="
echo "CLI Results: $PASS passed, $FAIL failed"
if [[ $FAIL -eq 0 ]]; then
    echo "✅ All CLI tests passed."
    exit 0
else
    echo "❌ Some CLI tests failed."
    exit 1
fi
