<p align="center">
  <img src="extension/icons/icon128.png" alt="ColabPilot Logo" width="100" />
</p>

<h1 align="center">ColabPilot</h1>

<p align="center">
  <strong>Run AI-generated code on Google Colab GPU, right from your chat.</strong>
</p>

<p align="center">
  <a href="https://pypi.org/project/colabpilot/"><img src="https://img.shields.io/pypi/v/colabpilot?color=orange&label=PyPI" alt="PyPI" /></a>
  <a href="https://github.com/navaneethks/colabpilot/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Manifest-V3-green" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Chrome-Extension-yellow?logo=googlechrome&logoColor=white" alt="Chrome Extension" />
  <img src="https://img.shields.io/badge/Python-3.8+-blue?logo=python&logoColor=white" alt="Python 3.8+" />
  <img src="https://img.shields.io/badge/ChatGPT-Supported-10a37f?logo=openai&logoColor=white" alt="ChatGPT" />
  <img src="https://img.shields.io/badge/Claude-Supported-d4a27f?logo=anthropic&logoColor=white" alt="Claude" />
  <img src="https://img.shields.io/badge/Gemini-Supported-4285f4?logo=google&logoColor=white" alt="Gemini" />
  <img src="https://img.shields.io/badge/Google_Colab-GPU-f9ab00?logo=googlecolab&logoColor=white" alt="Google Colab" />
</p>

---

ColabPilot is an open source Chrome extension that bridges AI chat platforms with Google Colab GPU execution. It detects code blocks in ChatGPT, Claude, and Gemini, runs them on your Colab notebook with one click, captures the output, and feeds it back into the conversation. No API keys, no tunnels, no servers.

## Supported Chat Platforms

| Platform | URL | Status |
|----------|-----|--------|
| **ChatGPT** | chatgpt.com | Fully supported |
| **Claude** | claude.ai | Fully supported |
| **Gemini** | gemini.google.com | Fully supported |

All three platforms support manual execution, auto-mode, and result injection.

## Quick Start

### Step 1: Install the Chrome Extension

**Option A: Chrome Web Store** (coming soon)

**Option B: Load Unpacked (Developer Mode)**

1. Download or clone this repository
   ```bash
   git clone https://github.com/navaneethks/colabpilot.git
   ```
2. Open Chrome and go to `chrome://extensions/`
3. Turn on **Developer mode** (toggle in the top right corner)
4. Click **Load unpacked**
5. Select the `extension` folder inside the cloned repo
6. Pin the ColabPilot extension to your toolbar for easy access

### Step 2: Set Up the Colab Bridge

Open any Google Colab notebook and run this in a cell:

```python
!pip install colabpilot
import colabpilot
colabpilot.connect()
```

You should see:
```
ColabPilot bridge ready
Python 3.x.x
Extension bridge marker set.
```

That's it. Keep this Colab tab open.

### Step 3: Start Using It

1. Open **ChatGPT**, **Claude**, or **Gemini** in another tab
2. Ask the AI to write some code (for example: "write code to check if GPU is available in PyTorch")
3. An orange **Run** button appears on each code block
4. Click it. The code runs on your Colab GPU.
5. A **Send Results** button appears with the output
6. Click it to paste the result back into the chat
7. The AI can now see the output and continue from there

> **Important:** If buttons don't appear after installing the extension, **reload the chat tab**. The extension needs a fresh page load to inject its content scripts.

## Auto-Mode

Auto-mode creates a fully autonomous loop between the AI and Colab. Instead of clicking buttons manually, the extension automatically detects code blocks, executes them, and feeds the results back into the chat. The AI sees the output, writes more code if needed, and the cycle continues.

This is useful for iterative workflows like:
- Training a model and adjusting hyperparameters based on results
- Debugging code across multiple rounds
- Running multi-step data pipelines
- Exploring a dataset with follow-up queries

### How to Enable Auto-Mode

1. Click the ColabPilot icon in your toolbar to open the **side panel**
2. Toggle **Auto-mode** on
3. Start a conversation with the AI and ask it to do something that requires iteration
4. Sit back. The extension handles the rest.

### Safety Limits

Auto-mode has built-in safety limits to prevent runaway loops:

| Setting | Default | What It Does |
|---------|---------|--------------|
| Max iterations | 10 | Stops after this many code/execute/result cycles |
| Execution timeout | 5 minutes | Cancels any single execution that takes too long |
| Total timeout | 30 minutes | Stops the entire auto-mode session after this time |

All limits are configurable in the side panel settings.

### Stopping Auto-Mode

You can stop auto-mode at any time by:
- Toggling it off in the side panel
- Clicking the **Stop** button
- Closing the Colab tab

## How It Works

```
ChatGPT / Claude / Gemini   -->  Chrome Extension  -->  Google Colab (GPU)
    code blocks detected          routes execution        runs your code
    output injected back    <--   coordinates flow   <--  returns results
```

ColabPilot uses Colab's built-in JavaScript-to-Python RPC system (`google.colab.kernel.invokeFunction`). This is the same mechanism Colab uses internally for features like `google.colab.files` and `google.colab.auth`. No HTTP server, no ngrok tunnels, no API keys.

The Python bridge (`colabpilot.connect()`) registers two RPC callbacks:
- `colabpilot_execute` - runs code and captures stdout, stderr, and errors
- `colabpilot_ping` - heartbeat to confirm the bridge is alive

Variables persist across executions in a shared namespace, so you can build on previous results just like in a normal notebook.

## Troubleshooting

### Buttons don't appear on code blocks

- Make sure the extension is enabled in `chrome://extensions/`
- **Reload the chat tab** after installing or updating the extension. The content scripts need a fresh page load to inject.
- Wait for the AI to finish streaming its response. Buttons appear after the response is complete, not during streaming.

### Side panel shows "Disconnected"

- The Colab tab may have been closed or the runtime disconnected
- Go back to your Colab tab and re-run the setup cell:
  ```python
  import colabpilot
  colabpilot.connect()
  ```
- Make sure the Colab runtime is still active (check Runtime > Manage sessions)

### "Colab tab not open" error

- You need at least one Colab tab open with the bridge running
- The extension auto-detects the Colab tab. If it doesn't, reload the Colab page.

### Auto-mode stops unexpectedly

Open the side panel and check the execution log. Common reasons:
- **Max iterations reached** - increase the limit in settings
- **Execution timeout** - a single cell took longer than 5 minutes
- **Total timeout** - the session exceeded 30 minutes
- **Colab disconnected** - the runtime went idle or crashed. Reconnect and run `colabpilot.connect()` again.

### Extension doesn't detect the chat platform

ColabPilot only works on these exact URLs:
- `https://chatgpt.com/*`
- `https://chat.openai.com/*` (legacy ChatGPT URL)
- `https://claude.ai/*`
- `https://gemini.google.com/*`

**Reload the page** after installing the extension. If it still doesn't work, check `chrome://extensions/` and make sure ColabPilot is enabled without errors.

### Output seems incomplete

- Very large outputs are capped at 100KB for safety
- Rich outputs (DataFrames, plots, HTML) are read from Colab's output iframes automatically
- If output is missing, check the Colab notebook directly for the full result

## Project Structure

```
colabpilot/
├── README.md
├── LICENSE
├── .gitignore
├── extension/                        # Chrome Extension (load this folder in Chrome)
│   ├── manifest.json                 # Chrome Extension Manifest V3
│   ├── background.js                 # Service worker: routing, auto-mode, keepalive
│   ├── Pilot.png                     # Brand logo
│   ├── content-scripts/
│   │   ├── chatgpt.js                # ChatGPT code detection and button injection
│   │   ├── claude.js                 # Claude code detection and button injection
│   │   ├── gemini.js                 # Gemini code detection and button injection
│   │   ├── colab.js                  # Colab tab registration
│   │   └── colab-output.js           # Colab output iframe bridge relay
│   ├── injected/
│   │   ├── colab-bridge.js           # MAIN world: RPC to Python kernel
│   │   └── colab-cells.js            # MAIN world: cell creation helpers
│   ├── panel/
│   │   ├── panel.html                # Side panel UI
│   │   ├── panel.js                  # Side panel logic
│   │   └── panel.css                 # Side panel styles
│   └── icons/
│       ├── icon16.png
│       ├── icon48.png
│       └── icon128.png
└── python/                           # PyPI package (pip install colabpilot)
    ├── pyproject.toml
    ├── README.md
    └── colabpilot/
        ├── __init__.py
        └── bridge.py
```

No build step. No bundler. No framework. Plain JavaScript.

## Limitations

- Requires an open Google Colab tab with the bridge running
- Colab free tier has GPU time limits (you can upgrade to Colab Pro for more)
- Only Python and Bash code execution are supported
- Chat platform DOM structures can change with updates. ColabPilot uses fallback selector chains to handle this, but major UI overhauls may require updates.

## Contributing

Contributions are welcome! Here's how to get started:

1. **Fork** the repository
2. **Clone** your fork
   ```bash
   git clone https://github.com/YOUR_USERNAME/colabpilot.git
   cd colabpilot
   ```
3. **Load the extension** in Chrome by pointing to the `extension/` folder
4. **Make your changes** and test them
5. **Submit a pull request** with a clear description of what you changed and why

### Areas Where Help Is Appreciated

- Adding support for new chat platforms
- Improving code block detection for edge cases
- UI/UX improvements to the side panel
- Better error messages and user feedback
- Documentation and tutorials
- Testing across different Colab runtime configurations

### Guidelines

- Keep it simple. No build tools, no bundlers, no transpilers.
- Test on all three chat platforms before submitting
- Follow the existing code style (vanilla JS, var declarations in content scripts)
- One pull request per feature or fix

## Privacy

ColabPilot does not collect, store, or transmit any user data. All communication happens locally between your browser tabs using Chrome's built-in messaging API. No analytics, no tracking, no external servers.

## License

MIT License. See [LICENSE](LICENSE) for details.

---

<p align="center">
  <sub>Built for developers who want GPU execution without leaving their AI chat.</sub>
</p>
