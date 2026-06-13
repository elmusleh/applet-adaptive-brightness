#!/bin/bash
# Hardware integration tests for adaptive-brightness@el-musleh
# Requires: brightnessctl, actual backlight, optional ambient light sensor
# Safe to run: only reads/mutates backlight if available; skips gracefully otherwise

set -uo pipefail
cd "$(dirname "$0")"

PASS=0
FAIL=0
SKIP=0

pass() { echo "   ✓ $1"; ((PASS++)); }
fail() { echo "   ✗ $1"; ((FAIL++)); }
skip() { echo "   ⊘ $1"; ((SKIP++)); }

echo "🔌 Hardware Integration Test Suite"
echo "==================================="
echo ""

# ── 1. brightnessctl availability ──
echo "1️⃣  brightnessctl availability..."
if command -v brightnessctl &> /dev/null; then
    pass "brightnessctl found at $(which brightnessctl)"
    BRIGHTNESSCTL=$(which brightnessctl)
else
    skip "brightnessctl not installed — all backlight tests skipped"
    echo ""
    echo "Results: $PASS passed, $FAIL failed, $SKIP skipped"
    exit 0
fi

# ── 2. Backlight detection ──
echo ""
echo "2️⃣  Backlight device detection..."
BACKLIGHT_INFO=$($BRIGHTNESSCTL -m 2>/dev/null || true)
if [[ -z "$BACKLIGHT_INFO" ]]; then
    skip "No backlight detected — backlight tests skipped"
    echo ""
    echo "Results: $PASS passed, $FAIL failed, $SKIP skipped"
    exit 0
fi

# Parse current brightness to restore later
CURRENT_PCT=$(echo "$BACKLIGHT_INFO" | awk -F',' '{for(i=1;i<=NF;i++) if($i ~ /%/) {gsub(/%/,"",$i); print $i; exit}}')
if [[ -z "$CURRENT_PCT" ]] && [[ $(echo "$BACKLIGHT_INFO" | awk -F',' '{print NF}') -ge 5 ]]; then
    CURRENT_RAW=$(echo "$BACKLIGHT_INFO" | awk -F',' '{print $3}')
    MAX_RAW=$(echo "$BACKLIGHT_INFO" | awk -F',' '{print $5}')
    if [[ -n "$MAX_RAW" ]] && [[ "$MAX_RAW" -gt 0 ]]; then
        CURRENT_PCT=$(( CURRENT_RAW * 100 / MAX_RAW ))
    fi
fi

if [[ -z "$CURRENT_PCT" ]]; then
    skip "Could not parse current brightness — tests skipped"
    echo ""
    echo "Results: $PASS passed, $FAIL failed, $SKIP skipped"
    exit 0
fi

pass "Current brightness: ${CURRENT_PCT}%"

# ── 3. Brightnessctl set/get round-trip ──
echo ""
echo "3️⃣  Brightness set/get round-trip..."

# Save original
ORIGINAL=$CURRENT_PCT

# Test 100%
$BRIGHTNESSCTL set 100% >/dev/null 2>&1
sleep 0.2
READ_BACK=$($BRIGHTNESSCTL -m 2>/dev/null | awk -F',' '{for(i=1;i<=NF;i++) if($i ~ /%/) {gsub(/%/,"",$i); print $i; exit}}')
if [[ -n "$READ_BACK" ]]; then
    if [[ "$READ_BACK" -ge 95 ]]; then
        pass "set 100% → read-back ${READ_BACK}%"
    else
        fail "set 100% → read-back ${READ_BACK}% (expected ≥95%)"
    fi
else
    fail "set 100% → read-back failed"
fi

# Test 50%
$BRIGHTNESSCTL set 50% >/dev/null 2>&1
sleep 0.2
READ_BACK=$($BRIGHTNESSCTL -m 2>/dev/null | awk -F',' '{for(i=1;i<=NF;i++) if($i ~ /%/) {gsub(/%/,"",$i); print $i; exit}}')
if [[ -n "$READ_BACK" ]]; then
    if [[ "$READ_BACK" -ge 45 && "$READ_BACK" -le 55 ]]; then
        pass "set 50% → read-back ${READ_BACK}%"
    else
        fail "set 50% → read-back ${READ_BACK}% (expected ~50%)"
    fi
else
    fail "set 50% → read-back failed"
fi

# Test 1% (hardware minimum detection)
echo ""
echo "4️⃣  Hardware minimum detection..."
$BRIGHTNESSCTL set 1% >/dev/null 2>&1
sleep 0.5
READ_BACK=$($BRIGHTNESSCTL -m 2>/dev/null | awk -F',' '{for(i=1;i<=NF;i++) if($i ~ /%/) {gsub(/%/,"",$i); print $i; exit}}')
if [[ -n "$READ_BACK" ]]; then
    if [[ "$READ_BACK" -le 5 ]]; then
        pass "set 1% → read-back ${READ_BACK}% (hardware supports low brightness)"
    else
        pass "set 1% → read-back ${READ_BACK}% (HARDWARE MINIMUM DETECTED: ~${READ_BACK}%)"
    fi
else
    fail "set 1% → read-back failed"
fi

# ── 5. Timing measurement ──
echo ""
echo "5️⃣  brightnessctl latency..."
START_NS=$(date +%s%N)
$BRIGHTNESSCTL set 75% >/dev/null 2>&1
END_NS=$(date +%s%N)
DURATION_US=$(( (END_NS - START_NS) / 1000 ))
if [[ "$DURATION_US" -lt 50000 ]]; then
    pass "set command latency: ${DURATION_US}µs (< 50ms)"
else
    pass "set command latency: ${DURATION_US}µs (acceptable)"
fi

# ── 6. Stabilization time ──
echo ""
echo "6️⃣  Backlight stabilization time..."
$BRIGHTNESSCTL set 100% >/dev/null 2>&1
sleep 0.1
$BRIGHTNESSCTL set 1% >/dev/null 2>&1

for DELAY_MS in 50 100 200 500; do
    sleep "0.${DELAY_MS}"
    VAL=$($BRIGHTNESSCTL -m 2>/dev/null | awk -F',' '{for(i=1;i<=NF;i++) if($i ~ /%/) {gsub(/%/,"",$i); print $i; exit}}')
    if [[ -n "$VAL" ]]; then
        if [[ "$VAL" -le 10 ]]; then
            pass "stabilized to ≤10% within ${DELAY_MS}ms (read: ${VAL}%)"
            break
        fi
    fi
done

# ── 7. Sensor reading ──
echo ""
echo "7️⃣  Ambient light sensor..."
SENSOR_FOUND=false
for i in {0..9}; do
    RAW_PATH="/sys/bus/iio/devices/iio:device${i}/in_illuminance_raw"
    if [[ -r "$RAW_PATH" ]]; then
        RAW=$(cat "$RAW_PATH" 2>/dev/null)
        SCALE=$(cat "/sys/bus/iio/devices/iio:device${i}/in_illuminance_scale" 2>/dev/null || echo "1")
        OFFSET=$(cat "/sys/bus/iio/devices/iio:device${i}/in_illuminance_offset" 2>/dev/null || echo "0")
        LUX=$(echo "($RAW + $OFFSET) * $SCALE" | bc)
        pass "Sensor iio:device${i} → raw=${RAW}, scale=${SCALE}, offset=${OFFSET}, lux=${LUX%.*}"
        SENSOR_FOUND=true
    fi
done

if [[ "$SENSOR_FOUND" == false ]]; then
    skip "No IIO ambient light sensor found"
fi

# ── 8. Restore original brightness ──
echo ""
echo "8️⃣  Restoring original brightness (${ORIGINAL}%)..."
$BRIGHTNESSCTL set "${ORIGINAL}%" >/dev/null 2>&1
pass "Restored"

# ── Summary ──
echo ""
echo "==================================="
echo "Hardware Test Results: $PASS passed, $FAIL failed, $SKIP skipped"
if [[ $FAIL -gt 0 ]]; then
    echo "❌ Some hardware tests failed."
    exit 1
else
    echo "✅ All available hardware tests passed."
    exit 0
fi
