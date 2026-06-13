const assert = require('assert');
const { loadApplet } = require('./mock_cinnamon');

let applet, ctx;

function setup() {
  ctx = loadApplet();
  ctx.resetState();
}

function createApplet(opts = {}) {
  setup();
  const metadata = { uuid: 'adaptive-brightness@el-musleh', name: 'Adaptive Brightness' };
  const instance = new ctx.AdaptiveBrightnessApplet(metadata, 0, 32, opts.instanceId || 0);
  return instance;
}

// ── A. Constructor & Lifecycle ──
console.log('▶ A. Constructor & Lifecycle');
{
  const a = createApplet();
  assert.strictEqual(a._enabled, true, 'A1: enabled');
  assert.strictEqual(a._sensorAvailable, false, 'A2: sensor not available initially');
  assert.strictEqual(a._previousBrightness, -1, 'A3: previousBrightness uninitialized');
  assert.strictEqual(a.min_brightness, 10, 'A4: default min_brightness');
  assert.strictEqual(a.max_brightness, 100, 'A5: default max_brightness');
  assert.strictEqual(a.response_curve, 'logarithmic', 'A6: default curve');
  assert.strictEqual(a._calibration.phase, 'none', 'A7: no calibration');
  console.log('  ✔ constructor initializes state correctly');
}

// main() returns instance
{
  setup();
  const metadata = { uuid: 'adaptive-brightness@el-musleh' };
  const result = ctx.main(metadata, 0, 32, 0);
  assert.ok(result instanceof ctx.AdaptiveBrightnessApplet, 'A9: main returns instance');
  console.log('  ✔ main() returns applet instance');
}

// on_applet_added_to_panel
{
  const a = createApplet();
  a.on_applet_added_to_panel();
  console.log('  ✔ on_applet_added_to_panel does not throw');
}

// on_applet_removed_from_panel cleans up
{
  const a = createApplet();
  a._loopId = ctx.Mainloop.timeout_add(1000, () => { });
  a._calibration.timerId = ctx.Mainloop.timeout_add(1000, () => { });
  a.on_applet_removed_from_panel();
  assert.strictEqual(a._loopId, null, 'A10: loopId cleared');
  assert.strictEqual(a._calibration.phase, 'none', 'A11: calibration reset');
  console.log('  ✔ on_applet_removed_from_panel cleans up');
}

// ── B. Settings Binding ──
console.log('▶ B. Settings Binding');
{
  const a = createApplet();
  const bindings = ctx.getBindings();
  const boundKeys = bindings.map(b => b.key);
  const expected = ['min-brightness', 'max-brightness', 'smoothing-factor', 'max-lux', 'poll-interval', 'min-lux', 'show-label', 'label-display-mode', 'response-curve', 'lux-change-threshold', 'sensor-path', 'log-level', 'manual-debounce-window'];
  for (const key of expected) {
    assert.ok(boundKeys.includes(key), `B: ${key} bound`);
  }
  console.log('  ✔ all settings keys bound');
}

// ── C. _parse_brightnessctl_machine ──
console.log('▶ C. brightnessctl Parsing');
{
  const a = createApplet();
  assert.strictEqual(a._parse_brightnessctl_machine('intel_backlight,backlight,132,33%,400'), 33, 'C1');
  assert.strictEqual(a._parse_brightnessctl_machine('intel_backlight,backlight,400,100%,400'), 100, 'C2');
  assert.strictEqual(a._parse_brightnessctl_machine('intel_backlight,backlight,132,,400'), 33, 'C3');
  assert.strictEqual(a._parse_brightnessctl_machine('intel_backlight,backlight,0,,400'), 1, 'C4: clamp min');
  assert.strictEqual(a._parse_brightnessctl_machine('intel_backlight,backlight,500,125%,400'), 100, 'C5: clamp max');
  assert.strictEqual(a._parse_brightnessctl_machine(''), null, 'C6: empty');
  assert.strictEqual(a._parse_brightnessctl_machine('foo'), null, 'C7: malformed');
  assert.strictEqual(a._parse_brightnessctl_machine('intel_backlight,backlight,200,unknown,400'), 50, 'C8: no % fallback');
  console.log('  ✔ all parse branches');
}

// ── D. _luxToBrightness ──
console.log('▶ D. Lux-to-Brightness (all curves)');
{
  const a = createApplet();
  // Logarithmic
  assert.strictEqual(a._luxToBrightness(10), 10, 'D1: log floor');
  assert.strictEqual(a._luxToBrightness(700), 100, 'D2: log ceiling');
  assert.ok(Math.abs(a._luxToBrightness(50) - 61) <= 1, 'D3: log lux=50');
  assert.ok(Math.abs(a._luxToBrightness(100) - 72) <= 1, 'D4: log lux=100');

  // Linear
  a.response_curve = 'linear';
  assert.strictEqual(a._luxToBrightness(10), 10, 'D5: linear floor');
  assert.strictEqual(a._luxToBrightness(700), 100, 'D6: linear ceiling');
  assert.ok(Math.abs(a._luxToBrightness(350) - 54) <= 1, 'D7: linear midpoint');

  // Sigmoidal
  a.response_curve = 'sigmoidal';
  assert.strictEqual(a._luxToBrightness(10), 10, 'D8: sigmoid floor');
  assert.strictEqual(a._luxToBrightness(700), 100, 'D9: sigmoid ceiling');
  const mid = a._luxToBrightness(350);
  assert.ok(mid >= 48 && mid <= 55, `D10: sigmoid midpoint ${mid}`);

  // Edge cases
  a.response_curve = 'logarithmic';
  assert.strictEqual(a._luxToBrightness(-5), 10, 'D11: negative lux');
  assert.strictEqual(a._luxToBrightness(NaN), 10, 'D12: NaN lux');
  a.max_lux = 100; a.min_lux = 100;
  assert.strictEqual(a._luxToBrightness(50), 10, 'D13: zero luxRange');
  a.max_lux = -10;
  assert.strictEqual(a._luxToBrightness(50), 10, 'D14: invalid maxLux');

  console.log('  ✔ all curves and edge cases');
}

// ── E. Manual Override ──
console.log('▶ E. Manual Override Detection');
{
  const a = createApplet();
  // Null current
  assert.strictEqual(a._is_manual_brightness_override(null), false, 'E1: null current');
  // Uninitialized previous
  assert.strictEqual(a._is_manual_brightness_override(50), false, 'E2: uninitialized prev');
  // Delta < 2%
  a._previousBrightness = 33;
  assert.strictEqual(a._is_manual_brightness_override(32), false, 'E3: delta < 2');
  // Delta >= 2%
  assert.strictEqual(a._is_manual_brightness_override(35), true, 'E4: delta >= 2');
  assert.strictEqual(a._is_manual_brightness_override(30), true, 'E5: delta >= 2 negative');

  // Debounce (use explicit 5s window so "within" and "expired" cases are deterministic)
  a.manual_debounce_window = 5; // 5s window for this sub-test
  a._previousBrightness = 1;
  a._lastAdoptedManualBrightness = 32;
  a._lastAdoptedManualTime = ctx.GLib.get_monotonic_time() - 3 * 1000000; // 3s ago (within 5s window)
  assert.strictEqual(a._is_manual_brightness_override(32), false, 'E6: debounce same within 5s');
  assert.strictEqual(a._is_manual_brightness_override(50), true, 'E7: debounce different');
  a._lastAdoptedManualTime = ctx.GLib.get_monotonic_time() - 10 * 1000000; // 10s ago (outside 5s window)
  assert.strictEqual(a._is_manual_brightness_override(32), true, 'E8: debounce expired');

  // _adopt_manual_brightness
  a._adopt_manual_brightness(42, 100);
  assert.strictEqual(a._previousBrightness, 42, 'E9: adopted prev');
  assert.strictEqual(a._lastAdoptedManualBrightness, 42, 'E10: adopted brightness stored');
  assert.ok(a._manualOverrideEndTime > ctx.GLib.get_monotonic_time(), 'E11: cooldown set');
  console.log('  ✔ manual override detection and adoption');
}

// ── F. Smoothing & Dead-Band (via _do_loop) ──
console.log('▶ F. Main Loop (_do_loop)');
{
  const a = createApplet();
  a._sensorAvailable = true;
  a._sensorPath = { input: '/mock/sensor' };
  a._readNumber = () => 50; // always 50 lux

  // First poll initializes
  a._do_loop();
  assert.ok(a._brightness !== null, 'F1: brightness initialized');
  assert.strictEqual(a._lastAppliedLux, 50, 'F2: lastAppliedLux set');

  // Second poll with dead-band: same lux (delta=0 < threshold=3), already converged → skip
  const prevAppliedLux = a._lastAppliedLux;
  const prevPreviousBrightness = a._previousBrightness;
  a._do_loop();
  // dead-band convergence path returns early without updating _previousBrightness
  assert.strictEqual(a._previousBrightness, prevPreviousBrightness, 'F3: dead-band skip: no apply call');

  // Change sensor to exceed dead-band
  a._readNumber = () => 100;
  a._do_loop();
  assert.notStrictEqual(a._lastAppliedLux, 50, 'F4: dead-band exceeded, recomputed');

  // Manual override detection
  a._previousBrightness = Math.round(a._brightness);
  a._readNumber = () => 200;
  a._read_current_brightness = () => a._previousBrightness + 10; // 10% higher
  a._do_loop();
  assert.ok(a._manualOverrideEndTime > 0, 'F5: override detected');

  // Cooldown active
  const cooldownEnd = a._manualOverrideEndTime;
  a._read_current_brightness = () => a._previousBrightness + 10;
  a._do_loop();
  assert.strictEqual(a._manualOverrideEndTime, cooldownEnd, 'F6: cooldown preserved');

  // Cooldown expiry → reset
  ctx.advanceTime(6 * 1000000); // past 5s cooldown
  a._read_current_brightness = () => a._previousBrightness; // match
  a._lastAppliedLux = -1; // force recompute
  a._do_loop();
  assert.strictEqual(a._manualOverrideEndTime, 0, 'F7: cooldown expired');

  // Re-entrancy guard
  a._isRunning = true;
  a._do_loop();
  // Should skip but still exist
  console.log('  ✔ _do_loop: init, dead-band, override, cooldown, expiry');
}

// ── G. Brightness Application ──
console.log('▶ G. Brightness Application');
{
  const a = createApplet();
  // Direct success
  ctx.setSubprocessSuccess(true);
  a._apply_brightness(50);
  assert.strictEqual(ctx.getNotifications().length, 0, 'G1: no notification on success');

  // Direct fails, falls back to sudo
  ctx.setSubprocessThenFail();
  a._brightnessctlDirectFailed = false;
  a._apply_brightness(60);
  assert.strictEqual(a._brightnessctlDirectFailed, true, 'G2: direct failed flag set');

  // Sudo fails → notification
  ctx.setSubprocessSuccess(false);
  a._brightnessctlDirectFailed = true;
  a._apply_brightness(70);
  const notes = ctx.getNotifications();
  assert.ok(notes.some(n => n.msg.includes('brightnessctl')), 'G3: failure notification');

  // Clamp
  a._apply_brightness(150);
  // Should not throw
  console.log('  ✔ brightness apply, fallback, failure notification, clamp');
}

// ── H. Sensor Discovery ──
console.log('▶ H. Sensor Discovery');
{
  const a = createApplet();
  // Empty user path
  assert.strictEqual(a._validate_sensor_path(''), false, 'H1: empty path');
  // Invalid prefix
  assert.strictEqual(a._validate_sensor_path('/foo/bar'), false, 'H2: invalid prefix');
  // Valid prefix
  assert.strictEqual(a._validate_sensor_path('/sys/bus/iio/devices/iio:device0'), '/sys/bus/iio/devices/iio:device0', 'H3: valid path');

  // Auto-discovery via _locate_sensor
  ctx.setDir('/sys/bus/iio/devices', ['iio:device0']);
  ctx.setFile('/sys/bus/iio/devices/iio:device0/in_illuminance_raw', '1000');
  ctx.setFile('/sys/bus/iio/devices/iio:device0/in_illuminance_scale', '1');
  a._sensorPath = null;
  a._locate_sensor();
  assert.strictEqual(a._sensorAvailable, true, 'H4: auto-discovered');
  assert.ok(a._sensorPath && a._sensorPath.raw, 'H5: path object set');
  console.log('  ✔ sensor path validation and auto-discovery');
}

// ── I. Calibration ──
console.log('▶ I. Calibration');
{
  const a = createApplet();
  a._sensorAvailable = true;
  a._sensorPath = { input: '/mock/sensor' };
  a._readNumber = () => 5;

  a._start_dark_calibration();
  assert.strictEqual(a._calibration.phase, 'dark', 'I1: phase dark');
  assert.strictEqual(a._calibration.normalLoopPaused, true, 'I2: loop paused');

  // Simulate 50 calibration samples
  for (let i = 0; i < 50; i++) {
    a._cal_poll_sample();
  }
  // Finish
  a._finish_dark_calibration();
  assert.strictEqual(a._calibration.phase, 'none', 'I3: phase reset');
  assert.strictEqual(a._calibration.normalLoopPaused, false, 'I4: loop resumed');

  // Too few samples abort
  a._start_dark_calibration();
  a._calibration.darkSamples = [1, 2]; // too few
  a._finish_dark_calibration();
  assert.ok(ctx.getNotifications().some(n => n.msg.includes('too few')), 'I5: too few abort');

  console.log('  ✔ dark calibration flow and abort');
}

// ── J. Settings Validation ──
console.log('▶ J. Settings Validation');
{
  const a = createApplet();
  a.min_brightness = -5;
  a.max_brightness = 150;
  a.min_lux = 1;
  a.max_lux = 5; // gap too small
  a.smoothing_factor = -0.5;
  a._clamp_settings();
  assert.strictEqual(a.min_brightness, 1, 'J1: min clamped');
  assert.strictEqual(a.max_brightness, 100, 'J2: max clamped');
  assert.ok(a.smoothing_factor >= 0, 'J3: smoothing clamped');
  assert.ok(a.max_lux > a.min_lux, 'J4: lux gap enforced');
  console.log('  ✔ settings clamping');
}

// ── K. Logger ──
console.log('▶ K. Logger');
{
  const logger = new ctx.ABLogger('/tmp/test-logs', 'debug');
  logger.debug('test debug');
  logger.info('test info');
  logger.error('test error');
  // off level
  const off = new ctx.ABLogger('/tmp/test-logs', 'off');
  off.debug('should not log');
  off.info('should not log');
  console.log('  ✔ logger levels');
}

// ── L. Bright Calibration ──
console.log('▶ L. Bright Calibration');
{
  const a = createApplet();
  a._sensorAvailable = true;
  a._sensorPath = { input: '/mock/sensor' };
  a._readNumber = () => 500;

  a._start_bright_calibration();
  assert.strictEqual(a._calibration.phase, 'bright', 'L1: phase bright');
  // Simulate 50 bright samples
  for (let i = 0; i < 50; i++) a._cal_poll_sample();
  a._finish_bright_calibration();
  assert.strictEqual(a._calibration.phase, 'none', 'L2: phase reset');
  assert.strictEqual(a._calibration.normalLoopPaused, false, 'L3: loop resumed');
  console.log('  ✔ bright calibration flow');
}

// ── M. _readNumber ──
console.log('▶ M. _readNumber');
{
  const a = createApplet();
  assert.strictEqual(a._readNumber(null), null, 'M1: null path');
  ctx.setFile('/mock/value', '42');
  assert.strictEqual(a._readNumber('/mock/value'), 42, 'M2: reads integer');
  ctx.setFile('/mock/float', '3.14');
  assert.strictEqual(a._readNumber('/mock/float'), 3.14, 'M3: reads float');
  assert.strictEqual(a._readNumber('/nonexistent'), null, 'M4: missing file');
  ctx.setFile('/mock/nan', 'not_a_number');
  assert.strictEqual(a._readNumber('/mock/nan'), null, 'M5: NaN');
  console.log('  ✔ _readNumber all branches');
}

// ── N. _find_backlight_path / sysfs fallback ──
console.log('▶ N. Backlight Path');
{
  const a = createApplet();
  ctx.setDir('/sys/class/backlight', ['intel_backlight']);
  ctx.setFile('/sys/class/backlight/intel_backlight/brightness', '50');
  ctx.setFile('/sys/class/backlight/intel_backlight/max_brightness', '100');
  const bp = a._find_backlight_path();
  assert.ok(bp, 'N1: backlight path found');
  console.log('  ✔ backlight path discovery');
}

// ── O. Settings Callbacks ──
console.log('▶ O. Settings Callbacks');
{
  const a = createApplet();
  a.min_lux = 50;
  a._on_min_lux_changed();
  // Should not throw; triggers clamp
  a.max_lux = 200;
  a._on_max_lux_changed();
  // Should not throw
  a.log_level = 'info';
  a._on_log_level_changed();
  assert.strictEqual(a._logger._level, 1, 'O1: log level updated to info');
  console.log('  ✔ settings callbacks');
}

// ── P. _do_loop Error Handling ──
console.log('▶ P. _do_loop Error Handling');
{
  const a = createApplet();
  a._sensorAvailable = true;
  a._sensorPath = { input: '/mock/sensor' };
  a._readNumber = () => { throw new Error('sensor error'); };
  a._errorCount = 0;
  a._do_loop();
  assert.strictEqual(a._errorCount, 1, 'P1: error counted');
  // 5 errors → auto-disable
  a._errorCount = 5;
  a._do_loop();
  assert.strictEqual(a._enabled, false, 'P2: auto-disabled after 5 errors');
  console.log('  ✔ error handling and auto-disable');
}

// ── Q. _format_lux / _has_valid_lux ──
console.log('▶ Q. Formatting');
{
  const a = createApplet();
  assert.strictEqual(a._format_lux(1), '1 lux', 'Q1: single lux');
  assert.strictEqual(a._format_lux(1000), '1000 lux', 'Q2: thousand lux');
  assert.strictEqual(a._has_valid_lux(null), false, 'Q3: null invalid');
  assert.strictEqual(a._has_valid_lux(50), true, 'Q4: valid lux');
  assert.strictEqual(a._has_valid_lux(-1), false, 'Q5: negative invalid');
  console.log('  ✔ lux formatting and validation');
}

// ── R. _apply_settings_effects ──
console.log('▶ R. Apply Settings Effects');
{
  const a = createApplet();
  a._sensorAvailable = true;
  a._sensorPath = { input: '/mock/sensor' };
  a._readNumber = () => 100;
  a._do_loop();
  a.min_brightness = 50;
  a._apply_settings_effects();
  assert.strictEqual(a._lastAppliedLux, -1, 'R1: dead-band reset after settings change');
  console.log('  ✔ settings effects applied');
}

// ── S. _update_tooltip ──
console.log('▶ S. Tooltip Update');
{
  const a = createApplet();
  a._update_tooltip();
  // Should not throw
  a._sensorAvailable = true;
  a._lastLux = 100;
  a._update_tooltip();
  console.log('  ✔ tooltip update');
}

// ── T. _notify_brightness_failure_once ──
console.log('▶ T. Brightness Failure Notification');
{
  const a = createApplet();
  a._brightnessFailureNotified = false;
  a._notify_brightness_failure_once(new Error('test'));
  assert.strictEqual(ctx.getNotifications().length, 1, 'T1: notification shown');
  a._notify_brightness_failure_once(new Error('test2'));
  assert.strictEqual(ctx.getNotifications().length, 1, 'T2: deduplicated');
  console.log('  ✔ failure notification deduplication');
}

// ── U. Median Filter + Snap-to-Extremes Regression ──
console.log('▶ U. Median Filter Low-LUX Noise');
{
  const a = createApplet();
  a._sensorAvailable = true;
  a._sensorPath = { input: '/mock/sensor' };

  // Simulate noisy sensor: flickers 1→2→1→3→1, then stabilises at 1
  const readings = [1, 2, 1, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  let idx = 0;
  a._readNumber = () => readings[idx++ % readings.length];
  a._read_current_brightness = () => a._previousBrightness >= 0 ? a._previousBrightness : 5;

  // Run enough polls for the median window to fill with stable 1s
  for (let i = 0; i < 12; i++) {
    a._do_loop();
  }
  // Once window is saturated with 1s, median = 1, target = 10%
  // Snap-to-extremes keeps brightness locked at the floor
  assert.strictEqual(Math.round(a._brightness), 10, 'U1: median filter + snap-to-extremes at floor');

  // Continue polling stable 1s — should stay at 10%
  for (let i = 0; i < 5; i++) {
    a._do_loop();
  }
  assert.strictEqual(Math.round(a._brightness), 10, 'U2: remains at floor despite prior noise');

  // Verify median window state
  assert.strictEqual(a._rawLuxWindow.length, 9, 'U3: window size capped at RAW_LUX_WINDOW_SIZE');
  console.log('  ✔ median filter + snap-to-extremes stabilises low-lux noise');
}

// ── Summary ──
console.log('');
console.log('✅ All applet method tests passed.');
