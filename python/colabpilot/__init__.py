"""
ColabPilot — Bridge Google Colab GPU to LLM chat UIs.

Usage (in a Google Colab cell):

    !pip install colabpilot
    import colabpilot
    colabpilot.connect()

That's it. The ColabPilot Chrome extension will detect the bridge
and start routing code from ChatGPT / Claude / Gemini to this runtime.
"""

from colabpilot.bridge import connect, execute, ping, clear_namespace

__version__ = "0.1.0"
__all__ = ["connect", "execute", "ping", "clear_namespace"]
