// ColabPilot — Colab MAIN PAGE content script (ISOLATED world).
// Registers the Colab tab with the background service worker.
//
// Cell creation is handled directly by background.js via chrome.scripting.executeScript.
// RPC execution is handled by colab-output.js (output iframe).

(function() {
  'use strict';

  // Teardown previous instance if it exists (handles extension reload)
  if (window.__colabpilot_colab_teardown) {
    try { window.__colabpilot_colab_teardown(); } catch(e) {}
  }

  chrome.runtime.sendMessage({ type: 'COLABPILOT_REGISTER_COLAB_TAB' }).catch(function() {});

  // Re-register periodically — handles MV3 service worker restarts losing state
  var registerTimer = setInterval(function() {
    chrome.runtime.sendMessage({ type: 'COLABPILOT_REGISTER_COLAB_TAB' }).catch(function() {});
  }, 30000);

  window.__colabpilot_colab_teardown = function() {
    clearInterval(registerTimer);
  };

  console.log('[ColabPilot] Colab main page content script loaded');
})();
