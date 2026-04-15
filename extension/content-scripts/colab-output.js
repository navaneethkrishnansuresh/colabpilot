// ColabPilot — Content script for Colab OUTPUT IFRAMES (*.googleusercontent.com).
//
// Key insight: google.colab.kernel.invokeFunction only works in output iframes
// where the "main frame port" has been configured. This port is set up by Colab
// only when a cell actually produces output. Pre-loaded empty iframes don't have it.
//
// Solution: The Python setup cell uses eval_js() to insert a DOM marker
// (<div id="colabpilot-ready">) into its output iframe. We watch for this marker.
// When found, we know the port is configured and can safely inject the bridge.

(function() {
  'use strict';

  const MSG = {
    COLAB_EXECUTE:      'COLABPILOT_COLAB_EXECUTE',
    COLAB_RESULT:       'COLABPILOT_COLAB_RESULT',
    COLAB_BRIDGE_READY: 'COLABPILOT_BRIDGE_READY',
    COLAB_BRIDGE_LOST:  'COLABPILOT_BRIDGE_LOST',
    COLAB_PING:         'COLABPILOT_PING',
    COLAB_PONG:         'COLABPILOT_PONG',
  };

  const PM = {
    EXECUTE:      'COLABPILOT_EXECUTE',
    RESULT:       'COLABPILOT_RESULT',
    BRIDGE_READY: 'COLABPILOT_BRIDGE_READY',
    PING:         'COLABPILOT_PING',
    PONG:         'COLABPILOT_PONG',
  };

  // Only proceed on Colab output iframe URLs
  if (!location.hostname.includes('googleusercontent.com')) {
    return;
  }

  // Security: use self-origin for postMessage instead of wildcard '*'
  var SELF_ORIGIN = location.origin;

  console.log('[ColabPilot] colab-output.js loaded in:', location.hostname);

  let bridgeActive = false;
  let bridgeInjected = false;

  // ----- Watch for the marker from the Python setup cell -----

  function checkForMarker() {
    return document.getElementById('colabpilot-ready');
  }

  function startWatching() {
    // Check if marker already exists (setup cell ran before this script loaded)
    if (checkForMarker()) {
      console.log('[ColabPilot] Marker found immediately — injecting bridge');
      injectBridge();
      return;
    }

    // Watch for marker to appear
    console.log('[ColabPilot] Watching for setup cell marker...');
    const observer = new MutationObserver(function() {
      if (checkForMarker()) {
        console.log('[ColabPilot] Marker detected — injecting bridge');
        observer.disconnect();
        injectBridge();
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    // Also poll periodically as a fallback (MutationObserver can miss some updates)
    var pollCount = 0;
    var pollInterval = setInterval(function() {
      pollCount++;
      if (checkForMarker()) {
        console.log('[ColabPilot] Marker found via poll — injecting bridge');
        clearInterval(pollInterval);
        observer.disconnect();
        injectBridge();
      }
      if (pollCount > 300) { // 5 minutes
        clearInterval(pollInterval);
        observer.disconnect();
      }
    }, 1000);
  }

  // ----- Inject the bridge -----

  function injectBridge() {
    if (bridgeInjected) return;
    bridgeInjected = true;

    var script = document.createElement('script');
    script.src = chrome.runtime.getURL('injected/colab-bridge.js');
    script.onload = function() {
      console.log('[ColabPilot] Bridge script injected into active output iframe');
      script.remove();
    };
    script.onerror = function(e) {
      console.error('[ColabPilot] Failed to inject bridge script:', e);
    };
    (document.head || document.documentElement).appendChild(script);
  }

  // ----- Relay: page (MAIN world) → background -----

  window.addEventListener('message', function(event) {
    if (event.source !== window) return;
    // Security: verify message origin matches this frame's origin
    if (event.origin !== SELF_ORIGIN) return;
    var type = (event.data || {}).type;

    if (type === PM.BRIDGE_READY) {
      bridgeActive = true;
      console.log('[ColabPilot] Bridge ready — this frame is the active bridge');
      chrome.runtime.sendMessage({ type: MSG.COLAB_BRIDGE_READY }).catch(function() {});
    }

    if (type === PM.RESULT && bridgeActive) {
      chrome.runtime.sendMessage({
        type: MSG.COLAB_RESULT,
        result: event.data.result,
      }).catch(function() {});
    }

    if (type === PM.PONG && bridgeActive) {
      chrome.runtime.sendMessage({ type: MSG.COLAB_PONG }).catch(function() {});
    }
  });

  // ----- Relay: background → page (MAIN world) -----

  chrome.runtime.onMessage.addListener(function(message, sender, sendResponse) {
    if (!bridgeActive) return;

    if (message.type === MSG.COLAB_EXECUTE) {
      window.postMessage({
        type: PM.EXECUTE,
        code: message.code,
        language: message.language,
        requestId: message.requestId || Date.now(),
      }, SELF_ORIGIN);
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === MSG.COLAB_PING) {
      window.postMessage({ type: PM.PING }, SELF_ORIGIN);

      var timeout = setTimeout(function() {
        bridgeActive = false;
        chrome.runtime.sendMessage({ type: MSG.COLAB_BRIDGE_LOST }).catch(function() {});
      }, 5000);

      var handler = function(event) {
        if (event.source === window && event.data && event.data.type === PM.PONG) {
          clearTimeout(timeout);
          window.removeEventListener('message', handler);
        }
      };
      window.addEventListener('message', handler);

      sendResponse({ ok: true });
      return true;
    }
  });

  // ----- Start watching -----
  startWatching();
})();
