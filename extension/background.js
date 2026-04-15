// ColabPilot — Background service worker

const MSG = {
  CODE_DETECTED:        'COLABPILOT_CODE_DETECTED',
  EXECUTE_REQUEST:      'COLABPILOT_EXECUTE_REQUEST',
  CANCEL_EXECUTION:     'COLABPILOT_CANCEL_EXECUTION',
  COLAB_EXECUTE:        'COLABPILOT_COLAB_EXECUTE',
  COLAB_RESULT:         'COLABPILOT_COLAB_RESULT',
  EXECUTION_RESULT:     'COLABPILOT_EXECUTION_RESULT',
  EXECUTION_PROGRESS:   'COLABPILOT_EXECUTION_PROGRESS',
  COLAB_BRIDGE_READY:   'COLABPILOT_BRIDGE_READY',
  COLAB_BRIDGE_LOST:    'COLABPILOT_BRIDGE_LOST',
  COLAB_PING:           'COLABPILOT_PING',
  COLAB_PONG:           'COLABPILOT_PONG',
  PANEL_GET_STATE:      'COLABPILOT_PANEL_GET_STATE',
  PANEL_SET_AUTO_MODE:  'COLABPILOT_PANEL_SET_AUTO_MODE',
  PANEL_STOP:           'COLABPILOT_PANEL_STOP',
  PANEL_STATE_UPDATE:   'COLABPILOT_PANEL_STATE_UPDATE',
  PANEL_UPDATE_SETTINGS:'COLABPILOT_PANEL_UPDATE_SETTINGS', // F5: panel sends settings directly
  REGISTER_CHAT_TAB:    'COLABPILOT_REGISTER_CHAT_TAB',
  REGISTER_COLAB_TAB:   'COLABPILOT_REGISTER_COLAB_TAB',
  AUTO_CONFIRM_REQUEST: 'COLABPILOT_AUTO_CONFIRM_REQUEST',
  AUTO_CONFIRM_RESPONSE:'COLABPILOT_AUTO_CONFIRM_RESPONSE',
};

const DEFAULTS = {
  maxIterations: 10,
  executionTimeout: 5 * 60 * 1000,
  totalTimeout: 30 * 60 * 1000,
  maxQueueSize: 20,
};

// Sanitize snippet IDs to prevent CSS selector injection.
// Only allows alphanumeric, hyphens, and underscores.
function sanitizeId(id) {
  if (!id || typeof id !== 'string') return '';
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

// ----- State -----

let state = {
  colabTabId: null,
  chatTabs: new Map(),    // F7: tabId → platform — supports multiple simultaneous chat tabs
  colabReady: false,      // F10: only true when Python bridge is connected, NOT on tab register
  autoMode: false,
  autoConfirm: false,  // When true, auto-mode skips confirmation prompts (user must opt in)
  loopActive: false,
  loopIteration: 0,
  loopStartTime: null,
  pendingExecution: null,
  executionQueue: [],
  collectedResults: [],
  settings: { ...DEFAULTS },
  log: [],
  lastCancelTime: 0,      // Timestamp of last cancellation — used to delay next execution
};

chrome.storage.local.get('colabpilotState', (result) => {
  if (result.colabpilotState) {
    state.autoMode = result.colabpilotState.autoMode || false;
    state.autoConfirm = result.colabpilotState.autoConfirm || false;
    state.settings = { ...DEFAULTS, ...(result.colabpilotState.settings || {}) };
  }
});

function persistState() {
  chrome.storage.local.set({
    colabpilotState: { autoMode: state.autoMode, autoConfirm: state.autoConfirm, settings: state.settings },
  });
}

function addLog(entry) {
  state.log.push({ time: Date.now(), ...entry });
  if (state.log.length > 50) state.log = state.log.slice(-50);
  broadcastPanelState();
}

// ----- Helpers -----

// F7: Send message to a specific chat tab, with automatic cleanup on failure
function notifyChatTab(message, tabId) {
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {
    state.chatTabs.delete(tabId);
  });
}

// ----- Inject content scripts into already-open tabs -----
// Handles: extension install/reload/update with chat or Colab tabs already open.

const CONTENT_SCRIPT_MAP = [
  { patterns: ['https://chatgpt.com/*', 'https://chat.openai.com/*'], file: 'content-scripts/chatgpt.js' },
  { patterns: ['https://claude.ai/*'], file: 'content-scripts/claude.js' },
  { patterns: ['https://gemini.google.com/*'], file: 'content-scripts/gemini.js' },
  { patterns: ['https://colab.research.google.com/*'], file: 'content-scripts/colab.js' },
];

function injectIntoExistingTabs() {
  for (var i = 0; i < CONTENT_SCRIPT_MAP.length; i++) {
    var entry = CONTENT_SCRIPT_MAP[i];
    for (var p = 0; p < entry.patterns.length; p++) {
      chrome.tabs.query({ url: entry.patterns[p] }, function(file, tabs) {
        if (!tabs) return;
        for (var t = 0; t < tabs.length; t++) {
          chrome.scripting.executeScript({
            target: { tabId: tabs[t].id },
            files: [file],
          }).catch(function(err) {
            console.warn('[ColabPilot] Script injection failed for tab', tabs[t].id, ':', err.message || err);
          });
        }
      }.bind(null, entry.file));
    }
  }
}

chrome.runtime.onInstalled.addListener(function() {
  injectIntoExistingTabs();
});

chrome.runtime.onStartup.addListener(function() {
  injectIntoExistingTabs();
});

// ----- Keepalive -----

// F17: Guard alarm creation — only create if not already existing
chrome.alarms.get('colabpilot-keepalive', (existing) => {
  if (!existing) {
    chrome.alarms.create('colabpilot-keepalive', { periodInMinutes: 0.5 });
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== 'colabpilot-keepalive') return;
  // Verify the Colab tab still exists
  if (state.colabTabId) {
    chrome.tabs.get(state.colabTabId).catch(() => {
      state.colabTabId = null;
      state.colabReady = false;
      addLog({ type: 'bridge', message: 'Colab tab lost (keepalive)' });
      if (state.loopActive) stopAutoMode('Colab tab lost');
      broadcastPanelState();
    });
  }
});

// ----- Tab cleanup -----

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === state.colabTabId) {
    state.colabTabId = null;
    state.colabReady = false;
    addLog({ type: 'bridge', message: 'Colab tab closed' });
    if (state.loopActive) stopAutoMode('Colab tab closed');
    broadcastPanelState();
  }
  // F7: Remove from chat tabs map
  if (state.chatTabs.has(tabId)) {
    state.chatTabs.delete(tabId);
    if (state.chatTabs.size === 0 && state.loopActive) stopAutoMode('All chat tabs closed');
    broadcastPanelState();
  }
});

// ----- Side panel -----

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id });
});

// ----- Message router -----

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case MSG.REGISTER_CHAT_TAB: {
      // F7: Track all chat tabs in a Map
      // Only log on first registration or platform switch — suppress 30s heartbeat noise
      var prevPlatform = state.chatTabs.get(sender.tab.id);
      state.chatTabs.set(sender.tab.id, message.platform);
      if (prevPlatform !== message.platform) {
        addLog({ type: 'info', message: 'Chat: ' + message.platform });
      }
      sendResponse({ ok: true });
      break;
    }

    case MSG.REGISTER_COLAB_TAB: {
      // Only log on first registration or tab change — suppress 30s heartbeat noise.
      // F10: Tab registration does NOT set colabReady. Preserve bridge state.
      var isNewColab = state.colabTabId !== sender.tab.id;
      state.colabTabId = sender.tab.id;
      if (isNewColab) {
        addLog({ type: 'info', message: state.colabReady
          ? 'Colab tab registered (bridge connected)'
          : 'Colab tab registered (awaiting bridge)' });
        broadcastPanelState();
      }
      sendResponse({ ok: true });
      break;
    }

    case MSG.COLAB_BRIDGE_READY:
      if (sender.tab) state.colabTabId = sender.tab.id;
      state.colabReady = true;
      addLog({ type: 'bridge', message: 'Colab bridge connected' });
      broadcastPanelState();
      sendResponse({ ok: true });
      break;

    case MSG.COLAB_BRIDGE_LOST:
      state.colabReady = false;
      addLog({ type: 'bridge', message: 'Colab bridge lost' });
      if (state.loopActive) stopAutoMode('Colab bridge lost');
      broadcastPanelState();
      sendResponse({ ok: true });
      break;

    case MSG.COLAB_PONG:
      sendResponse({ ok: true });
      break;

    case MSG.CODE_DETECTED:
      if (sender.tab) {
        // F7: Register/update chat tab
        state.chatTabs.set(sender.tab.id, message.platform || 'unknown');
      }
      addLog({
        type: 'code',
        message: 'New code detected. ID:' + (message.snippetId || '???'),
      });
      if (state.autoMode && state.loopActive) {
        // Security: queue for confirmation instead of blind execution.
        // The content script will show a confirmation prompt to the user.
        var chatTabId = sender.tab ? sender.tab.id : null;
        if (state.autoConfirm) {
          // User opted into skip-confirmation mode (explicit setting)
          queueExecution(message.code, message.language,
            'auto-' + Date.now(), message.code.split('\n')[0].slice(0, 50),
            message.snippetId, chatTabId);
        } else {
          // Default: send confirmation request to chat tab
          notifyChatTab({
            type: MSG.AUTO_CONFIRM_REQUEST,
            code: message.code,
            language: message.language,
            snippetId: message.snippetId,
            codeSnippet: message.code.split('\n')[0].slice(0, 80),
          }, chatTabId);
        }
      }
      broadcastPanelState();
      sendResponse({ ok: true });
      break;

    case MSG.AUTO_CONFIRM_RESPONSE:
      if (message.confirmed) {
        queueExecution(message.code, message.language,
          'auto-' + Date.now(), message.code.split('\n')[0].slice(0, 50),
          message.snippetId, sender.tab ? sender.tab.id : null);
      } else {
        addLog({ type: 'auto', message: 'User declined auto-exec: ' + (message.snippetId || '???') });
      }
      sendResponse({ ok: true });
      break;

    case MSG.EXECUTE_REQUEST:
      if (sender.tab) {
        // F7: Register/update chat tab
        state.chatTabs.set(sender.tab.id, state.chatTabs.get(sender.tab.id) || 'unknown');
      }
      queueExecution(message.code, message.language,
        message.requestId, message.codeSnippet, message.snippetId,
        sender.tab ? sender.tab.id : null);
      sendResponse({ ok: true });
      break;

    case MSG.CANCEL_EXECUTION:
      cancelExecution(message.requestId);
      sendResponse({ ok: true });
      break;

    case MSG.COLAB_RESULT:
      handleColabResult(message.result);
      sendResponse({ ok: true });
      break;

    case MSG.PANEL_GET_STATE:
      sendResponse(getPanelState());
      break;

    case MSG.PANEL_SET_AUTO_MODE:
      state.autoMode = message.enabled;
      if (message.enabled) startAutoMode();
      else stopAutoMode('Disabled by user');
      persistState();
      broadcastPanelState();
      sendResponse({ ok: true });
      break;

    case MSG.PANEL_STOP:
      stopAutoMode('Stopped by user');
      broadcastPanelState();
      sendResponse({ ok: true });
      break;

    // F5: Panel sends settings directly to background for immediate effect
    case MSG.PANEL_UPDATE_SETTINGS:
      state.settings = {
        maxIterations: message.settings.maxIterations || DEFAULTS.maxIterations,
        executionTimeout: message.settings.executionTimeout || DEFAULTS.executionTimeout,
        totalTimeout: message.settings.totalTimeout || DEFAULTS.totalTimeout,
        maxQueueSize: message.settings.maxQueueSize || DEFAULTS.maxQueueSize,
      };
      persistState();
      broadcastPanelState();
      sendResponse({ ok: true });
      break;

    default:
      sendResponse({ ok: false });
  }
  return true;
});

// F5: Sync settings when storage changes externally (backup mechanism)
chrome.storage.onChanged.addListener((changes) => {
  if (changes.colabpilotState && changes.colabpilotState.newValue) {
    var newState = changes.colabpilotState.newValue;
    if (newState.settings) {
      state.settings = { ...DEFAULTS, ...newState.settings };
    }
  }
});

// ----- Execution queue -----

// F7: chatTabId parameter tracks which tab initiated the request
function queueExecution(code, language, requestId, codeSnippet, snippetId, chatTabId) {
  if (!state.colabTabId) {
    addLog({ type: 'error', message: 'Colab tab not open' });
    notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId, status: 'error' }, chatTabId);
    return;
  }

  // Input validation
  if (typeof code !== 'string' || !code.trim()) {
    addLog({ type: 'error', message: 'Empty or invalid code rejected' });
    notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId, status: 'error' }, chatTabId);
    return;
  }

  var entry = {
    code: code,
    language: language,
    requestId: requestId || Date.now().toString(),
    codeSnippet: codeSnippet || code.split('\n')[0].slice(0, 50),
    snippetId: snippetId || '',
    chatTabId: chatTabId,       // F7: originating chat tab
    startTime: null,
    cancelled: false,
    timeoutGuardId: null,       // F1: stored so we can clear on cancel/completion
    pollTimerId: null,          // F2: stored so we can clear on cancel/completion
  };

  if (state.pendingExecution) {
    if (state.executionQueue.length >= state.settings.maxQueueSize) {
      addLog({ type: 'error', message: 'Queue full (max ' + state.settings.maxQueueSize + '). Rejected ID:' + entry.snippetId });
      notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: entry.requestId, status: 'error' }, entry.chatTabId);
      return;
    }
    state.executionQueue.push(entry);
    addLog({ type: 'exec', message: 'Queued. ID:' + entry.snippetId });
    notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: entry.requestId, status: 'queued' }, entry.chatTabId);
  } else {
    startExecution(entry);
  }
}

function startExecution(entry) {
  entry.startTime = Date.now();
  state.pendingExecution = entry;
  addLog({ type: 'exec', message: 'Running. ID:' + entry.snippetId });
  notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: entry.requestId, status: 'running' }, entry.chatTabId);

  // If a cancellation just happened, delay so Colab's kernel has time to
  // actually stop the previous cell before we start the next one.
  var timeSinceCancel = Date.now() - state.lastCancelTime;
  var delay = timeSinceCancel < 2000 ? 2000 - timeSinceCancel : 0;

  setTimeout(() => {
    // Re-check — execution may have been cancelled during the delay
    if (entry.cancelled || state.pendingExecution !== entry) return;

    // F11: Validate Colab tab exists before attempting execution
    chrome.tabs.get(state.colabTabId).then(() => {
      if (entry.cancelled || state.pendingExecution !== entry) return;
      // Tab exists — proceed with cell creation and polling
      createAndRunCell(entry.code, entry.snippetId);
      pollCellOutput(entry);
    }).catch(() => {
      // Tab gone — fail gracefully
      state.colabTabId = null;
      state.colabReady = false;
      addLog({ type: 'error', message: 'Colab tab no longer exists' });
      entry.cancelled = true;
      state.pendingExecution = null;
      notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: entry.requestId, status: 'error' }, entry.chatTabId);
      if (state.loopActive) stopAutoMode('Colab tab lost');
      broadcastPanelState();
      processNextInQueue();
    });
  }, delay);

  // F1: Store timeout guard ID so it can be cleared on cancel/completion
  entry.timeoutGuardId = setTimeout(() => {
    if (state.pendingExecution === entry && !entry.cancelled &&
        Date.now() - entry.startTime > state.settings.executionTimeout) {
      addLog({ type: 'error', message: 'Execution timeout — interrupting cell' });
      entry.cancelled = true;
      if (entry.pollTimerId) clearInterval(entry.pollTimerId);
      notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: entry.requestId, status: 'cancelled' }, entry.chatTabId);
      // Interrupt the running cell in Colab (click interrupt button)
      interruptColabCell(entry.snippetId);
      cleanupColabCell(entry.snippetId);
      state.pendingExecution = null;
      processNextInQueue();
    }
  }, state.settings.executionTimeout + 1000);
}

// Create a code cell in Colab, paste code, and click the Run button.
// Uses chrome.scripting.executeScript in MAIN world for direct access to Monaco + Colab DOM.
function createAndRunCell(code, snippetId) {
  if (!state.colabTabId) return;

  chrome.scripting.executeScript({
    target: { tabId: state.colabTabId },
    world: 'MAIN',
    args: [code, sanitizeId(snippetId)],
    func: function(code, snippetId) {
      // Mark this as the active creation — any orphaned intervals from
      // previous cancelled executions will see this and abort.
      window.__colabpilot_activeCreation = snippetId;

      // Clear data-colabpilot-id from any previous cells with this snippetId.
      // On re-execution, the old completed cell still carries the attribute.
      // Without this, pollCellOutput's querySelector finds the OLD cell first
      // (DOM order) and immediately reports 'done' from its stale state.
      // Does NOT mark for reuse — completed cells with output are preserved.
      // Reuse is only for cancelled/interrupted empty cells (cleanupColabCell).
      var prevCells = document.querySelectorAll('[data-colabpilot-id="' + snippetId + '"]');
      for (var i = 0; i < prevCells.length; i++) {
        prevCells[i].removeAttribute('data-colabpilot-id');
        prevCells[i].removeAttribute('data-colabpilot-state');
        prevCells[i].removeAttribute('data-colabpilot-error');
      }

      // Find the Monaco editor instance for a given cell element
      function findEditorForCell(cellEl) {
        if (typeof monaco === 'undefined' || !monaco.editor || !monaco.editor.getEditors) return null;
        var editors = monaco.editor.getEditors();
        for (var i = 0; i < editors.length; i++) {
          var domNode = editors[i].getDomNode();
          if (domNode && domNode.closest('[aria-label*="cell"]') === cellEl) return editors[i];
        }
        return null;
      }

      // Once we have a cell + editor, write code and run
      function writeAndRun(cellEl, editor) {
        cellEl.setAttribute('data-colabpilot-id', snippetId);
        cellEl.removeAttribute('data-colabpilot-reuse');
        cellEl.removeAttribute('data-colabpilot-state');
        cellEl.removeAttribute('data-colabpilot-error');
        editor.setValue(code);
        editor.focus();
        var runHost = cellEl.querySelector('colab-run-button');
        if (runHost && runHost.shadowRoot) {
          var runBtn = runHost.shadowRoot.querySelector('#run-button');
          if (runBtn) {
            runBtn.click();
            console.log('[ColabPilot] Cell', snippetId, 'executing');
            // MAIN-world cell state watcher: monitors the cell's execution
            // indicator and writes completion to DOM attributes. This gives
            // the background poll a push-style signal — detects manual stops,
            // interrupts, and completions that the poll's own check might miss.
            var _wt = setInterval(function() {
              if (window.__colabpilot_activeCreation !== snippetId || !cellEl.isConnected) {
                clearInterval(_wt); return;
              }
              var sd = runHost.shadowRoot;
              if (!sd) return;
              var ed = sd.querySelector('.cell-execution');
              if (!ed) return;
              var cls = ed.className;
              if (cls.includes('running') || cls.includes('pending')) return;
              var ec = sd.querySelector('.execution-count');
              if (ec && ec.textContent.trim() === '[ ]') return;
              // Cell is no longer running — write state to DOM for poll to read
              clearInterval(_wt);
              cellEl.setAttribute('data-colabpilot-state', 'done');
              cellEl.setAttribute('data-colabpilot-error', cls.includes('error') ? '1' : '0');
            }, 500);
            setTimeout(function() { clearInterval(_wt); }, 600000);
          }
        }
      }

      // Poll until an editor appears for a cell (handles Monaco virtualization)
      function waitForEditorAndRun(cellEl) {
        cellEl.click(); // Focus cell to force Monaco to create editor
        var att = 0;
        var iv = setInterval(function() {
          att++;
          if (window.__colabpilot_activeCreation !== snippetId) { clearInterval(iv); return; }
          if (att > 30) { clearInterval(iv); console.warn('[ColabPilot] Editor not available for reused cell'); return; }
          var editor = findEditorForCell(cellEl);
          if (editor) {
            clearInterval(iv);
            writeAndRun(cellEl, editor);
          }
        }, 100);
      }

      // Try to reuse a previously cancelled empty cell
      var reuseCell = document.querySelector('[data-colabpilot-reuse="true"]');
      if (reuseCell) {
        var editor = findEditorForCell(reuseCell);
        if (editor) {
          writeAndRun(reuseCell, editor);
        } else {
          // Editor virtualized — click cell and wait for it to appear
          waitForEditorAndRun(reuseCell);
        }
        return;
      }

      // No reusable cell — create a new one.
      // Clear any stale reuse markers that might have been left behind
      // (e.g., cell was deleted by user, or a race between cleanup and creation).
      var stale = document.querySelectorAll('[data-colabpilot-reuse]');
      for (var s = 0; s < stale.length; s++) stale[s].removeAttribute('data-colabpilot-reuse');

      var addCodeBtn = document.querySelector('#toolbar-add-code');
      if (!addCodeBtn) {
        console.warn('[ColabPilot] #toolbar-add-code not found');
        return;
      }

      var editorsBefore = (typeof monaco !== 'undefined' && monaco.editor && monaco.editor.getEditors)
        ? monaco.editor.getEditors().length : 0;

      addCodeBtn.click();

      // Wait for the new Monaco editor to appear
      var attempts = 0;
      var interval = setInterval(function() {
        attempts++;
        if (window.__colabpilot_activeCreation !== snippetId) { clearInterval(interval); return; }
        if (attempts > 40) {
          clearInterval(interval);
          console.warn('[ColabPilot] New editor not detected for', snippetId);
          return;
        }
        if (typeof monaco === 'undefined' || !monaco.editor || !monaco.editor.getEditors) return;
        var editors = monaco.editor.getEditors();
        if (editors.length > editorsBefore) {
          clearInterval(interval);
          setTimeout(function() {
            if (window.__colabpilot_activeCreation !== snippetId) return;
            var allEditors = monaco.editor.getEditors();
            var lastEditor = allEditors[allEditors.length - 1];
            var cellEl = lastEditor.getDomNode().closest('[aria-label*="cell"]');
            if (!cellEl) { console.warn('[ColabPilot] Could not find parent cell'); return; }
            writeAndRun(cellEl, lastEditor);
          }, 300);
        }
      }, 100);
    },
  }).catch((err) => {
    addLog({ type: 'error', message: 'Cell creation failed: ' + err.message });
    handleColabTabError(err);
  });
}

// Cancel a running cell in Colab: clear code, interrupt execution, mark for reuse.
function cleanupColabCell(snippetId) {
  if (!state.colabTabId) return;
  // F11: Validate tab before executing
  chrome.tabs.get(state.colabTabId).then(() => {
    chrome.scripting.executeScript({
      target: { tabId: state.colabTabId },
      world: 'MAIN',
      args: [sanitizeId(snippetId)],
      func: function(snippetId) {
        // Kill any orphaned creation intervals
        window.__colabpilot_activeCreation = null;

        if (!snippetId) return;
        var cellEl = document.querySelector('[data-colabpilot-id="' + snippetId + '"]');
        if (!cellEl) return;

        // Step 1: Clear editor content FIRST (safe even during execution)
        var editorCleared = false;
        if (typeof monaco !== 'undefined' && monaco.editor && monaco.editor.getEditors) {
          var editors = monaco.editor.getEditors();
          for (var i = 0; i < editors.length; i++) {
            var domNode = editors[i].getDomNode();
            if (domNode && domNode.closest('[data-colabpilot-id="' + snippetId + '"]')) {
              editors[i].setValue('');
              editorCleared = true;
              break;
            }
          }
        }

        // Step 2: Click the run button to interrupt execution.
        var runHost = cellEl.querySelector('colab-run-button');
        if (runHost && runHost.shadowRoot) {
          var runBtn = runHost.shadowRoot.querySelector('#run-button');
          if (runBtn) {
            var execDiv = runHost.shadowRoot.querySelector('.cell-execution');
            var cls = execDiv ? execDiv.className : '';
            var isRunning = cls.includes('running') || cls.includes('pending');
            if (isRunning || editorCleared) {
              runBtn.click();
            }
          }
        }

        // Step 3: Always mark for reuse. The next createAndRunCell will
        // overwrite the code via editor.setValue() regardless of whether
        // we managed to clear the editor here (handles virtualized editors).
        // waitForEditorAndRun() handles the case where Monaco needs to
        // re-mount the editor when the cell is clicked.
        cellEl.removeAttribute('data-colabpilot-id');
        cellEl.setAttribute('data-colabpilot-reuse', 'true');
      },
    }).catch(() => {});
  }).catch(() => {
    // Tab gone — clear state silently (cleanup is best-effort)
    state.colabTabId = null;
    state.colabReady = false;
  });
}

// Attempt to interrupt a running cell via Colab's keyboard interrupt.
function interruptColabCell(snippetId) {
  if (!state.colabTabId) return;
  chrome.tabs.get(state.colabTabId).then(() => {
    chrome.scripting.executeScript({
      target: { tabId: state.colabTabId },
      world: 'MAIN',
      args: [sanitizeId(snippetId)],
      func: function(snippetId) {
        // Try Colab's Runtime > Interrupt execution menu action
        var interruptBtn = document.querySelector('[data-eventid="interrupt-execution"]');
        if (interruptBtn) { interruptBtn.click(); return; }
        // Fallback: click the stop/run button on the specific cell
        if (snippetId) {
          var cellEl = document.querySelector('[data-colabpilot-id="' + snippetId + '"]');
          if (cellEl) {
            var runHost = cellEl.querySelector('colab-run-button');
            if (runHost && runHost.shadowRoot) {
              var runBtn = runHost.shadowRoot.querySelector('#run-button');
              if (runBtn) runBtn.click();
            }
          }
        }
      },
    }).catch(function() {});
  }).catch(function() {});
}

// Poll the Colab cell for execution completion and read output.
// F2: Takes the full entry object so we can store pollTimerId on it
//     and check entry.cancelled directly (survives state.pendingExecution being nulled).
function pollCellOutput(entry) {
  var snippetId = sanitizeId(entry.snippetId);
  var pollCount = 0;
  var maxPolls = Math.ceil(state.settings.executionTimeout / 1000);
  var waitingCount = 0;  // Track consecutive 'waiting' (cell not found) responses
  var sawCell = false;   // Whether we've ever seen the cell

  var pollTimer = setInterval(() => {
    pollCount++;
    // F2: Check entry.cancelled — this flag is set directly on the entry object
    // and works even after state.pendingExecution has been nulled by cancel.
    if (pollCount > maxPolls || entry.cancelled) {
      clearInterval(pollTimer);
      return;
    }

    if (!state.colabTabId) {
      clearInterval(pollTimer);
      return;
    }

    chrome.scripting.executeScript({
      target: { tabId: state.colabTabId },
      world: 'MAIN',
      args: [snippetId],
      func: function(snippetId) {
        var cellEl = document.querySelector('[data-colabpilot-id="' + snippetId + '"]');
        if (!cellEl) return { status: 'waiting' };

        // Collect text from ALL static output renderers (cells can have multiple outputs)
        function readAllStaticOutput(cell) {
          var renderers = cell.querySelectorAll('colab-static-output-renderer');
          var parts = [];
          for (var i = 0; i < renderers.length; i++) {
            // Try shadow DOM first, fall back to light DOM textContent
            var sr = renderers[i].shadowRoot;
            var text = sr ? sr.textContent.trim() : renderers[i].textContent.trim();
            if (text) parts.push(text);
          }
          return parts.join('\n');
        }

        // Check MAIN-world watcher's push notification first.
        // The watcher (500ms interval inside the page) detects state changes
        // faster and more reliably than this poll's own check.
        var pushState = cellEl.getAttribute('data-colabpilot-state');
        if (pushState === 'done') {
          var pushError = cellEl.getAttribute('data-colabpilot-error') === '1';
          var so = readAllStaticOutput(cellEl);
          var hi = !!cellEl.querySelector('.output-iframe-container iframe');
          return { status: 'done', hasError: pushError, stdout: so, hasOutput: true, hasIframe: hi };
        }

        // Manual check (fallback — watcher may not have fired yet)
        var runHost = cellEl.querySelector('colab-run-button');
        var shadow = runHost ? runHost.shadowRoot : null;
        var execDiv = shadow ? shadow.querySelector('.cell-execution') : null;
        var execClass = execDiv ? execDiv.className : '';
        var execCountEl = shadow ? shadow.querySelector('.execution-count') : null;
        var execCount = execCountEl ? execCountEl.textContent.trim() : '';

        // Still running: class says running/pending, or count is [ ] (pending result)
        if (execCount === '[ ]' || execClass.includes('running') || execClass.includes('pending')) {
          return { status: 'running' };
        }

        // Execution complete — read output
        var hasError = execClass.includes('error');
        var stdout = readAllStaticOutput(cellEl);
        var outputContent = cellEl.querySelector('.output-content');
        var hasOutput = outputContent && !outputContent.hasAttribute('hidden');
        var hasIframe = !!cellEl.querySelector('.output-iframe-container iframe');

        return {
          status: 'done',
          hasError: hasError,
          stdout: stdout,
          hasOutput: hasOutput,
          hasIframe: hasIframe,
        };
      },
    }).then((results) => {
      // F2: Re-check cancellation after async return
      if (entry.cancelled) { clearInterval(pollTimer); return; }
      if (!results || results.length === 0) return;
      var r = results[0].result;
      if (!r) return;

      if (r.status === 'waiting') {
        waitingCount++;
        // Cell lost: if we saw it before and it disappeared (3 ticks = 4.5s),
        // or if it was never found after setup (10 ticks = 15s), give up.
        if ((sawCell && waitingCount > 3) || (!sawCell && waitingCount > 10)) {
          clearInterval(pollTimer);
          handleColabResult({
            stdout: '', stderr: '',
            error: 'Cell lost — check Colab for results',
          });
        }
        return;
      }

      if (r.status === 'running') {
        sawCell = true;
        waitingCount = 0;
        return;
      }

      if (r.status === 'done') {
        clearInterval(pollTimer);
        sawCell = true;

        if (r.hasIframe && (!r.stdout || r.hasError)) {
          // Output is in a cross-origin iframe — read it.
          // Covers: errors in iframes, rich output, long output, DataFrames, etc.
          readOutputFromIframe(snippetId, r.hasError, r.stdout);
        } else {
          handleColabResult({
            stdout: r.stdout || '',
            stderr: '',
            error: r.hasError ? (r.stdout || 'Execution error (check Colab)') : null,
          });
        }
      }
    }).catch((err) => {
      clearInterval(pollTimer);
      // If the execution is still pending and wasn't cancelled, clean up.
      // Without this, a poll error (tab navigated, context lost, etc.) leaves
      // the execution stuck as "running" forever — blocking all future runs.
      if (state.pendingExecution === entry && !entry.cancelled) {
        addLog({ type: 'error', message: 'Poll lost: ' + (err ? err.message : 'unknown') });
        handleColabResult({
          stdout: '', stderr: '',
          error: 'Execution monitoring lost — check Colab for results',
        });
      }
      handleColabTabError(err);
    });
  }, 1500); // Poll every 1.5s

  // F2: Store timer ID on entry so cancel/completion can stop it immediately
  entry.pollTimerId = pollTimer;
}

// Read output text from the cell's output iframe(s) via chrome.scripting.executeScript.
// Handles both error tracebacks and normal output that Colab renders in iframes.
function readOutputFromIframe(snippetId_, hasError, staticText) {
  var snippetId = sanitizeId(snippetId_);
  if (!state.colabTabId) {
    handleColabResult({ stdout: staticText || '', stderr: '', error: hasError ? 'Execution error (Colab tab lost)' : null });
    return;
  }

  // Get ALL iframe srcs from the cell (there can be multiple output iframes)
  chrome.scripting.executeScript({
    target: { tabId: state.colabTabId },
    world: 'MAIN',
    args: [snippetId],
    func: function(snippetId) {
      var cellEl = document.querySelector('[data-colabpilot-id="' + snippetId + '"]');
      if (!cellEl) return [];
      var iframes = cellEl.querySelectorAll('.output-iframe-container iframe');
      var srcs = [];
      for (var i = 0; i < iframes.length; i++) {
        if (iframes[i].src) srcs.push(iframes[i].src);
      }
      return srcs;
    },
  }).then((results) => {
    var iframeSrcs = results && results[0] ? results[0].result : [];
    if (!iframeSrcs || iframeSrcs.length === 0) {
      // No iframes found — use static text
      handleColabResult({
        stdout: staticText || '',
        stderr: '',
        error: hasError ? (staticText || 'Execution error (check Colab)') : null,
      });
      return;
    }

    // Read text content from all frames, matching by URL
    chrome.scripting.executeScript({
      target: { tabId: state.colabTabId, allFrames: true },
      args: [iframeSrcs],
      func: function(targetSrcs) {
        for (var i = 0; i < targetSrcs.length; i++) {
          if (location.href === targetSrcs[i] || location.href.startsWith(targetSrcs[i].split('?')[0])) {
            // 100KB safety limit — preserves full tracebacks and large outputs
            return document.body ? document.body.textContent.trim().slice(0, 102400) : null;
          }
        }
        return null;
      },
    }).then((frameResults) => {
      var iframeTexts = [];
      if (frameResults) {
        for (var fr of frameResults) {
          if (fr.result && fr.result.length > 0) {
            iframeTexts.push(fr.result);
          }
        }
      }
      var iframeOutput = iframeTexts.join('\n');
      // Prefer iframe output (fuller), fall back to static text
      var fullOutput = iframeOutput || staticText || '';
      handleColabResult({
        stdout: hasError ? '' : fullOutput,
        stderr: '',
        error: hasError ? (fullOutput || 'Execution error (check Colab)') : null,
      });
    }).catch(() => {
      handleColabResult({
        stdout: hasError ? '' : (staticText || ''),
        stderr: '',
        error: hasError ? (staticText || 'Execution error (check Colab)') : null,
      });
    });
  }).catch(() => {
    handleColabResult({
      stdout: hasError ? '' : (staticText || ''),
      stderr: '',
      error: hasError ? (staticText || 'Execution error (check Colab)') : null,
    });
  });
}

// F11: Handle errors that indicate the Colab tab is gone
function handleColabTabError(err) {
  if (err && err.message && (err.message.includes('No tab') || err.message.includes('Cannot access'))) {
    state.colabTabId = null;
    state.colabReady = false;
    if (state.loopActive) stopAutoMode('Colab tab lost');
    broadcastPanelState();
  }
}

function handleColabResult(result) {
  var entry = state.pendingExecution;
  state.pendingExecution = null;

  // F1: Clear timeout guard — prevents orphaned timer from firing after completion
  if (entry && entry.timeoutGuardId) clearTimeout(entry.timeoutGuardId);
  // F2: Clear poll timer — prevents any further poll ticks after completion
  if (entry && entry.pollTimerId) clearInterval(entry.pollTimerId);

  if (entry && !entry.cancelled) {
    var execTime = Date.now() - entry.startTime;
    state.collectedResults.push({
      requestId: entry.requestId,
      snippetId: entry.snippetId,
      codeSnippet: entry.codeSnippet,
      chatTabId: entry.chatTabId, // F7: track originating tab for result routing
      result: { ...result, executionTime: execTime },
    });
    addLog({
      type: result.error ? 'error' : 'result',
      message: (result.error ? 'Error' : 'Output') + '. ID:' + entry.snippetId + ' — ' +
        (result.error
          ? (result.error.split('\n').pop() || '').slice(0, 100)
          : (result.stdout || '(none)').slice(0, 100)),
    });
    notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: entry.requestId, status: 'done' }, entry.chatTabId);
    // Strip the colabpilot-id so the old completed cell doesn't confuse
    // future polls, but do NOT mark for reuse — completed cells with output
    // should be preserved. New executions go to a fresh cell.
    clearCellId(entry.snippetId);
  }

  processNextInQueue();
  broadcastPanelState();
}

// Strip colabpilot tracking attributes from a completed cell.
// Does NOT mark for reuse — completed cells with output are preserved.
// Reuse is only for cancelled/interrupted cells (set by cleanupColabCell).
function clearCellId(snippetId_) {
  var snippetId = sanitizeId(snippetId_);
  if (!state.colabTabId || !snippetId) return;
  chrome.scripting.executeScript({
    target: { tabId: state.colabTabId },
    world: 'MAIN',
    args: [snippetId],
    func: function(snippetId) {
      var cellEl = document.querySelector('[data-colabpilot-id="' + snippetId + '"]');
      if (cellEl) {
        cellEl.removeAttribute('data-colabpilot-id');
        cellEl.removeAttribute('data-colabpilot-state');
        cellEl.removeAttribute('data-colabpilot-error');
      }
    },
  }).catch(function() {});
}

function processNextInQueue() {
  while (state.executionQueue.length > 0) {
    var next = state.executionQueue.shift();
    if (!next.cancelled) {
      startExecution(next);
      return;
    }
  }
  // Queue empty — flush collected results
  if (state.collectedResults.length > 0) {
    flushResults();
  }
}

function flushResults() {
  var results = state.collectedResults.slice();
  state.collectedResults = [];
  // F7: Route results to the originating chat tab
  var chatTabId = results.length > 0 ? results[0].chatTabId : null;

  if (state.autoMode && state.loopActive) {
    autoModeStep(results, chatTabId);
  } else {
    sendResultToChat(results, false, chatTabId);
  }
}

function cancelExecution(requestId) {
  if (state.pendingExecution && state.pendingExecution.requestId === requestId) {
    var entry = state.pendingExecution;
    var snippetId = entry.snippetId;
    entry.cancelled = true;
    // F1: Clear timeout guard — prevents orphaned timer
    if (entry.timeoutGuardId) clearTimeout(entry.timeoutGuardId);
    // F2: Clear poll timer — stops polling immediately, no more wasted ticks
    if (entry.pollTimerId) clearInterval(entry.pollTimerId);
    state.pendingExecution = null;
    state.lastCancelTime = Date.now();
    cleanupColabCell(snippetId);
    addLog({ type: 'exec', message: 'Cancelled running execution' });
    notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: requestId, status: 'cancelled' }, entry.chatTabId);
    processNextInQueue();
    broadcastPanelState();
    return;
  }
  for (var i = state.executionQueue.length - 1; i >= 0; i--) {
    if (state.executionQueue[i].requestId === requestId) {
      var entry = state.executionQueue[i];
      state.executionQueue.splice(i, 1);
      addLog({ type: 'exec', message: 'Cancelled queued execution' });
      notifyChatTab({ type: MSG.EXECUTION_PROGRESS, requestId: requestId, status: 'cancelled' }, entry.chatTabId);
      broadcastPanelState();
      return;
    }
  }
}

// ----- Auto-mode -----

function startAutoMode() {
  state.loopActive = true;
  state.loopIteration = 0;
  state.loopStartTime = Date.now();
  addLog({ type: 'auto', message: 'Auto-mode started' });
}

function stopAutoMode(reason) {
  var entry = state.pendingExecution;
  var snippetId = entry ? entry.snippetId : null;
  // F1 + F2: Clear timers on the pending execution before nulling it
  if (entry) {
    if (entry.timeoutGuardId) clearTimeout(entry.timeoutGuardId);
    if (entry.pollTimerId) clearInterval(entry.pollTimerId);
    entry.cancelled = true;
  }
  state.loopActive = false;
  state.loopIteration = 0;
  state.loopStartTime = null;
  state.pendingExecution = null;
  state.executionQueue = [];
  state.collectedResults = [];
  if (snippetId) cleanupColabCell(snippetId);
  addLog({ type: 'auto', message: 'Auto-mode stopped: ' + reason });
  broadcastPanelState();
}

function autoModeStep(results, chatTabId) {
  state.loopIteration++;
  if (state.loopIteration >= state.settings.maxIterations) {
    stopAutoMode('Max iterations (' + state.settings.maxIterations + ')');
    sendResultToChat(results, false, chatTabId);
    return;
  }
  if (Date.now() - state.loopStartTime > state.settings.totalTimeout) {
    stopAutoMode('Total timeout');
    sendResultToChat(results, false, chatTabId);
    return;
  }
  sendResultToChat(results, true, chatTabId);
}

// F7: Route results to the specific chat tab that initiated the request
function sendResultToChat(results, autoInject, chatTabId) {
  // Use originating tab, fall back to most recently registered chat tab
  var tabId = chatTabId;
  if (!tabId) {
    for (var [id] of state.chatTabs) tabId = id;
  }
  if (!tabId) {
    addLog({ type: 'error', message: 'No chat tab' });
    return;
  }
  chrome.tabs.sendMessage(tabId, {
    type: MSG.EXECUTION_RESULT,
    results: results,
    autoInject: autoInject,
  }).catch((err) => {
    state.chatTabs.delete(tabId);
    addLog({ type: 'error', message: 'Send to chat failed: ' + err.message });
  });
}

// ----- Panel state -----

function getPanelState() {
  // F7: Collect all connected platform names
  var platforms = [];
  for (var [, platform] of state.chatTabs) {
    if (platforms.indexOf(platform) === -1) platforms.push(platform);
  }
  return {
    colabReady: state.colabReady,
    colabTabRegistered: state.colabTabId !== null, // F10: separate from colabReady
    chatPlatform: platforms.length > 0 ? platforms.join(', ') : null,
    autoMode: state.autoMode,
    loopActive: state.loopActive,
    loopIteration: state.loopIteration,
    queueLength: state.executionQueue.length,
    executing: !!state.pendingExecution,
    settings: state.settings,
    log: state.log,
  };
}

function broadcastPanelState() {
  chrome.runtime.sendMessage({
    type: MSG.PANEL_STATE_UPDATE,
    state: getPanelState(),
  }).catch(() => {});
}
