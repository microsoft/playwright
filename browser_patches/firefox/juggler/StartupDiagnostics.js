/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Read-only startup protection diagnostics for the browser process.
// Observers are registered at command-line-startup so content process
// lifecycle events are counted from the very beginning. The preference
// snapshot is taken when Juggler applies Playwright user preferences and
// before the first content process is created, when possible.

const SECURITY_PREFERENCES = [
  // Site isolation.
  'fission.autostart',
  'fission.webContentIsolationStrategy',
  // Content sandbox policy.
  'security.sandbox.content.level',
  'security.sandbox.gpu.level',
  // File access safeguards.
  'security.fileuri.strict_origin_policy',
  'security.block_fileuri_script_with_wrong_mime',
];

function readPreference(name) {
  const prefs = Services.prefs;
  const type = prefs.getPrefType(name);
  let value;
  if (type === Ci.nsIPrefBranch.PREF_BOOL)
    value = prefs.getBoolPref(name);
  else if (type === Ci.nsIPrefBranch.PREF_INT)
    value = prefs.getIntPref(name);
  else if (type === Ci.nsIPrefBranch.PREF_STRING)
    value = prefs.getStringPref(name);
  else
    return null;
  return { name, value, locked: prefs.prefIsLocked(name) };
}

function readSecurityPreferences() {
  const result = [];
  for (const name of SECURITY_PREFERENCES) {
    try {
      const preference = readPreference(name);
      if (preference)
        result.push(preference);
    } catch (e) {
      // The preference is not readable in this build - omit it from the report.
    }
  }
  return result;
}

function processIdentity(subject, data) {
  let childId;
  let osPid;
  try {
    const processParent = subject ? subject.QueryInterface(Ci.nsIDOMProcessParent) : null;
    if (processParent) {
      childId = String(processParent.childID);
      osPid = processParent.osPid;
    }
  } catch (e) {
    // The subject does not expose process identity - fall back to notification data.
  }
  if (childId === undefined && data)
    childId = String(data);
  return { childId: childId ?? '', osPid: osPid ?? -1 };
}

class StartupDiagnostics {
  constructor() {
    this._preferences = [];
    this._snapshotTaken = false;
    this._capturedBeforeFirstProcess = true;
    this._sawContentProcess = false;
    this._createdCount = 0;
    this._initializedCount = 0;
    this._firstCreated = null;
    this._firstInitialized = null;
    this._listeners = [];
  }

  register() {
    if (this._listeners.length)
      return;
    this._listeners = [
      addObserver(this, 'ipc:content-initializing'),
      addObserver(this, 'ipc:content-created'),
    ];
  }

  // Called after Playwright user preferences are applied and before any page
  // is created, so the snapshot reflects effective startup configuration.
  capturePreferences() {
    if (this._snapshotTaken)
      return;
    this._snapshotTaken = true;
    this._capturedBeforeFirstProcess = !this._sawContentProcess;
    this._preferences = readSecurityPreferences();
  }

  observe(subject, topic, data) {
    this._sawContentProcess = true;
    if (!this._snapshotTaken)
      this.capturePreferences();
    if (topic === 'ipc:content-initializing') {
      // A content process was created and connected to the parent process.
      const { childId, osPid } = processIdentity(subject, data);
      ++this._createdCount;
      if (!this._firstCreated)
        this._firstCreated = { childId, osPid, ordinal: this._createdCount };
    } else if (topic === 'ipc:content-created') {
      // The content process completed parent-side initialization.
      const { childId, osPid } = processIdentity(subject, data);
      ++this._initializedCount;
      if (!this._firstInitialized)
        this._firstInitialized = { childId, osPid, ordinal: this._initializedCount };
    }
  }

  contentSandbox() {
    const configuredLevel = Services.prefs.getIntPref('security.sandbox.content.level', -1);
    let effectiveLevel = -1;
    try {
      const sandboxSettings = Cc['@mozilla.org/sandbox/sandbox-settings;1']
        .getService(Ci.mozISandboxSettings);
      effectiveLevel = sandboxSettings.effectiveContentSandboxLevel;
    } catch (e) {
      // Build without the sandbox settings service.
    }
    return { configuredLevel, effectiveLevel };
  }

  report() {
    this.capturePreferences();
    return {
      contentSandbox: this.contentSandbox(),
      preferences: this._preferences,
      preferencesCapturedBeforeFirstProcess: this._capturedBeforeFirstProcess,
      contentProcess: {
        createdCount: this._createdCount,
        initializedCount: this._initializedCount,
        firstCreated: this._firstCreated ?? undefined,
        firstInitialized: this._firstInitialized ?? undefined,
      },
    };
  }

  dispose() {
    for (const remove of this._listeners)
      remove();
    this._listeners = [];
  }
}

function addObserver(target, topic) {
  const observer = {
    QueryInterface: ChromeUtils.generateQI([Ci.nsIObserver]),
    observe(subject, topicName, data) {
      target.observe(subject, topicName, data);
    },
  };
  Services.obs.addObserver(observer, topic);
  return () => Services.obs.removeObserver(observer, topic);
}

export const startupDiagnostics = new StartupDiagnostics();
