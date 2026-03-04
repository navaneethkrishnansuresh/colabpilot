// ColabPilot — Side panel logic

(function() {
  'use strict';

  const MSG = {
    PANEL_GET_STATE:      'COLABPILOT_PANEL_GET_STATE',
    PANEL_SET_AUTO_MODE:  'COLABPILOT_PANEL_SET_AUTO_MODE',
    PANEL_STOP:           'COLABPILOT_PANEL_STOP',
    PANEL_STATE_UPDATE:   'COLABPILOT_PANEL_STATE_UPDATE',
    PANEL_UPDATE_SETTINGS:'COLABPILOT_PANEL_UPDATE_SETTINGS', // F5
  };

  // ----- DOM refs -----

  const els = {
    colabStatus:     document.getElementById('colab-status'),
    colabStatusText: document.getElementById('colab-status-text'),
    chatStatus:      document.getElementById('chat-status'),
    chatStatusText:  document.getElementById('chat-status-text'),
    autoToggle:      document.getElementById('auto-toggle'),
    autoInfo:        document.getElementById('auto-info'),
    iterationCount:  document.getElementById('iteration-count'),
    maxIterations:   document.getElementById('max-iterations'),
    stopBtn:         document.getElementById('stop-btn'),
    logContainer:    document.getElementById('log-container'),
    settingMaxIter:  document.getElementById('setting-max-iter'),
    settingExecTimeout: document.getElementById('setting-exec-timeout'),
    settingTotalTimeout: document.getElementById('setting-total-timeout'),
    saveSettings:    document.getElementById('save-settings'),
  };

  // ----- State rendering -----

  function render(state) {
    // F10: Three distinct Colab states — bridge connected / tab open / disconnected
    if (state.colabReady) {
      els.colabStatus.className = 'status-dot connected';
      els.colabStatusText.textContent = 'Connected';
    } else if (state.colabTabRegistered) {
      els.colabStatus.className = 'status-dot pending';
      els.colabStatusText.textContent = 'Tab open (no runtime)';
    } else {
      els.colabStatus.className = 'status-dot disconnected';
      els.colabStatusText.textContent = 'Disconnected';
    }

    // Chat status
    if (state.chatPlatform) {
      els.chatStatus.className = 'status-dot connected';
      els.chatStatusText.textContent = capitalize(state.chatPlatform);
    } else {
      els.chatStatus.className = 'status-dot disconnected';
      els.chatStatusText.textContent = 'No chat tab';
    }

    // Auto-mode
    els.autoToggle.checked = state.autoMode;
    if (state.autoMode && state.loopActive) {
      els.autoInfo.classList.remove('hidden');
      els.iterationCount.textContent = state.loopIteration;
      els.maxIterations.textContent = state.settings.maxIterations;
      // Update progress bar
      var progressFill = document.querySelector('.iteration-progress-fill');
      if (progressFill && state.settings.maxIterations > 0) {
        var pct = Math.min(100, (state.loopIteration / state.settings.maxIterations) * 100);
        progressFill.style.width = pct + '%';
      }
    } else {
      els.autoInfo.classList.add('hidden');
    }

    // Settings
    els.settingMaxIter.value = state.settings.maxIterations;
    els.settingExecTimeout.value = Math.round(state.settings.executionTimeout / 60000);
    els.settingTotalTimeout.value = Math.round(state.settings.totalTimeout / 60000);

    // Log
    renderLog(state.log);
  }

  function renderLog(log) {
    if (!log || log.length === 0) {
      els.logContainer.innerHTML = '<div class="log-empty">No executions yet</div>';
      return;
    }

    els.logContainer.innerHTML = '';
    for (const entry of log) {
      const div = document.createElement('div');
      div.className = `log-entry log-${entry.type || 'info'}`;

      const time = new Date(entry.time);
      const timeStr = time.toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      div.innerHTML = `<span class="log-time">${timeStr}</span>${escapeHtml(entry.message || '')}`;
      els.logContainer.appendChild(div);
    }

    // Scroll to bottom
    els.logContainer.scrollTop = els.logContainer.scrollHeight;
  }

  // ----- Event handlers -----

  els.autoToggle.addEventListener('change', () => {
    chrome.runtime.sendMessage({
      type: MSG.PANEL_SET_AUTO_MODE,
      enabled: els.autoToggle.checked,
    });
  });

  els.stopBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: MSG.PANEL_STOP });
  });

  // F5: Send settings directly to background via message for immediate effect,
  // AND persist to storage for survival across service worker restarts.
  els.saveSettings.addEventListener('click', () => {
    const maxIter = parseInt(els.settingMaxIter.value, 10) || 10;
    const execTimeout = (parseInt(els.settingExecTimeout.value, 10) || 5) * 60 * 1000;
    const totalTimeout = (parseInt(els.settingTotalTimeout.value, 10) || 30) * 60 * 1000;

    const settings = {
      maxIterations: clamp(maxIter, 1, 50),
      executionTimeout: clamp(execTimeout, 60000, 30 * 60 * 1000),
      totalTimeout: clamp(totalTimeout, 5 * 60 * 1000, 120 * 60 * 1000),
    };

    // Send to background for immediate effect
    chrome.runtime.sendMessage({
      type: MSG.PANEL_UPDATE_SETTINGS,
      settings: settings,
    });

    // Also persist to storage (backup for service worker restarts)
    chrome.storage.local.set({
      colabpilotState: {
        autoMode: els.autoToggle.checked,
        settings: settings,
      },
    });

    els.saveSettings.textContent = 'Saved';
    setTimeout(() => els.saveSettings.textContent = 'Save', 1500);
  });

  // ----- Listen for state updates from background -----

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === MSG.PANEL_STATE_UPDATE) {
      render(message.state);
    }
  });

  // ----- Initial state fetch -----

  chrome.runtime.sendMessage({ type: MSG.PANEL_GET_STATE }, (response) => {
    if (response) render(response);
  });

  // ----- Helpers -----

  function capitalize(str) {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }
})();
