"""
ColabPilot Bridge — registers RPC callbacks with Google Colab's output system.

The Chrome extension calls these callbacks via google.colab.kernel.invokeFunction().
"""

import sys
import traceback
import contextlib
import shlex
from io import StringIO

import IPython.display

# Maximum code size to prevent denial-of-service via huge payloads
MAX_CODE_LENGTH = 1_000_000  # 1 MB

# Shared namespace persists variables across executions.
# Restricted __builtins__ removes dangerous functions while keeping
# standard Python functionality intact for data science workflows.
_safe_builtins = {k: v for k, v in __builtins__.items()} if isinstance(__builtins__, dict) else {k: getattr(__builtins__, k) for k in dir(__builtins__)}

# Remove builtins that enable direct code execution from strings or
# unrestricted file system access — exec()/eval() within user code
# would bypass any future sandboxing.
_blocked_builtins = {"eval", "exec", "compile", "__import__"}
for _b in _blocked_builtins:
    _safe_builtins.pop(_b, None)

# Provide a safe import that blocks known-dangerous modules
_BLOCKED_MODULES = frozenset({
    "ctypes", "ctypes.util",
    "pty", "antigravity",
})


def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    """Import wrapper that blocks known-dangerous modules."""
    if name in _BLOCKED_MODULES:
        raise ImportError(
            f"Module '{name}' is blocked by ColabPilot for security. "
            "If you need this module, run the code directly in a Colab cell."
        )
    import builtins
    return builtins.__import__(name, globals, locals, fromlist, level)


_safe_builtins["__import__"] = _safe_import

_exec_namespace = {
    "__name__": "__colabpilot__",
    "__builtins__": _safe_builtins,
}


def _colabpilot_input(prompt=""):
    """Replacement for input() — not available in remote execution."""
    raise RuntimeError(
        f"input('{prompt}') is not supported via ColabPilot remote execution. "
        "Replace input() calls with hardcoded values for testing."
    )


_exec_namespace["input"] = _colabpilot_input


def clear_namespace():
    """Reset the execution namespace, clearing all user-defined variables."""
    preserved = {"__name__", "__builtins__", "input"}
    keys_to_remove = [k for k in _exec_namespace if k not in preserved]
    for k in keys_to_remove:
        del _exec_namespace[k]


def ping():
    """Heartbeat callback — confirms the bridge is alive."""
    return IPython.display.JSON({"status": "ready"})


def execute(code, language="python"):
    """
    Execute code and return captured stdout, stderr, and any error.
    Cell creation is handled by the Chrome extension (colab-cells.js).
    """
    if not isinstance(code, str) or not isinstance(language, str):
        return IPython.display.JSON({
            "stdout": "",
            "stderr": "",
            "error": "Invalid input: code and language must be strings.",
        })

    if len(code) > MAX_CODE_LENGTH:
        return IPython.display.JSON({
            "stdout": "",
            "stderr": "",
            "error": f"Code too large ({len(code)} bytes). Maximum is {MAX_CODE_LENGTH} bytes.",
        })

    # Handle IPython ! prefix shell commands (e.g., !nvidia-smi, !pip install)
    if language == "python" and code.lstrip().startswith("!"):
        language = "bash"
        code = code.lstrip()[1:]

    stdout_buf = StringIO()
    stderr_buf = StringIO()
    error_msg = None

    try:
        if language == "bash":
            import subprocess
            # Use shell=False with shlex.split for safer command execution.
            # Falls back to shell=True only for commands that require shell
            # features (pipes, redirects, globbing, &&/||, etc.).
            shell_chars = set("|&;<>()$`\"' \t\n*?[#~=%!")
            needs_shell = any(c in code for c in shell_chars)
            if needs_shell:
                proc = subprocess.run(
                    code,
                    shell=True,
                    capture_output=True,
                    text=True,
                    timeout=300,
                )
            else:
                try:
                    args = shlex.split(code)
                except ValueError:
                    args = None
                if args:
                    proc = subprocess.run(
                        args,
                        capture_output=True,
                        text=True,
                        timeout=300,
                    )
                else:
                    proc = subprocess.run(
                        code,
                        shell=True,
                        capture_output=True,
                        text=True,
                        timeout=300,
                    )
            stdout_buf.write(proc.stdout)
            stderr_buf.write(proc.stderr)
            if proc.returncode != 0:
                error_msg = f"Process exited with code {proc.returncode}"
                if proc.stderr:
                    error_msg += f"\n{proc.stderr}"
        else:
            compiled = compile(code, "<colabpilot>", "exec")
            with contextlib.redirect_stdout(stdout_buf), \
                 contextlib.redirect_stderr(stderr_buf):
                exec(compiled, _exec_namespace)
    except Exception:
        error_msg = traceback.format_exc()

    return IPython.display.JSON({
        "stdout": stdout_buf.getvalue(),
        "stderr": stderr_buf.getvalue(),
        "error": error_msg,
    })


def connect():
    """
    Register the ColabPilot bridge with Google Colab's RPC system
    and set a DOM marker so the Chrome extension can detect readiness.

    Call this once in any Colab cell:

        import colabpilot
        colabpilot.connect()
    """
    from google.colab import output  # type: ignore

    # Register RPC callbacks
    output.register_callback("colabpilot_ping", ping)
    output.register_callback("colabpilot_execute", execute)

    print("ColabPilot bridge ready")
    print(f"Python {sys.version}")

    # Insert a DOM marker so the extension knows this output iframe has
    # a configured port and registered callbacks.
    try:
        output.eval_js("""
            var marker = document.getElementById("colabpilot-ready");
            if (!marker) {
                marker = document.createElement("div");
                marker.id = "colabpilot-ready";
                marker.style.display = "none";
                document.body.appendChild(marker);
            }
            "ok";
        """)
        print("Extension bridge marker set.")
    except Exception as e:
        print(f"Note: eval_js marker failed ({e}), bridge may need manual reload.")
