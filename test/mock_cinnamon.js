const vm = require('vm');
const fs = require('fs');
const path = require('path');

// ── Global state for test control ──
const _state = {
  monotonicTime: 1000000,
  timers: new Map(),
  timerId: 1,
  files: new Map(),
  dirs: new Map(),
  subprocessResult: { success: true },
  brightnessctlPath: '/usr/bin/brightnessctl',
  programInPath: new Map([['brightnessctl', '/usr/bin/brightnessctl']]),
  notifications: [],
  logErrors: [],
  settingsValues: new Map(),
  bindings: [],
};

function resetState() {
  _state.monotonicTime = 1000000;
  _state.timers.clear();
  _state.timerId = 1;
  _state.files.clear();
  _state.dirs.clear();
  _state.subprocessResult = { success: true };
  _state.notifications = [];
  _state.logErrors = [];
  _state.settingsValues.clear();
  _state.bindings = [];
}

function normalizePath(p) { return p.replace(/\/$/, ''); }
function setFile(p, content) { _state.files.set(normalizePath(p), content); }
function setDir(p, entries) { _state.dirs.set(normalizePath(p), entries); }
function removeFile(p) { _state.files.delete(normalizePath(p)); }
function setMonotonicTime(t) { _state.monotonicTime = t; }
function advanceTime(dt) { _state.monotonicTime += dt; }
function setSubprocessSuccess(v) { _state.subprocessResult = { success: v }; }
function setSubprocessThenFail() { _state.subprocessResult = { success: false, thenFail: true }; }
function setProgramInPath(name, p) { _state.programInPath.set(name, p); }
function setBrightnessctlPath(p) { _state.brightnessctlPath = p; }
function getNotifications() { return _state.notifications; }
function getLogErrors() { return _state.logErrors; }
function getBindings() { return _state.bindings; }
function getSettingsValue(key) { return _state.settingsValues.get(key); }
function setSettingsValue(key, val) { _state.settingsValues.set(key, val); }

// ── Mock Mainloop ──
const Mainloop = {
  source_remove(id) {
    const t = _state.timers.get(id);
    if (t) { t.removed = true; _state.timers.delete(id); return true; }
    return false;
  },
  timeout_add(interval, fn) {
    const id = _state.timerId++;
    _state.timers.set(id, { interval, fn, removed: false, type: 'timeout' });
    return id;
  },
};

// ── Mock GLib ──
const GLib = {
  SOURCE_CONTINUE: true,
  get_monotonic_time() { return _state.monotonicTime; },
  get_user_data_dir() { return '/tmp/test-data'; },
  find_program_in_path(name) { return _state.programInPath.get(name) || null; },
  file_test(p, flags) { return _state.files.has(p) || _state.dirs.has(p); },
  file_get_contents(p) {
    const c = _state.files.get(p);
    if (c === undefined) return [false, null];
    const buf = Buffer.from(String(c), 'utf8');
    buf.toString = function () { return String(c); };
    return [true, buf];
  },
  spawn_command_line_async(cmd) { },
  MAXUINT32: 4294967295,
};

// ── Mock Gio ──
const _makeGioFile = (p) => {
  const np = normalizePath(p);
  return {
    _path: np,
    query_exists() { return _state.files.has(np) || _state.dirs.has(np); },
    make_directory_with_parents() { _state.dirs.set(np, []); },
    replace_contents(data) { _state.files.set(np, Buffer.isBuffer(data) ? data.toString() : String(data)); },
    append_to() {
      const stream = {
        write(data) {
          const existing = _state.files.get(np) || '';
          const add = Buffer.isBuffer(data) ? data.toString() : String(data);
          _state.files.set(np, existing + add);
        },
        close() { },
      };
      return stream;
    },
    query_info(attr) {
      const c = _state.files.get(np);
      return { get_size() { return c ? Buffer.byteLength(String(c), 'utf8') : 0; } };
    },
    move(dest, flags) {
      const c = _state.files.get(np);
      if (c !== undefined) {
        _state.files.set(dest._path, c);
        _state.files.delete(np);
      }
    },
    enumerate_children(attr, flags) {
      const entries = _state.dirs.get(np) || [];
      let idx = 0;
      return {
        next_file() {
          if (idx >= entries.length) return null;
          const name = entries[idx++];
          return { get_name() { return name; } };
        },
        close() { },
      };
    },
  };
};

const Gio = {
  SubprocessFlags: { STDOUT_SILENCE: 1, STDERR_SILENCE: 2, STDOUT_PIPE: 4 },
  FileCreateFlags: { NONE: 0, REPLACE_DESTINATION: 1 },
  FileQueryInfoFlags: { NONE: 0 },
  FileCopyFlags: { OVERWRITE: 0 },
  File: {
    new_for_path(p) { return _makeGioFile(p); },
  },
  Subprocess: {
    new(argv, flags) {
      const result = _state.subprocessResult;
      return {
        communicate_utf8(stdin, cancellable) {
          if (!result.success) {
            throw new Error('brightnessctl failed');
          }
          // Return a plausible brightnessctl -m line so _parse_brightnessctl_machine succeeds
          return [true, 'mock_backlight,backlight,75,75%,100'];
        },
        wait_async(_, cb) {
          const proc = this;
          const res = {};
          // Synchronous for test determinism
          cb(proc, res);
        },
        wait_finish(res) {
          if (!result.success) {
            if (result.thenFail) {
              result.thenFail = false; result.success = true;
            }
            throw new Error('brightnessctl failed');
          }
        },
      };
    },
  },
};

// ── Mock Settings ──
function AppletSettings(target, uuid, instanceId) {
  this._target = target;
}
AppletSettings.prototype.bind = function (key, prop, cb) {
  _state.bindings.push({ key, prop, cb });
  const val = _state.settingsValues.get(key);
  if (val !== undefined) this._target[prop] = val;
  if (cb) cb();
};
AppletSettings.prototype.setValue = function (key, value) {
  _state.settingsValues.set(key, value);
};

const Settings = { AppletSettings };

// ── Mock Applet ──
class TextIconApplet {
  constructor(orientation, panelHeight, instanceId) {
    this._icon = '';
    this._label = '';
    this._tooltip = '';
    this.actor = { hide() { }, show() { } };
  }
  set_applet_icon_name(name) { this._icon = name; }
  set_applet_label(label) { this._label = label; }
  set_applet_tooltip(text) { this._tooltip = text; }
}
const Applet = { TextIconApplet };

// ── Mock St ──
const St = {
  Label: class Label {
    constructor(props) { this._text = props.text || ''; this._style = props.style_class || ''; }
  }
};

// ── Mock GObject ──
const GObject = {
  registerClass: (cls) => cls
};

// ── Mock ModalDialog ──
const ModalDialog = {
  ModalDialog: class ModalDialog {
    constructor(props) {
      this.styleClass = props?.styleClass || '';
      this.contentLayout = { add_child: () => { } };
    }
    setButtons(buttons) { this._buttons = buttons; }
    open() { }
    close() { }
  }
};

// ── Mock Meta ──
const Meta = {
  IdleMonitor: {
    get_core_monitor: () => ({
      get_idletime: () => 0
    })
  }
};

// ── Mock Main ──
const Main = {
  notify(title, msg) { _state.notifications.push({ title, msg }); },
  screenShield: {
    connect: (signal, cb) => { _state.screenShieldCallbacks = _state.screenShieldCallbacks || []; _state.screenShieldCallbacks.push(cb); return 1; },
    disconnect: (id) => { }
  }
};

// ── Mock global ──
const globalObj = {
  logError(msg) { _state.logErrors.push(msg); },
};

// ── Build context and load applet ──
function loadApplet() {
  const appletPath = path.join(__dirname, '..', 'files', 'adaptive-brightness@el-musleh', 'applet.js');
  const code = fs.readFileSync(appletPath, 'utf8') + '\nvar __applet_exports = { AdaptiveBrightnessApplet, main, ABLogger };\n';

  const context = {
    imports: {
      ui: { applet: Applet, settings: Settings, main: Main, modalDialog: ModalDialog },
      mainloop: Mainloop,
      gi: { GLib, Gio, GObject, St, Meta },
    },
    global: globalObj,
    console,
    Math,
    Number,
    String,
    Date,
    Array,
    Object,
    JSON,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    Infinity,
    Uint8Array,
    TextEncoder,
    Buffer,
    setImmediate,
    require,
    __applet_exports: undefined,
  };

  vm.createContext(context);
  vm.runInContext(code, context, { filename: 'applet.js' });

  return {
    AdaptiveBrightnessApplet: context.__applet_exports.AdaptiveBrightnessApplet,
    main: context.__applet_exports.main,
    ABLogger: context.__applet_exports.ABLogger,
    _state,
    resetState,
    setFile, setDir, removeFile,
    setMonotonicTime, advanceTime,
    setSubprocessSuccess, setSubprocessThenFail,
    setProgramInPath, setBrightnessctlPath,
    getNotifications, getLogErrors,
    getBindings, getSettingsValue, setSettingsValue,
    Mainloop, GLib, Gio, Main,
  };
}

module.exports = { loadApplet };
