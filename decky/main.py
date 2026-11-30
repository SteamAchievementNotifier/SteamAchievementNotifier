import asyncio
import functools
import json
import os
import re
import pwd
import signal
import subprocess
import time

import decky

# Launches the Steam Achievement Notifier AppImage inside the Game Mode (gamescope) session.
# SAN itself detects gamescope and draws its notifications in a window marked with `STEAM_OVERLAY` (Steam's notification layer), so they are composited above the running game.

SETTINGS_PATH = os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "settings.json")
LOG_PATH = os.path.join(decky.DECKY_PLUGIN_LOG_DIR, "san.log")
# SAN writes the currently tracked game here (see `gamescope.writestatus()` in `src/app/gamescope.ts`)
STATUS_PATH = os.path.join(decky.DECKY_PLUGIN_RUNTIME_DIR, "status.json")
DEFAULT_SETTINGS = {"appimage": "", "autostart": True}
SEARCH_SUBDIRS = ("Applications", "AppImages", "Downloads", "Desktop", "")

SESSION_POLL = 3  # Seconds between checks for Game Mode starting/ending
AUTOSTART_DELAY = 5  # Seconds to wait after Steam appears in Game Mode, so it can finish initialising
STOP_TIMEOUT = 10  # Seconds to wait for SAN to exit before killing it

# Only these vars are copied from Steam's environment - Steam's own `LD_PRELOAD`/`LD_LIBRARY_PATH` (overlay renderer, Steam Runtime)
# and Decky's PyInstaller `LD_LIBRARY_PATH` would otherwise break the AppImage
ENV_WHITELIST = [
    "DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "XDG_CURRENT_DESKTOP",
    "XDG_SESSION_TYPE",
    "DBUS_SESSION_BUS_ADDRESS",
    "GAMESCOPE_WAYLAND_DISPLAY",
    "PULSE_SERVER",
    "PIPEWIRE_RUNTIME_DIR",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
]


class LaunchError(Exception):
    """An expected launch failure, with a message that can be shown to the user as-is"""


def _safe(fn):
    # Turns errors in a frontend callable into an `{ok: False}` result, so the panel can show them instead of silently doing nothing
    @functools.wraps(fn)
    async def wrapper(self, *args, **kwargs):
        try:
            return await fn(self, *args, **kwargs)
        except LaunchError as err:
            decky.logger.warning(f"{fn.__name__}: {err}")
            return {"ok": False, "message": str(err)}
        except Exception as err:
            decky.logger.exception(f"{fn.__name__} failed")
            return {"ok": False, "message": f"Unexpected error: {err}"}

    return wrapper


def _is_gamescope_env(env: dict) -> bool:
    # Mirrors `gamescope.active` in `src/app/gamescope.ts`
    return bool(env.get("GAMESCOPE_WAYLAND_DISPLAY")) or env.get("XDG_CURRENT_DESKTOP", "").lower() == "gamescope"


def _user_pids():
    # PIDs owned by this user, lowest first, so repeated scans find processes in a consistent order
    uid = os.getuid()
    for pid in sorted(filter(str.isdigit, os.listdir("/proc")), key=int):
        try:
            if os.stat(f"/proc/{pid}").st_uid == uid:
                yield pid
        except FileNotFoundError:
            continue


def _read_proc(pid: str, name: str) -> bytes:
    with open(f"/proc/{pid}/{name}", "rb") as f:
        return f.read()


def _read_cmdline(pid: str) -> list[str]:
    args = [a for a in _read_proc(pid, "cmdline").decode(errors="replace").split("\0") if a]
    # Chromium rewrites its processes' titles as a single space-separated string (e.g. "/tmp/.mount_x/san --type=zygote"), rather than separate arguments
    if len(args) == 1 and " --" in args[0]:
        return args[0].split(" ")
    return args


def _parse_environ(raw: bytes) -> dict:
    return dict(e.decode(errors="replace").split("=", 1) for e in raw.split(b"\0") if b"=" in e)


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


class Plugin:
    proc: subprocess.Popen | None = None
    launched_appimage: str | None = None
    settings: dict = dict(DEFAULT_SETTINGS)
    last_found: str | None = ""
    watcher: asyncio.Task | None = None
    session_pid: int | None = None  # PID of the Game Mode Steam process the current session was detected from
    session_seen: float = 0
    pending_autostart: bool = False
    steam_cache: tuple[int, dict] | None = None

    # ---- Settings ----

    def _load_settings(self):
        try:
            with open(SETTINGS_PATH) as f:
                self.settings = {**DEFAULT_SETTINGS, **json.load(f)}
        except (FileNotFoundError, json.JSONDecodeError):
            self.settings = dict(DEFAULT_SETTINGS)

    def _save_settings(self):
        os.makedirs(os.path.dirname(SETTINGS_PATH), exist_ok=True)
        with open(SETTINGS_PATH, "w") as f:
            json.dump(self.settings, f, indent=4)

    # ---- AppImage ----

    def _search_dirs(self) -> list[str]:
        # `DECKY_USER_HOME` alone isn't always the deck user's home (e.g. depending on how the plugin was installed), so check every likely candidate
        homes = [decky.DECKY_USER_HOME, os.environ.get("HOME"), os.path.expanduser("~"), "/home/deck"]
        try:
            homes.append(pwd.getpwnam(decky.DECKY_USER).pw_dir)
        except (KeyError, AttributeError):
            pass

        dirs = []
        for home in filter(None, homes):
            for sub in SEARCH_SUBDIRS:
                d = os.path.normpath(os.path.join(home, sub))
                d not in dirs and dirs.append(d)
        return dirs

    @staticmethod
    def _is_san_appimage(name: str) -> bool:
        # Matches "SteamAchievementNotifier_V2.0.0.AppImage", "Steam Achievement Notifier (1).appimage" etc.
        normalised = name.lower().replace(" ", "").replace("_", "").replace("-", "")
        return normalised.endswith(".appimage") and "achievementnotifier" in normalised

    @staticmethod
    def _mtime(path: str) -> float:
        # The file may be deleted between listing its folder and checking it
        try:
            return os.path.getmtime(path)
        except OSError:
            return 0

    def _find_appimage(self) -> str | None:
        configured = self.settings.get("appimage")
        if configured and os.path.isfile(configured):
            return configured

        matches, errors = [], []
        for d in self._search_dirs():
            try:
                matches += [os.path.join(d, n) for n in os.listdir(d) if self._is_san_appimage(n) and os.path.isfile(os.path.join(d, n))]
            except FileNotFoundError:
                continue
            except OSError as err:
                errors.append(f"{d}: {err}")

        # Prefer the most recently modified AppImage (usually the newest version)
        found = max(matches, key=self._mtime) if matches else None

        # `get_status` is polled by the frontend, so only log when the result changes
        if found != self.last_found:
            self.last_found = found
            if found:
                decky.logger.info(f"Using AppImage: {found}")
            else:
                decky.logger.warning(f"No SAN AppImage found (uid {os.getuid()}). Searched: {self._search_dirs()}")
            if configured:
                decky.logger.warning(f"Chosen AppImage no longer exists: {configured}")
            for err in errors:
                decky.logger.warning(f"Unable to read {err}")

        return found

    # ---- Processes ----

    def _steam(self) -> tuple[int, dict] | None:
        # Polled every few seconds, so the last Steam process found is reused while it's still running, instead of scanning every process again
        # (a process's environment can't change after it starts, so the cached copy stays accurate)
        if self.steam_cache:
            try:
                if _read_proc(str(self.steam_cache[0]), "comm").strip() == b"steam":
                    return self.steam_cache
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                pass
            self.steam_cache = None

        # Lowest matching PID, so the same Steam process is picked on every scan
        for pid in _user_pids():
            try:
                if _read_proc(pid, "comm").strip() != b"steam":
                    continue
                env = _parse_environ(_read_proc(pid, "environ"))
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                continue

            if "DISPLAY" in env:
                self.steam_cache = (int(pid), env)
                return self.steam_cache
        return None

    def _san_processes(self, status: dict | None = None) -> list[dict]:
        # Finds running SAN instances, including ones the plugin didn't start (e.g. launched over SSH, or still running after Decky restarted)
        # SAN is identified by its command line, as Chromium overwrites its processes' environment when it rewrites their titles, so `APPIMAGE` etc. can't be read
        # - SAN's main process runs from the mounted AppImage (`/tmp/.mount_<id>/steamachievementnotifier...`). Electron's helper processes have `--type=`, and `--testnotify` forwarders exit immediately
        # - The AppImage runtime is a separate process (its command line is the AppImage's path) that serves the mounted image. It's only used to find which AppImage is running, and is never signalled
        mains, appimages = [], []
        for pid in _user_pids():
            if int(pid) == os.getpid():
                continue
            try:
                args = _read_cmdline(pid)
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                continue
            if not args or "--testnotify" in args:
                continue

            name = os.path.basename(args[0])
            if self._is_san_appimage(name):
                appimages.append(args[0])
                continue

            mounted = "/.mount_" in args[0] or "/appimage_extracted_" in args[0]
            normalised = name.lower().replace(" ", "").replace("_", "").replace("-", "")
            if mounted and "achievementnotifier" in normalised and "crashpad" not in normalised and not any(a.startswith("--type=") for a in args):
                mains.append((int(pid), args))

        # SAN only writes its PID to the status file when launched by this plugin
        status_pid = (status if status is not None else self._read_status()).get("pid")

        return [{
            "pid": pid,
            "appimage": appimages[0] if appimages else None,
            # Only Game Mode instances are managed by the plugin - a normal Desktop Mode SAN is never stopped
            "gamescope": "--gamescope" in args,
            # Started by this plugin, so it writes the tracked game to `STATUS_PATH`
            "managed": pid == status_pid,
        } for pid, args in mains]

    def _gamescope_sans(self, status: dict | None = None) -> list[dict]:
        return [p for p in self._san_processes(status) if p["gamescope"]]

    def _own_running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def _build_env(self, steamenv: dict) -> dict:
        env = {k: steamenv[k] for k in ENV_WHITELIST if k in steamenv}
        env["PATH"] = "/usr/local/bin:/usr/bin:/bin"
        env.setdefault("HOME", decky.DECKY_USER_HOME)
        env.setdefault("XDG_CURRENT_DESKTOP", "gamescope")
        env["SAN_STATUS_FILE"] = STATUS_PATH
        return env

    def _gamemode_steam(self) -> dict:
        steam = self._steam()
        if not steam:
            raise LaunchError("Steam isn't running")
        if not _is_gamescope_env(steam[1]):
            raise LaunchError("Steam isn't running in Game Mode")
        return steam[1]

    def _launch(self, appimage: str, steamenv: dict, args: list[str] | None = None) -> subprocess.Popen:
        name = os.path.basename(appimage)

        if not os.access(appimage, os.X_OK):
            try:
                os.chmod(appimage, os.stat(appimage).st_mode | 0o111)
            except OSError as err:
                raise LaunchError(f"{name} isn't executable and couldn't be made executable ({err.strerror}). Move it to ~/Applications and try again")

        cmd = [appimage, "--ozone-platform=x11", "--gamescope", *(args or [])]
        decky.logger.info(f"Launching: {cmd} (DISPLAY={steamenv.get('DISPLAY')})")

        with open(LOG_PATH, "a") as log:
            try:
                return subprocess.Popen(
                    cmd,
                    env=self._build_env(steamenv),
                    cwd=decky.DECKY_USER_HOME,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    stdin=subprocess.DEVNULL,
                    start_new_session=True,
                )
            except OSError as err:
                # e.g. an SD card or USB drive mounted with `noexec`
                raise LaunchError(f"Unable to launch {name} ({err.strerror}). If it's on an SD card or USB drive, move it to ~/Applications")

    def _read_status(self) -> dict:
        # Written by SAN when launched by the plugin: `{tracking, pid, testsignal, updated}`
        try:
            with open(STATUS_PATH) as f:
                status = json.load(f)
            return status if isinstance(status, dict) else {}
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    def _alive(self, own: subprocess.Popen | None, pids: list[int]) -> bool:
        own_alive = own is not None and own.poll() is None  # `poll()` first, so an exited child is reaped before its PID is checked
        return own_alive or any(_pid_alive(pid) for pid in pids)

    @staticmethod
    def _signal(own: subprocess.Popen | None, pids: list[int], sig: int):
        if own:
            try:
                os.killpg(own.pid, sig)  # Launched with `start_new_session`, so this also reaches Electron's child processes
            except ProcessLookupError:
                pass
        for pid in pids:
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass

    async def _stop(self) -> dict:
        own = self.proc if self._own_running() else None
        pids = [p["pid"] for p in self._gamescope_sans()]

        if not own and not pids:
            self.proc = None
            return {"ok": True, "message": "Not running"}

        self._signal(own, pids, signal.SIGTERM)
        deadline = time.monotonic() + STOP_TIMEOUT
        while time.monotonic() < deadline and self._alive(own, pids):
            await asyncio.sleep(0.25)

        if self._alive(own, pids):
            decky.logger.warning(f"SAN didn't exit within {STOP_TIMEOUT}s - killing it")
            self._signal(own, pids, signal.SIGKILL)

        if own:
            await asyncio.get_running_loop().run_in_executor(None, own.wait)  # Reap the process, so it doesn't linger as a zombie

        self.proc = None
        return {"ok": True, "message": "Stopped"}

    # ---- Callables (frontend) ----

    async def get_status(self) -> dict:
        status = self._read_status()
        sans = self._gamescope_sans(status)
        own = self._own_running()
        steam = self._steam()

        # Show the AppImage that's actually running, rather than the one that would be picked on the next launch
        running = own or bool(sans)
        running_appimage = (self.launched_appimage if own else None) or (sans[0]["appimage"] if sans else None)
        appimage = running_appimage if running else self._find_appimage()
        version = re.search(r"V(\d+(?:\.\d+)+)", os.path.basename(appimage)) if appimage else None
        managed = own or any(p["managed"] for p in sans)
        configured = self.settings.get("appimage") or ""

        return {
            "running": running,
            "external": bool(sans) and not managed,
            "gamemode": bool(steam) and _is_gamescope_env(steam[1]),
            "appimage": appimage,
            "configured": configured,
            "configured_missing": bool(configured) and not os.path.isfile(configured),
            "version": version.group(1) if version else None,
            "tracking": status.get("tracking") if managed else None,
            "autostart": self.settings.get("autostart", True),
            "log": LOG_PATH,
            "home": decky.DECKY_USER_HOME,
            "searched": self._search_dirs(),
        }

    async def set_autostart(self, value: bool) -> bool:
        self.settings["autostart"] = bool(value)
        self._save_settings()
        return self.settings["autostart"]

    @_safe
    async def set_appimage(self, path: str) -> dict:
        path = path.strip()
        if path and not os.path.isfile(path):
            return {"ok": False, "message": f"File not found: {path}"}
        if path and not self._is_san_appimage(os.path.basename(path)):
            return {"ok": False, "message": f"{os.path.basename(path)} doesn't look like a Steam Achievement Notifier AppImage"}

        self.settings["appimage"] = path
        self._save_settings()

        message = f"Using {os.path.basename(path)}" if path else "Using the newest AppImage found"
        if self._own_running() or self._gamescope_sans():
            message += " - restart SAN to apply"
        return {"ok": True, "message": message}

    @_safe
    async def start(self) -> dict:
        sans = self._san_processes()
        if self._own_running() or any(p["gamescope"] for p in sans):
            return {"ok": True, "message": "Already running"}
        # SAN only allows one instance, so a new launch would just hand over to this one and exit
        if sans:
            return {"ok": False, "message": "SAN is already running outside Game Mode. Close it, then try again"}

        steamenv = self._gamemode_steam()
        appimage = self._find_appimage()
        if not appimage:
            return {"ok": False, "message": "SteamAchievementNotifier AppImage not found"}

        # Clear any stale status left over from a previous run
        os.makedirs(os.path.dirname(STATUS_PATH), exist_ok=True)
        try:
            os.remove(STATUS_PATH)
        except FileNotFoundError:
            pass

        self.proc = self._launch(appimage, steamenv)
        self.launched_appimage = appimage
        return {"ok": True, "message": "Started"}

    @_safe
    async def stop(self) -> dict:
        return await self._stop()

    @_safe
    async def test_notification(self) -> dict:
        sans = self._gamescope_sans()
        if not sans and not self._own_running():
            return {"ok": False, "message": "SAN is not running"}

        # Signal the running SAN directly if it supports it - much faster than launching a second instance, which has to start Electron before it hands over
        # Only sent to the PID SAN wrote to the status file, and only if it's still a running SAN, as an unhandled `SIGUSR2` would terminate the process
        status = self._read_status()
        pid = status.get("pid")
        if status.get("testsignal") == "SIGUSR2" and any(p["pid"] == pid for p in sans):
            try:
                os.kill(pid, signal.SIGUSR2)
                return {"ok": True, "message": "Sent"}
            except ProcessLookupError:
                return {"ok": False, "message": "SAN is not running"}

        # Older SAN versions, or a SAN not started by the plugin: forward `--testnotify` via a second instance
        # Must be the same AppImage as the running instance - a different SAN version has its own single instance lock, so it would start a second copy instead of forwarding `--testnotify`
        appimage = (self.launched_appimage if self._own_running() else None) or (sans[0]["appimage"] if sans else None) or self._find_appimage()
        if not appimage:
            return {"ok": False, "message": "SteamAchievementNotifier AppImage not found"}
        self._launch(appimage, self._gamemode_steam(), ["--testnotify"])
        return {"ok": True, "message": "Sent"}

    # ---- Lifecycle ----

    async def _check_session(self):
        steam = self._steam()
        if not steam:
            return  # Steam is starting, restarting or shutting down - leave SAN as it is until Steam is back

        pid, env = steam
        if not _is_gamescope_env(env):
            # Steam is running in Desktop Mode, so a SAN started for Game Mode has lost its display
            # Only scanned for when leaving Game Mode (or if the plugin's own SAN is still running), rather than on every poll
            if (self.session_pid is not None or self._own_running()) and (self._own_running() or self._gamescope_sans()):
                decky.logger.info("Steam is running outside Game Mode - stopping SAN")
                await self._stop()
            self.session_pid = None
            return

        if pid != self.session_pid:
            # A new Game Mode session (plugin loaded, or returned from Desktop Mode). Autostart is decided once per session,
            # so stopping SAN or turning the setting on mid-session doesn't relaunch it
            self.session_pid = pid
            self.session_seen = time.monotonic()
            self.pending_autostart = bool(self.settings.get("autostart"))
            decky.logger.info(f"Game Mode session detected (Steam pid {pid})")

        if self.pending_autostart and time.monotonic() - self.session_seen >= AUTOSTART_DELAY:
            self.pending_autostart = False
            result = await self.start()
            decky.logger.info(f"Autostart: {result['message']}")

    async def _watch_session(self):
        while True:
            try:
                await self._check_session()
            except Exception:
                decky.logger.exception("Session check failed")
            await asyncio.sleep(SESSION_POLL)

    async def _main(self):
        self._load_settings()
        self.watcher = asyncio.get_running_loop().create_task(self._watch_session())

    async def _unload(self):
        if self.watcher:
            self.watcher.cancel()
        await self._stop()

    async def _uninstall(self):
        pass
