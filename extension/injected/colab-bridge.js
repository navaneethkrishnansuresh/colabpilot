// ColabPilot — MAIN world script injected into Colab OUTPUT IFRAME.
// Checks for google.colab.kernel, polls for registered callbacks, handles RPC.

(function() {
  'use strict';

  const PM = {
    EXECUTE:      'COLABPILOT_EXECUTE',
    RESULT:       'COLABPILOT_RESULT',
    BRIDGE_READY: 'COLABPILOT_BRIDGE_READY',
    PING:         'COLABPILOT_PING',
    PONG:         'COLABPILOT_PONG',
  };

  // Security: use self-origin for postMessage instead of wildcard '*'
  const SELF_ORIGIN = location.origin;

  let bridgeReady = false;

  // ----- Step 1: Wait for google.colab.kernel to exist -----
  // Bail out fast if this isn't a Colab output iframe.

  async function waitForKernelAPI() {
    // Quick check — if google.colab.kernel exists already, proceed
    if (hasKernel()) return true;

    // Wait up to 10 seconds for Colab to inject the API
    for (let i = 0; i < 10; i++) {
      await sleep(1000);
      if (hasKernel()) return true;
    }

    // Not a Colab output iframe with kernel access — bail out silently
    return false;
  }

  function hasKernel() {
    return (typeof google !== 'undefined' &&
            google.colab &&
            google.colab.kernel &&
            typeof google.colab.kernel.invokeFunction === 'function');
  }

  // ----- Step 2: Poll for the Python bridge callbacks -----

  async function waitForBridge() {
    console.log('[ColabPilot] Kernel API found. Polling for Python bridge callbacks...');
    const maxAttempts = 180; // 3 minutes
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const raw = await google.colab.kernel.invokeFunction('colabpilot_ping', [], {});
        const data = parseResult(raw);
        if (data && data.status === 'ready') {
          bridgeReady = true;
          window.postMessage({ type: PM.BRIDGE_READY }, SELF_ORIGIN);
          console.log('[ColabPilot] Bridge connected to Python runtime!');
          return;
        }
      } catch (e) {
        if (i < 3 || i % 15 === 0) {
          console.log('[ColabPilot] Ping attempt ' + (i + 1) + ' failed:', e.message || e);
        }
      }
      await sleep(1000);
    }
    console.warn('[ColabPilot] Setup cell not detected after 3 minutes.');
  }

  // ----- Parse invokeFunction response -----

  function parseResult(raw) {
    try {
      // Format 1: IPython.display.JSON — already a parsed object
      if (raw && raw.data && raw.data['application/json'] != null) {
        var val = raw.data['application/json'];
        if (typeof val === 'object') return val;
        if (typeof val === 'string') return JSON.parse(val);
      }

      // Format 2: Plain string return — Python repr in text/plain
      if (raw && raw.data && raw.data['text/plain'] != null) {
        var text = raw.data['text/plain'];
        if ((text.startsWith("'") && text.endsWith("'")) ||
            (text.startsWith('"') && text.endsWith('"'))) {
          text = text.slice(1, -1);
        }
        text = text.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\"/g, '"');
        return JSON.parse(text);
      }

      // Format 3: Raw object
      if (raw && typeof raw === 'object' && ('status' in raw || 'stdout' in raw)) {
        return raw;
      }

      // Format 4: JSON string
      if (typeof raw === 'string') {
        return JSON.parse(raw);
      }
    } catch (parseErr) {
      console.error('[ColabPilot] Failed to parse RPC response:', parseErr.message);
      return { stdout: '', stderr: '', error: 'Failed to parse response: ' + parseErr.message };
    }

    throw new Error('Unknown response format');
  }

  // ----- Handle messages from content script -----

  window.addEventListener('message', async function(event) {
    if (event.source !== window) return;
    // Security: verify message origin matches this frame's origin
    if (event.origin !== SELF_ORIGIN) return;

    if (event.data && event.data.type === PM.EXECUTE) {
      await executeCode(event.data.code, event.data.language, event.data.requestId);
    }

    if (event.data && event.data.type === PM.PING) {
      if (bridgeReady) {
        try {
          var raw = await google.colab.kernel.invokeFunction('colabpilot_ping', [], {});
          var data = parseResult(raw);
          if (data && data.status === 'ready') {
            window.postMessage({ type: PM.PONG }, SELF_ORIGIN);
            return;
          }
        } catch (e) {
          console.warn('[ColabPilot] Ping failed:', e.message);
        }
      }
    }
  });

  async function executeCode(code, language, requestId) {
    if (!bridgeReady) {
      window.postMessage({
        type: PM.RESULT,
        requestId: requestId,
        result: { stdout: '', stderr: '', error: 'Bridge not ready. Run the setup cell.' },
      }, SELF_ORIGIN);
      return;
    }

    try {
      console.log('[ColabPilot] Executing ' + (language || 'python') + ' (' + code.length + ' chars)');
      var raw = await google.colab.kernel.invokeFunction(
        'colabpilot_execute', [code, language || 'python'], {}
      );
      var result = parseResult(raw);
      window.postMessage({ type: PM.RESULT, requestId: requestId, result: result }, SELF_ORIGIN);
    } catch (err) {
      window.postMessage({
        type: PM.RESULT,
        requestId: requestId,
        result: { stdout: '', stderr: '', error: 'RPC error: ' + (err.message || err) },
      }, SELF_ORIGIN);
    }
  }

  function sleep(ms) {
    return new Promise(function(resolve) { setTimeout(resolve, ms); });
  }

  // ----- Start -----

  async function main() {
    var kernelAvailable = await waitForKernelAPI();
    if (!kernelAvailable) return; // Not a Colab output iframe, exit silently
    await waitForBridge();
  }

  main();
})();
