// ColabPilot — MAIN world script for Colab main page.
// Creates visible code cells when code is executed via the extension.
// Declared in manifest.json with "world": "MAIN" to bypass CSP
// and access the global monaco editor API.

(function() {
  'use strict';

  console.log('[ColabPilot] Cell creator loaded (MAIN world)');

  var editorCountAtStart = 0;

  window.addEventListener('message', function(event) {
    if (event.source !== window) return;
    if (event.data && event.data.type === 'COLABPILOT_CREATE_CELL') {
      createCell(event.data.code, event.data.snippetId);
    }
  });

  function createCell(code, snippetId) {
    console.log('[ColabPilot] Creating cell for', snippetId, '(' + code.length + ' chars)');

    editorCountAtStart = getEditorCount();

    // Colab uses Shadow DOM web components — document.querySelectorAll('button')
    // returns nothing. But the toolbar host element is in the light DOM.
    var addCodeBtn = document.querySelector('#toolbar-add-code');
    if (!addCodeBtn) {
      console.warn('[ColabPilot] #toolbar-add-code not found');
      window.postMessage({ type: 'COLABPILOT_CELL_RESULT', success: false, snippetId: snippetId }, '*');
      return;
    }

    addCodeBtn.click();

    waitForNewEditor(function(found) {
      if (!found) {
        console.warn('[ColabPilot] New editor not detected after click');
        window.postMessage({ type: 'COLABPILOT_CELL_RESULT', success: false, snippetId: snippetId }, '*');
        return;
      }

      // Small delay for Monaco to fully initialize the new editor
      setTimeout(function() {
        var ok = setEditorContent(code);
        console.log('[ColabPilot] Cell ' + snippetId + ':', ok ? 'code set' : 'failed to set code');
        window.postMessage({ type: 'COLABPILOT_CELL_RESULT', success: ok, snippetId: snippetId }, '*');
      }, 300);
    });
  }

  function getEditorCount() {
    if (typeof monaco !== 'undefined' && monaco.editor && monaco.editor.getEditors) {
      return monaco.editor.getEditors().length;
    }
    return 0;
  }

  function waitForNewEditor(callback) {
    var attempts = 0;
    var interval = setInterval(function() {
      attempts++;
      if (attempts > 40) { // 4 seconds max
        clearInterval(interval);
        callback(false);
        return;
      }
      if (getEditorCount() > editorCountAtStart) {
        clearInterval(interval);
        callback(true);
      }
    }, 100);
  }

  function setEditorContent(code) {
    if (typeof monaco === 'undefined' || !monaco.editor || !monaco.editor.getEditors) {
      console.warn('[ColabPilot] monaco.editor not available');
      return false;
    }
    var editors = monaco.editor.getEditors();
    if (editors.length === 0) {
      console.warn('[ColabPilot] No Monaco editors found');
      return false;
    }
    var lastEditor = editors[editors.length - 1];
    lastEditor.setValue(code);
    lastEditor.focus();
    return true;
  }
})();
