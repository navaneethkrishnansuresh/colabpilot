// ColabPilot — Claude content script

(function() {
  'use strict';

  // Teardown previous instance if it exists (handles extension reload:
  // old zombie observers/intervals are cleaned up, fresh init with valid runtime)
  if (window.__colabpilot_claude_teardown) {
    try { window.__colabpilot_claude_teardown(); } catch(e) {}
  }

  var MSG = {
    CODE_DETECTED:      'COLABPILOT_CODE_DETECTED',
    EXECUTE_REQUEST:    'COLABPILOT_EXECUTE_REQUEST',
    CANCEL_EXECUTION:   'COLABPILOT_CANCEL_EXECUTION',
    EXECUTION_RESULT:   'COLABPILOT_EXECUTION_RESULT',
    EXECUTION_PROGRESS: 'COLABPILOT_EXECUTION_PROGRESS',
    REGISTER_CHAT_TAB:  'COLABPILOT_REGISTER_CHAT_TAB',
    AUTO_CONFIRM_REQUEST: 'COLABPILOT_AUTO_CONFIRM_REQUEST',
    AUTO_CONFIRM_RESPONSE:'COLABPILOT_AUTO_CONFIRM_RESPONSE',
  };

  var SEL = {
    input: [
      'div[contenteditable="true"][data-testid="chat-input"]',
      'div.ProseMirror[contenteditable="true"]',
      'fieldset div[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
    ],
    send: [
      'button[aria-label*="Send" i]',
      'fieldset button:has(svg)',
      'button[data-testid="send-message"]',
      'form button[type="submit"]',
    ],
    feedback: [
      'button[aria-label="Give positive feedback"]',
      'button[data-testid="thumbs-up"]',
      'button[aria-label*="Good" i]',
    ],
    streaming: [
      'div[data-is-streaming="true"]',
      'button[aria-label*="Stop" i]',
      '.stop-button',
    ],
    // F16: Removed [class*="artifact"] — too broad, matches any element with "artifact"
    // in any class name. Rely on data-testid selectors which are precise.
    artifact: [
      '[data-testid*="artifact"]',
      '[data-testid*="code-block"]',
      '.code-block',
    ],
  };

  // Claude button position: top-right of the code block, clear of copy button
  var BTN_POS = { top: '8px', right: '64px' };

  var processedBlocks = new WeakSet();
  var requestButtons = new Map();
  var debounceTimer = null;
  var reqCounter = 0;
  var snippetCounter = 0;
  var pendingResults = [];

  function padId(n) { return String(n).padStart(3, '0'); }

  // ----- CSS (shared glass style) -----

  function injectStyles() {
    if (document.getElementById('colabpilot-css')) return;
    var s = document.createElement('style');
    s.id = 'colabpilot-css';
    s.textContent = CSS_TEXT;
    document.head.appendChild(s);
  }

  var LOGO_URL = chrome.runtime.getURL('icons/icon16.png');
  function mkLogo() { var img = document.createElement('img'); img.className = 'cp-logo'; img.src = LOGO_URL; return img; }

  var CSS_TEXT = [
    '@keyframes cp-spin { to { transform: rotate(360deg); } }',
    '@keyframes cp-in { from { opacity:0; transform:translateY(3px); } to { opacity:1; transform:translateY(0); } }',
    '.cp-btn {',
    '  all:unset; box-sizing:border-box; position:absolute; z-index:10;',
    '  padding:3px 10px; height:22px; white-space:nowrap;',
    '  font:600 11px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;',
    '  letter-spacing:0.02em; color:rgba(255,255,255,0.92);',
    '  background:rgba(240,120,0,0.15);',
    '  backdrop-filter:blur(24px) saturate(1.6);',
    '  -webkit-backdrop-filter:blur(24px) saturate(1.6);',
    '  border:0.5px solid rgba(240,120,0,0.25); border-radius:6px;',
    '  cursor:pointer; transition:all 0.18s ease;',
    '  box-shadow:0 1px 6px rgba(240,120,0,0.08),inset 0 0.5px 0 rgba(255,255,255,0.06);',
    '  display:inline-flex; align-items:center; gap:4px;',
    '  animation:cp-in 0.2s ease;',
    '}',
    '.cp-btn:hover { background:rgba(240,120,0,0.30); border-color:rgba(240,120,0,0.45); color:#fff; box-shadow:0 4px 16px rgba(240,120,0,0.18); }',
    '.cp-btn:active { transform:scale(0.97); }',
    '.cp-btn.is-run { background:rgba(240,120,0,0.20); }',
    '.cp-btn.is-run:hover { background:rgba(200,50,50,0.40); border-color:rgba(255,80,80,0.28); }',
    '.cp-btn.is-q { background:rgba(240,120,0,0.08); opacity:0.7; }',
    '.cp-btn.is-done { background:rgba(45,212,160,0.20); border-color:rgba(45,212,160,0.28); pointer-events:none; }',
    '.cp-logo { width:12px; height:12px; border-radius:2px; flex-shrink:0; }',
    '.cp-spin {',
    '  width:10px; height:10px; flex-shrink:0;',
    '  border:1.5px solid rgba(240,120,0,0.3); border-top-color:rgba(255,154,46,0.9);',
    '  border-radius:50%; animation:cp-spin 0.6s linear infinite;',
    '}',
    '.cp-send {',
    '  all:unset; box-sizing:border-box; position:fixed; bottom:90px; right:20px; z-index:10000;',
    '  padding:10px 18px;',
    '  font:600 13px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;',
    '  color:rgba(255,255,255,0.92);',
    '  background:rgba(240,120,0,0.15);',
    '  backdrop-filter:blur(24px) saturate(1.6);',
    '  -webkit-backdrop-filter:blur(24px) saturate(1.6);',
    '  border:0.5px solid rgba(240,120,0,0.25); border-radius:14px;',
    '  cursor:pointer;',
    '  box-shadow:0 8px 32px rgba(0,0,0,0.30),0 0 12px rgba(240,120,0,0.08),inset 0 0.5px 0 rgba(255,255,255,0.06);',
    '  transition:all 0.2s ease; animation:cp-in 0.3s ease;',
    '  display:inline-flex; align-items:center; gap:8px;',
    '}',
    '.cp-send:hover { background:rgba(240,120,0,0.28); border-color:rgba(240,120,0,0.40); transform:translateY(-1px); box-shadow:0 12px 40px rgba(0,0,0,0.40),0 0 20px rgba(240,120,0,0.12); }',
    '.cp-send:active { transform:scale(0.98); }',
  ].join('\n');

  // ----- Selectors -----

  function q(root, list) {
    for (var i = 0; i < list.length; i++) {
      try { var el = root.querySelector(list[i]); if (el) return el; } catch(e) {}
    }
    return null;
  }

  // ----- Code extraction -----

  function extractBlocks(el) {
    var blocks = [];
    var seen = new Set();

    // Standard inline code blocks: <pre><code>...</code></pre>
    var pres = el.querySelectorAll('pre');
    for (var i = 0; i < pres.length; i++) {
      var pre = pres[i];
      if (processedBlocks.has(pre) || seen.has(pre)) continue;
      seen.add(pre);
      var codeEl = pre.querySelector('code');
      var src = codeEl || pre;
      var lang = detectLang(src);
      var code = (src.innerText || src.textContent || '').trim();
      if (!code) continue;
      code = cleanCode(code);
      if (!code) continue;
      blocks.push({ code: code, language: lang, element: pre });
    }

    // Artifact/editor code blocks: detect code inside artifact containers
    for (var s = 0; s < SEL.artifact.length; s++) {
      var artifacts;
      try { artifacts = el.querySelectorAll(SEL.artifact[s]); } catch(e) { continue; }
      for (var a = 0; a < artifacts.length; a++) {
        var artEl = artifacts[a];
        if (processedBlocks.has(artEl) || seen.has(artEl)) continue;
        // Skip if this artifact already had its <pre> blocks extracted above
        var artPre = artEl.querySelector('pre');
        if (artPre && seen.has(artPre)) continue;
        // Try to find code inside the artifact
        var codeSource = artEl.querySelector('pre code') || artEl.querySelector('pre') || artEl.querySelector('code');
        if (!codeSource) {
          // Fallback: look for a div with code-like content (e.g. syntax-highlighted lines)
          var codeDiv = artEl.querySelector('[class*="code"]') || artEl.querySelector('[data-language]');
          if (codeDiv) codeSource = codeDiv;
        }
        if (!codeSource) continue;
        seen.add(artEl);
        var lang = detectLang(codeSource);
        var code = (codeSource.innerText || codeSource.textContent || '').trim();
        if (!code) continue;
        code = cleanCode(code);
        if (!code) continue;
        // Use the artifact element or its <pre> as the button anchor
        var anchor = artEl.querySelector('pre') || artEl;
        if (processedBlocks.has(anchor)) continue;
        blocks.push({ code: code, language: lang, element: anchor });
      }
    }

    return blocks;
  }

  // F15: Only strip first line if it is EXACTLY a language label.
  // Removed single-line regex stripping — caused false positives.
  function cleanCode(text) {
    var lines = text.split('\n');
    var labels = ['python','python3','py','bash','sh','shell','zsh','javascript','js','typescript','ts',
      'ruby','java','go','golang','rust','c','cpp','c++','csharp','c#','r','sql','html','css',
      'json','yaml','yml','xml','markdown','md','perl','php','swift','kotlin','scala','lua',
      'matlab','plaintext','text','txt'];
    if (lines.length > 1 && labels.indexOf(lines[0].trim().toLowerCase()) !== -1) lines.shift();
    while (lines.length) {
      var last = lines[lines.length - 1].trim().toLowerCase();
      if (last === 'copy code' || last === 'copy' || last === '') lines.pop();
      else break;
    }
    return lines.join('\n').trim();
  }

  function detectLang(el) {
    var cls = el.className || '';
    var m = cls.match(/language-(\w+)/);
    if (m) return normLang(m[1]);
    return langFromCode(el.textContent || '');
  }

  function normLang(l) {
    var map = { py:'python', python3:'python', sh:'bash', shell:'bash', zsh:'bash' };
    return map[l.toLowerCase()] || l.toLowerCase();
  }

  function langFromCode(text) {
    if (/^(import |from |def |class |print\()/m.test(text)) return 'python';
    if (/^(#!\s*\/bin\/(ba)?sh|apt-get|pip install|sudo |curl |wget |chmod |mkdir |echo |rm |grep |find )/m.test(text)) return 'bash';
    if (/^!/m.test(text)) return 'bash';
    return 'python';
  }

  // ----- Buttons -----

  function addButton(pre, code, lang, sid) {
    if (processedBlocks.has(pre)) return;
    processedBlocks.add(pre);

    var btn = document.createElement('button');
    btn.className = 'cp-btn';
    btn.dataset.sid = sid;
    btn.appendChild(mkLogo());
    btn.appendChild(document.createTextNode('Run ' + sid));
    btn.style.top = BTN_POS.top;
    btn.style.right = BTN_POS.right;

    btn.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      if (btn.classList.contains('is-run') || btn.classList.contains('is-q')) {
        var rid = btn.dataset.rid;
        if (rid) chrome.runtime.sendMessage({ type: MSG.CANCEL_EXECUTION, requestId: rid });
        resetBtn(btn);
        return;
      }
      var rid = 'cld-' + sid + '-' + Date.now();
      btn.dataset.rid = rid;
      requestButtons.set(rid, btn);
      setRunning(btn);
      chrome.runtime.sendMessage({
        type: MSG.EXECUTE_REQUEST,
        code: code,
        language: lang,
        requestId: rid,
        snippetId: sid,
        codeSnippet: code.split('\n')[0].slice(0, 50),
      });
    });

    var cs = window.getComputedStyle(pre);
    if (cs.position === 'static') pre.style.position = 'relative';
    pre.appendChild(btn);
  }

  // F13: DOM construction instead of innerHTML
  function setRunning(btn) { btn.className = 'cp-btn is-run'; btn.textContent = ''; btn.appendChild(mkLogo()); var s = document.createElement('span'); s.className = 'cp-spin'; btn.appendChild(s); btn.appendChild(document.createTextNode(btn.dataset.sid || '')); }
  function setQueued(btn) { btn.className = 'cp-btn is-q'; btn.textContent = ''; btn.appendChild(mkLogo()); btn.appendChild(document.createTextNode('Queued ' + (btn.dataset.sid || ''))); }
  function setDone(btn) { btn.className = 'cp-btn is-done'; btn.textContent = ''; btn.appendChild(mkLogo()); btn.appendChild(document.createTextNode('Done ' + (btn.dataset.sid || ''))); setTimeout(function() { resetBtn(btn); }, 2000); }
  function resetBtn(btn) { btn.className = 'cp-btn'; btn.textContent = ''; btn.appendChild(mkLogo()); btn.appendChild(document.createTextNode('Run ' + (btn.dataset.sid || ''))); btn.dataset.rid = ''; }

  // ----- Message handling -----

  chrome.runtime.onMessage.addListener(function(msg, sender, respond) {
    if (msg.type === MSG.EXECUTION_PROGRESS) {
      var btn = requestButtons.get(msg.requestId);
      if (btn) {
        if (msg.status === 'running') setRunning(btn);
        else if (msg.status === 'queued') setQueued(btn);
        else if (msg.status === 'done') setDone(btn);
        else resetBtn(btn);
      }
      // F3: Clean up requestButtons entry when execution is terminal
      if (msg.status === 'done' || msg.status === 'cancelled' || msg.status === 'error') {
        requestButtons.delete(msg.requestId);
      }
      respond({ ok: true });
    }
    if (msg.type === MSG.AUTO_CONFIRM_REQUEST) {
      showAutoConfirm(msg);
      respond({ ok: true });
    }
    if (msg.type === MSG.EXECUTION_RESULT) {
      var newResults = msg.results || [];
      for (var r = 0; r < newResults.length; r++) pendingResults.push(newResults[r]);
      var text = formatResults(pendingResults);
      var ids = pendingResults.map(function(r) { return r.snippetId || ''; }).filter(Boolean);
      var idLabel = formatIdLabel(ids);
      if (msg.autoInject) {
        injectAndSubmit(text);
        pendingResults = [];
      } else {
        showSendButton(text, idLabel);
      }
      respond({ ok: true });
    }
    return true;
  });

  // ----- Format results -----

  function formatResults(results) {
    if (!results || !results.length) return '';
    var parts = [];
    if (results.length === 1) {
      parts.push('[ColabPilot \u2014 Colab GPU Result ID:' + (results[0].snippetId || '000') + ']');
      parts.push('I ran your code on Google Colab via the ColabPilot extension. Here is the output:');
      appendResult(parts, results[0].result);
    } else {
      parts.push('[ColabPilot \u2014 ' + results.length + ' Colab GPU Execution Results]');
      parts.push('I ran ' + results.length + ' code blocks on Google Colab via ColabPilot:');
      for (var i = 0; i < results.length; i++) {
        parts.push('', '\u2500\u2500\u2500 ' + (results[i].snippetId || String(i + 1).padStart(3, '0')) + ': ' + (results[i].codeSnippet || 'code') + ' \u2500\u2500\u2500');
        appendResult(parts, results[i].result);
      }
    }
    parts.push('', 'This output is from a live Colab runtime with GPU. Continue based on ' + (results.length === 1 ? 'this result.' : 'these results.'));
    return parts.join('\n');
  }

  function appendResult(parts, r) {
    if (r.executionTime != null) parts.push('Execution time: ' + (r.executionTime / 1000).toFixed(1) + 's');
    if (r.error) parts.push('', 'Error:', '```', r.error, '```');
    if (r.stdout) parts.push('', 'Output:', '```', r.stdout, '```');
    if (r.stderr && !r.error) parts.push('', 'Stderr:', '```', r.stderr, '```');
    if (!r.stdout && !r.stderr && !r.error) parts.push('', '(No output)');
  }

  // F6: Removed dead trunc() function

  // ----- Input injection (Claude — ProseMirror) -----

  function injectAndSubmit(text) {
    // Re-query every time — ProseMirror remounts on conversation switch
    var input = q(document, SEL.input);
    if (!input) return;
    input.focus();

    var clean = text.replace(/[\u200b\u200c\uFEFF]/g, '');
    var sel = window.getSelection();
    var range = document.createRange();
    range.selectNodeContents(input);
    sel.removeAllRanges();
    sel.addRange(range);

    // F12: execCommand('insertText') is deprecated but still the most reliable method
    // for ProseMirror contenteditable in Chrome. Falls back to direct DOM manipulation.
    if (!document.execCommand('insertText', false, clean)) {
      input.textContent = clean;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: clean }));
    }

    setTimeout(function() {
      var btn = q(document, SEL.send);
      if (btn && !btn.disabled) clickSend(btn);
    }, 250);
  }

  function clickSend(btn) {
    ['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function(t) {
      btn.dispatchEvent(new (t.includes('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, composed: true }));
    });
  }

  function formatIdLabel(ids) {
    if (!ids || !ids.length) return '';
    if (ids.length <= 2) return ids.join(', ');
    return ids[0] + ' to ' + ids[ids.length - 1];
  }

  function showSendButton(text, idLabel) {
    var old = document.querySelector('.cp-send');
    if (old) old.remove();
    var btn = document.createElement('button');
    btn.className = 'cp-send';
    btn.textContent = idLabel ? 'Send Results (' + idLabel + ')' : 'Send Results to Chat';
    btn.addEventListener('click', function() {
      injectAndSubmit(text);
      btn.remove();
      pendingResults = [];
    });
    document.body.appendChild(btn);
    setTimeout(function() { if (btn.parentNode) { btn.remove(); pendingResults = []; } }, 30000);
  }

  // ----- Auto-mode confirmation dialog -----

  function showAutoConfirm(msg) {
    var old = document.querySelector('.cp-confirm');
    if (old) old.remove();
    var overlay = document.createElement('div');
    overlay.className = 'cp-confirm';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:100000;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;animation:cp-in 0.2s ease;';
    var box = document.createElement('div');
    box.style.cssText = 'background:#1e1e2e;border:1px solid rgba(240,120,0,0.3);border-radius:12px;padding:20px;max-width:500px;width:90%;max-height:60vh;color:#e0e0e0;font-family:-apple-system,system-ui,sans-serif;font-size:13px;box-shadow:0 20px 60px rgba(0,0,0,0.5);';
    var title = document.createElement('div');
    title.style.cssText = 'font-weight:700;font-size:14px;margin-bottom:12px;color:rgba(240,120,0,0.9);';
    title.textContent = 'ColabPilot — Auto-mode: Confirm Execution';
    box.appendChild(title);
    var info = document.createElement('div');
    info.style.cssText = 'margin-bottom:8px;color:#aaa;font-size:12px;';
    info.textContent = 'ID: ' + (msg.snippetId || '???') + ' | Language: ' + (msg.language || 'python');
    box.appendChild(info);
    var pre = document.createElement('pre');
    pre.style.cssText = 'background:#111;border-radius:8px;padding:12px;overflow:auto;max-height:200px;font-size:12px;line-height:1.5;color:#d4d4d4;white-space:pre-wrap;word-break:break-all;margin:0 0 16px;';
    pre.textContent = (msg.code || '').slice(0, 2000) + (msg.code && msg.code.length > 2000 ? '\n... (truncated)' : '');
    box.appendChild(pre);
    var btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';
    var denyBtn = document.createElement('button');
    denyBtn.style.cssText = 'padding:8px 16px;border-radius:8px;border:1px solid #555;background:transparent;color:#ccc;cursor:pointer;font-size:13px;';
    denyBtn.textContent = 'Skip';
    denyBtn.onclick = function() { overlay.remove(); chrome.runtime.sendMessage({ type: MSG.AUTO_CONFIRM_RESPONSE, confirmed: false, snippetId: msg.snippetId }); };
    var okBtn = document.createElement('button');
    okBtn.style.cssText = 'padding:8px 16px;border-radius:8px;border:none;background:rgba(240,120,0,0.8);color:#fff;cursor:pointer;font-weight:600;font-size:13px;';
    okBtn.textContent = 'Run';
    okBtn.onclick = function() { overlay.remove(); chrome.runtime.sendMessage({ type: MSG.AUTO_CONFIRM_RESPONSE, confirmed: true, code: msg.code, language: msg.language, snippetId: msg.snippetId }); };
    btns.appendChild(denyBtn);
    btns.appendChild(okBtn);
    box.appendChild(btns);
    overlay.appendChild(box);
    overlay.addEventListener('click', function(e) { if (e.target === overlay) { overlay.remove(); chrome.runtime.sendMessage({ type: MSG.AUTO_CONFIRM_RESPONSE, confirmed: false, snippetId: msg.snippetId }); } });
    document.body.appendChild(overlay);
    setTimeout(function() { if (overlay.parentNode) { overlay.remove(); chrome.runtime.sendMessage({ type: MSG.AUTO_CONFIRM_RESPONSE, confirmed: false, snippetId: msg.snippetId }); } }, 30000);
  }

  // ----- Assistant detection -----

  function hasCodeContent(el) {
    if (el.querySelector('pre code')) return true;
    // Also check for artifact/editor code blocks
    for (var i = 0; i < SEL.artifact.length; i++) {
      try { if (el.querySelector(SEL.artifact[i])) return true; } catch(e) {}
    }
    return false;
  }

  function findAssistantContainers() {
    var btns = document.querySelectorAll('button[aria-label="Give positive feedback"], button[data-testid="thumbs-up"]');
    var containers = [];
    var seen = new Set();
    for (var b = 0; b < btns.length; b++) {
      var el = btns[b].parentElement;
      for (var d = 0; d < 8 && el; d++) {
        if (hasCodeContent(el) && !seen.has(el)) {
          seen.add(el);
          containers.push(el);
          break;
        }
        el = el.parentElement;
      }
    }
    return containers;
  }

  function processVisible() {
    // Scan standard assistant message containers
    var containers = findAssistantContainers();
    for (var c = 0; c < containers.length; c++) {
      var blocks = extractBlocks(containers[c]);
      for (var i = 0; i < blocks.length; i++) {
        var sid = padId(++snippetCounter);
        addButton(blocks[i].element, blocks[i].code, blocks[i].language, sid);
        chrome.runtime.sendMessage({ type: MSG.CODE_DETECTED, code: blocks[i].code, language: blocks[i].language, snippetId: sid, codeSnippet: blocks[i].code.split('\n')[0].slice(0, 50), platform: 'claude' });
      }
    }

    // Scan artifact panels (may exist outside message flow as a side panel)
    for (var s = 0; s < SEL.artifact.length; s++) {
      var artifacts;
      try { artifacts = document.querySelectorAll(SEL.artifact[s]); } catch(e) { continue; }
      for (var a = 0; a < artifacts.length; a++) {
        var artEl = artifacts[a];
        if (processedBlocks.has(artEl)) continue;
        var codeSource = artEl.querySelector('pre code') || artEl.querySelector('pre') || artEl.querySelector('code');
        if (!codeSource) {
          var codeDiv = artEl.querySelector('[class*="code"]') || artEl.querySelector('[data-language]');
          if (codeDiv) codeSource = codeDiv;
        }
        if (!codeSource) continue;
        var anchor = artEl.querySelector('pre') || artEl;
        if (processedBlocks.has(anchor)) continue;
        var lang = detectLang(codeSource);
        var code = (codeSource.innerText || codeSource.textContent || '').trim();
        if (!code) continue;
        code = cleanCode(code);
        if (!code) continue;
        var sid = padId(++snippetCounter);
        addButton(anchor, code, lang, sid);
        chrome.runtime.sendMessage({ type: MSG.CODE_DETECTED, code: code, language: lang, snippetId: sid, codeSnippet: code.split('\n')[0].slice(0, 50), platform: 'claude' });
      }
    }
  }

  function isStreaming() {
    if (q(document, SEL.streaming)) return true;
    var sendBtn = q(document, SEL.send);
    return sendBtn && sendBtn.disabled;
  }

  // ----- Observer -----

  var obs = new MutationObserver(function() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function() { debounceTimer = null; if (!isStreaming()) processVisible(); }, 600);
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  setTimeout(processVisible, 1000);

  // Periodic rescan: catch lazy-loaded content, scroll-revealed old messages, and any missed blocks
  // F14: Skip if debounce timer is pending (observer already scheduled a scan)
  var periodicTimer = setInterval(function() {
    if (!isStreaming() && !debounceTimer) processVisible();
  }, 3000);

  // ----- Init -----

  injectStyles();
  chrome.runtime.sendMessage({ type: MSG.REGISTER_CHAT_TAB, platform: 'claude' }).catch(function() {});

  // Re-register periodically — handles MV3 service worker restarts losing state
  var registerTimer = setInterval(function() {
    chrome.runtime.sendMessage({ type: MSG.REGISTER_CHAT_TAB, platform: 'claude' }).catch(function() {});
  }, 30000);

  // Store teardown for re-initialization after extension reload
  window.__colabpilot_claude_teardown = function() {
    obs.disconnect();
    clearInterval(periodicTimer);
    clearInterval(registerTimer);
    var btns = document.querySelectorAll('.cp-btn, .cp-send');
    for (var i = 0; i < btns.length; i++) btns[i].remove();
  };

  console.log('[ColabPilot] Claude loaded');
})();
