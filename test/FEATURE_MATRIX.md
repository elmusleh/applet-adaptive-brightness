# Feature Coverage Matrix

Every user-facing feature and internal behavior of adaptive-brightness@el-musleh, mapped to the test layers that verify it.

| Feature | `test_algorithms.js` | `test_applet.js` | `TEST_HARDWARE.sh` | `test_cli.sh` | `TEST_PRODUCTION.sh` |
|---------|:---:|:---:|:---:|:---:|:---:|
| **Lux-to-Brightness Mapping** |||||
| Logarithmic curve | ✓ | ✓ | | | ✓ |
| Linear curve | ✓ | ✓ | | | ✓ |
| Sigmoidal curve | ✓ | ✓ | | | ✓ |
| Floor/ceiling clamping | ✓ | ✓ | | | ✓ |
| Invalid lux (NaN, negative) | ✓ | ✓ | | | |
| **Smoothing** |||||
| Factor = 0 (instant) | ✓ | | | | ✓ |
| Factor = 1 (frozen) | ✓ | | | | ✓ |
| Convergence over multiple polls | ✓ | | | | ✓ |
| **Manual Override** |||||
| Delta < 2% → no override | ✓ | ✓ | | | ✓ |
| Delta >= 2% → override detected | ✓ | ✓ | | | ✓ |
| Debounce same brightness within 30s | ✓ | ✓ | | | ✓ |
| Debounce different brightness | ✓ | ✓ | | | ✓ |
| Debounce expired after 30s | ✓ | ✓ | | | ✓ |
| Cooldown adoption | | ✓ | | | |
| **Dead-Band** |||||
| First poll always computes | ✓ | ✓ | | | ✓ |
| Delta < threshold → skip | ✓ | ✓ | | | ✓ |
| Delta >= threshold → compute | ✓ | ✓ | | | ✓ |
| Threshold = 0 → always compute | ✓ | ✓ | | | ✓ |
| **Calibration** |||||
| Dark calibration start/pause | | ✓ | | | |
| Dark calibration finish | | ✓ | | | |
| Dark calibration abort (too few) | | ✓ | | | |
| Dark calibration abort (noise floor) | | ✓ | | | |
| Bright calibration start/pause | | ✓ | | | |
| Bright calibration finish | | ✓ | | | |
| High-frequency sampling (200ms) | | ✓ | | | |
| **Sensor Discovery** |||||
| Auto-discovery (IIO devices) | | ✓ | ✓ | ✓ | |
| User path override | | ✓ | | ✓ | |
| Path validation (prefix, chars) | | ✓ | | | |
| Raw+scale reading | | ✓ | ✓ | | |
| Direct input reading | | ✓ | | | |
| Sensor retry & rediscovery | | ✓ | | | |
| **Brightness Reading** |||||
| brightnessctl -m parsing | ✓ | ✓ | | | ✓ |
| % field extraction | ✓ | ✓ | | | ✓ |
| raw/max fallback | ✓ | ✓ | | | ✓ |
| Clamp to [1, 100] | ✓ | ✓ | | | ✓ |
| Sysfs backlight fallback | | ✓ | ✓ | | |
| **Brightness Application** |||||
| brightnessctl direct set | | ✓ | ✓ | ✓ | ✓ |
| brightnessctl sudo fallback | | ✓ | | | |
| Failure notification (once) | | ✓ | | | |
| Clamp to [1, 100] | | ✓ | | | |
| **Settings & Validation** |||||
| All 14 keys bound | | ✓ | | | ✓ |
| min_brightness clamp [1, 100] | ✓ | ✓ | | | ✓ |
| max_brightness clamp [min, 100] | ✓ | ✓ | | | ✓ |
| smoothing_factor clamp [0, 1] | ✓ | ✓ | | | ✓ |
| min/max lux gap enforcement | ✓ | ✓ | | | ✓ |
| poll_interval clamp [100, 60000] | | ✓ | | | ✓ |
| lux_change_threshold clamp [0, 50] | | ✓ | | | ✓ |
| log_level validation | | ✓ | | | |
| response_curve validation | | ✓ | | | |
| show_label validation | | ✓ | | | |
| Settings callbacks triggered | | ✓ | | | |
| **UI / Panel** |||||
| Label formatting (brightness) | ✓ | | | | ✓ |
| Label formatting (lux) | ✓ | | | | ✓ |
| Label formatting (combined) | ✓ | | | | ✓ |
| Tooltip update | | ✓ | | | |
| Panel display modes (live/icon/hide) | | ✓ | | | |
| Icon update on override | | ✓ | | | |
| **Error Handling** |||||
| Constructor error fallback | | ✓ | | | |
| 5 errors → auto-disable | | ✓ | | | |
| Duplicate error suppression | | ✓ | | | |
| Logger error swallowing | | ✓ | | | |
| Sensor read error → null | | ✓ | | | |
| **Lifecycle** |||||
| Constructor state init | | ✓ | | | |
| on_applet_added_to_panel | | ✓ | | | |
| on_applet_removed_from_panel cleanup | | ✓ | | | |
| Timer cleanup | | ✓ | | | |
| Mutex release | | ✓ | | | |
| **Logging** |||||
| Debug level filtering | | ✓ | | | |
| Info level filtering | | ✓ | | | |
| Error level (always logs) | | ✓ | | | |
| Off level (no output) | | ✓ | | | |
| Log file rotation | | ✓ | | | |
| **CLI Management** |||||
| get / set all settings keys | | | | ✓ | |
| Validation before write | | | | ✓ | |
| brightness get/set | | | | ✓ | |
| sensor read | | | | ✓ | ✓ |
| status snapshot | | | | ✓ | |
| calibrate dark/bright | | | | ✓ | |
| Multi-instance (--instance) | | | | ✓ | |

**Key:** ✓ = covered by that test layer
