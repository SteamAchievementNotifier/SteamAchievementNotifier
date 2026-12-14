# Steam Achievement Notifier - Decky Loader plugin

Runs Steam Achievement Notifier (SAN) in Steam Deck/SteamOS **Game Mode**.

## How it works

Game Mode runs under the gamescope compositor, which only displays the focused game and Steam's own overlay. Ordinary "always on top" windows are never shown.

gamescope does, however, composite X11 windows with the `STEAM_OVERLAY` atom set on top of the game, as one of Steam's own overlay layers. When SAN detects a gamescope session (`--gamescope`, `$GAMESCOPE_WAYLAND_DISPLAY` or `XDG_CURRENT_DESKTOP=gamescope`), it:

- Renders the notification, "Now Tracking" and error notification windows offscreen, and draws their frames in a single overlay window covering the screen, at each notification's position (`src/app/gamescope.ts`). gamescope only draws one window per overlay layer at a time, so marking each notification window directly would only ever show one of them
- Sets `STEAM_OVERLAY` on that overlay window via `xprop`, falling back to `libX11` through Python `ctypes`. The window is kept 1px narrower than the screen: gamescope treats a full-width `STEAM_OVERLAY` window as Steam's interactive overlay (the Steam menu/QAM), and draws narrower ones in Steam's notification layer
- Uses Steam's notification layer rather than the "external overlay" layer (`GAMESCOPE_EXTERNAL_OVERLAY`) used by `mangoapp`, so notifications are shown alongside Steam's Performance Overlay. gamescope only draws one external overlay at a time and prefers `mangoapp`'s, so SAN can't share that layer
- Keeps the main window hidden, so it doesn't steal focus from the game
- Skips the "Release Game" dialog

This plugin is just a launcher: it starts the SAN AppImage with the Game Mode session's environment (copied from the running `steam` process), and adds a Quick Access Menu panel to start/stop SAN, trigger a test notification, and show the currently tracked game.

- SAN is only started (automatically or from the panel) while Steam is running in Game Mode, and a SAN started for Game Mode is stopped when Steam switches to Desktop Mode. A normal Desktop Mode SAN is never touched
- "Start Automatically" is applied once per Game Mode session, so stopping SAN from the panel keeps it stopped until the next session
- A Game Mode SAN that the plugin didn't start (e.g. launched over SSH, or left running after Decky restarted) is detected and can be stopped from the panel, but its tracked game isn't shown

The tracked game is shared via a JSON status file: the plugin passes its path to SAN in `SAN_STATUS_FILE`, and SAN writes the game's AppID, name and achievement progress there whenever a game starts/stops being tracked or an achievement is unlocked.

When launched by the plugin, SAN also writes its PID there and listens for `SIGUSR2`, which the panel's **Show Test Notification** button sends to trigger a test notification instantly. SAN versions without this (or a SAN not started by the plugin) fall back to launching a second instance with `--testnotify`, which takes a few seconds as it has to start Electron first.

## Requirements

- A SAN AppImage built from a version containing `src/app/gamescope.ts` (`npm run linux`, on Linux)
- The AppImage chosen in the panel via **Settings > Choose AppImage...** (e.g. placed in `~/Applications`). The plugin doesn't search for AppImages, so SAN can't be started until one is chosen. AppImages on an SD card or USB drive may not be executable - keep it on internal storage
- SAN configured beforehand in Desktop Mode (the settings window isn't accessible in Game Mode). The "OS" notification preset is not supported in Game Mode - use any other preset

## Known limitations

- **A SAN notification and one of Steam's own toasts can't be shown at the same moment.** gamescope draws one window in Steam's notification layer at a time, so if both appear together (e.g. Steam's own achievement toast), one may be hidden until the other finishes.

## Quick test without the plugin

Over SSH (or Konsole before switching), with Game Mode active and a game running:

```sh
DISPLAY=:0 ~/Applications/SteamAchievementNotifier_V2.0.0.AppImage --ozone-platform=x11 --gamescope
# then, from a second shell:
DISPLAY=:0 ~/Applications/SteamAchievementNotifier_V2.0.0.AppImage --ozone-platform=x11 --gamescope --testnotify
```

If the test notification doesn't appear, try `DISPLAY=:1`, and check `~/.local/share/Steam Achievement Notifier (V2.0)/logs` for `STEAM_OVERLAY` warnings.

## Build & install

```sh
cd decky
pnpm i
pnpm build
```

Copy `plugin.json`, `package.json`, `main.py`, `LICENSE-TitilliumWeb.txt` and `dist/` into `~/homebrew/plugins/SteamAchievementNotifier/` (requires `sudo`), then restart Decky - or zip that folder and use **Decky Settings > Developer > Install Plugin from ZIP**.

Plugin logs: `~/homebrew/logs/SteamAchievementNotifier/` (the plugin writes SAN's console output to `san-decky-plugin.log` there, and moves it to `san-decky-plugin.old.log` once it passes 2 MB). SAN's own log is in `~/.local/share/Steam Achievement Notifier (V2.0)/logs`.
