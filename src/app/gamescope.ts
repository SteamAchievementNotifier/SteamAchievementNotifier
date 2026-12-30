import { app, BrowserWindow, BrowserWindowConstructorOptions, screen } from "electron"
import { execFileSync } from "child_process"
import fs from "fs"
import { log } from "./log"
import { sanconfig } from "./config"

declare interface TrackingStatus {
    appid: number,
    gamename: string | null,
    ra: boolean,
    unlocked: number,
    total: number,
    loading?: boolean, // Game detected, but its achievement stats haven't loaded yet
    nostats?: boolean // Game detected, but no achievement stats file exists for it
}

// Tracked separately, as the Worker and RAWorker both send "stats" events independently (e.g. RAWorker sends `appid: 0` while idle)
const tracking: Record<"steam" | "ra",TrackingStatus | null> = { steam: null, ra: null }
const counted: Record<"steam" | "ra",Set<string>> = { steam: new Set(), ra: new Set() } // Prevents replayed notifications being counted twice
let testsignal = false // Whether `SIGUSR2` triggers a test notification (see `gamescope.listentestsignal()`)

// Steam Deck/SteamOS "Game Mode" runs under the gamescope compositor, which only composites the focused game + Steam's own overlay layers.
// X11 windows with the `STEAM_OVERLAY` atom set are composited on top of the game as one of Steam's overlay layers:
// - A window spanning the full screen width is treated as Steam's interactive overlay (the Steam menu/QAM), so the host is kept 1px narrower than the screen (see `gethost()`)
// - Narrower windows are drawn in Steam's notification layer, which is composited independently of the "external overlay" layer (`GAMESCOPE_EXTERNAL_OVERLAY`)
//   used by `mangoapp` (Steam's Performance Overlay). Using the external overlay layer instead would hide notifications while the Performance Overlay is shown,
//   as gamescope only draws one external overlay at a time, and always prefers `mangoapp`'s
// Atoms are set via `xprop` if available, otherwise via `libX11` using Python's `ctypes` (both ship with SteamOS).

const atom = "STEAM_OVERLAY"

// Games aren't visible to `desktopCapturer` in Game Mode, so gamescope is asked for a screenshot instead, by setting this atom on the root window
// Type 1 ("base_plane_only") captures the game without any overlays (incl. SAN's own notification, which is added to the screenshot separately)
const ssatom = "GAMESCOPECTRL_REQUEST_SCREENSHOT"
const sstype = 1
const sspath = "/tmp/gamescope.png" // Hardcoded in gamescope
const pngsignature = Buffer.from("89504e470d0a1a0a","hex")
const pngend = Buffer.from("0000000049454e44ae426082","hex") // `IEND` chunk, which is always last in a complete PNG

const pyscript = `
import ctypes, sys
x = ctypes.cdll.LoadLibrary("libX11.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XOpenDisplay.argtypes = [ctypes.c_char_p]
x.XInternAtom.restype = ctypes.c_ulong
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x.XChangeProperty.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
x.XCloseDisplay.argtypes = [ctypes.c_void_p]
d = x.XOpenDisplay(None)
if not d: sys.exit("Unable to open X display")
x.XDefaultRootWindow.restype = ctypes.c_ulong
x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
win = x.XDefaultRootWindow(d) if sys.argv[1] == "root" else int(sys.argv[1])
val = (ctypes.c_long * 1)(int(sys.argv[3]))
# XA_CARDINAL = 6, PropModeReplace = 0
x.XChangeProperty(d, win, x.XInternAtom(d, sys.argv[2].encode(), 0), 6, 32, 0, val, 1)
x.XSync(d, 0)
x.XCloseDisplay(d)
`

// gamescope only draws one window in each overlay layer at a time, so under gamescope, notification windows are rendered offscreen,
// and each frame is drawn by a single overlay window ("host") covering the screen, at the notification's position.
// Frames are sent as raw BGRA bitmaps (premultiplied alpha), converted to RGBA for `ImageData` here, to avoid PNG encoding every frame
const hosthtml = `<!DOCTYPE html>
<html>
    <body style="margin: 0; overflow: hidden; background: transparent;">
        <script>
            const { ipcRenderer } = require("electron")
            const canvases = new Map()

            ipcRenderer.on("frame",(event,id,x,y,width,height,bitmap) => {
                if (bitmap.byteLength < width * height * 4) return // e.g. a bitmap at a different scale factor than its reported size

                let canvas = canvases.get(id)

                if (!canvas) {
                    canvas = document.createElement("canvas")
                    canvas.style.position = "absolute"
                    document.body.appendChild(canvas)
                    canvases.set(id,canvas)
                }

                canvas.style.left = x + "px"
                canvas.style.top = y + "px"
                if (canvas.width !== width || canvas.height !== height) [canvas.width,canvas.height] = [width,height]

                const data = new Uint8ClampedArray(bitmap.buffer,bitmap.byteOffset,width * height * 4)

                for (let i = 0; i < data.length; i += 4) {
                    const a = data[i + 3]
                    const b = data[i]
                    data[i] = a ? data[i + 2] * 255 / a : 0
                    data[i + 1] = a ? data[i + 1] * 255 / a : 0
                    data[i + 2] = a ? b * 255 / a : 0
                }

                canvas.getContext("2d").putImageData(new ImageData(data,width,height),0,0)
            })

            ipcRenderer.on("remove",(event,id) => {
                canvases.get(id)?.remove()
                canvases.delete(id)
            })
        </script>
    </body>
</html>`

// Sets a CARDINAL atom on a window, or on the root window
const setatom = (win: number | "root",name: string,value: number): boolean => {
    const setters: [string,string[]][] = [
        ["xprop",[...(win === "root" ? ["-root"] : ["-id",`${win}`]),"-f",name,"32c","-set",name,`${value}`]],
        ["python3",["-c",pyscript,`${win}`,name,`${value}`]]
    ]

    for (const [cmd,args] of setters) {
        try {
            execFileSync(cmd,args,{ timeout: 2000, stdio: "pipe" })
            return true
        } catch (err) {
            log.write("WARN",`Unable to set "${name}" on window ${win} via "${cmd}": ${err instanceof Error ? err.message : err}`)
        }
    }

    return false
}

const capture = async (dest: string,timeout = 4000,interval = 50) => {
    fs.rmSync(sspath,{ force: true }) // Ensures a previous screenshot can't be mistaken for the new one
    if (!setatom("root",ssatom,sstype)) throw new Error(`Unable to request a screenshot from gamescope`)

    const max = Date.now() + timeout

    while (Date.now() < max) {
        await new Promise(resolve => setTimeout(resolve,interval))

        try {
            const png = fs.readFileSync(sspath)
            if (!png.subarray(0,pngsignature.length).equals(pngsignature) || !png.subarray(-pngend.length).equals(pngend)) continue // Still being written

            return fs.writeFileSync(dest,png)
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
        }
    }

    throw new Error(`gamescope did not write a screenshot to "${sspath}" within ${timeout}ms`)
}

let lastcapture: Promise<void> = Promise.resolve()

let host: BrowserWindow | null = null
let hostready = false
const attached = new Set<number>()
const pending = new Map<number,any[]>() // Latest frame per window, held until the host page has loaded
const readytoshow = new Set<number>() // Windows that have been sized/positioned and have content ready to show

const sendframe = (id: number,...frame: any[]) => {
    if (!host || host.isDestroyed()) return
    hostready ? host.webContents.send("frame",id,...frame) : pending.set(id,frame)
}

const gethost = (): BrowserWindow => {
    if (host && !host.isDestroyed()) return host

    const { bounds } = screen.getPrimaryDisplay()

    host = new BrowserWindow({
        ...bounds,
        width: bounds.width - 1, // gamescope treats a `STEAM_OVERLAY` window spanning the full screen width as Steam's interactive overlay, which would replace the Steam menu
        title: "Steam Achievement Notifier: gamescope overlay",
        frame: false,
        transparent: true,
        focusable: false,
        resizable: false,
        movable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false
        }
    })

    host.setIgnoreMouseEvents(true)
    gamescope.setoverlay(host)

    hostready = false
    host.webContents.once("did-finish-load",() => {
        hostready = true
        for (const [id,frame] of pending) sendframe(id,...frame)
        pending.clear()
    })

    host.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(hosthtml)}`)
    host.on("closed",() => host = null)

    return host
}

export const gamescope = {
    get active(): boolean {
        if (process.platform !== "linux") return false
        return app.commandLine.hasSwitch("gamescope") || !!process.env.GAMESCOPE_WAYLAND_DISPLAY || process.env.XDG_CURRENT_DESKTOP?.toLowerCase() === "gamescope"
    },
    xid: (win: BrowserWindow): number => {
        const handle = win.getNativeWindowHandle()
        return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0)
    },
    // Must be called before the window is mapped (i.e. before `show()`), so gamescope picks up the atom when the window is first composited
    setoverlay: (win: BrowserWindow): boolean => {
        if (!gamescope.active || win.isDestroyed()) return false

        const xid = gamescope.xid(win)
        if (setatom(xid,atom,1)) return true

        log.write("ERROR",`Unable to set "${atom}" on window ${xid} - notifications will not be visible in Game Mode`)
        return false
    },
    // Writes a PNG of the game (without overlays) to `dest`. Requests run one at a time, as gamescope always writes to the same file
    screenshot: (dest: string): Promise<void> => {
        const current = lastcapture.then(() => capture(dest))
        lastcapture = current.catch(() => {})
        return current
    },
    // Window options for a notification window under gamescope: rendered offscreen, then drawn by the host via `attach()`
    options: (options: BrowserWindowConstructorOptions): BrowserWindowConstructorOptions => !gamescope.active ? options : {
        ...options,
        show: false,
        webPreferences: { ...options.webPreferences, offscreen: true }
    },
    // Forwards each painted frame of an offscreen notification window to the host, at the window's current position
    attach: (win: BrowserWindow) => {
        if (!gamescope.active) return

        const { id } = win
        const target = gethost()
        const { x: hostx, y: hosty } = target.getBounds()

        attached.add(id)

        win.webContents.setFrameRate(60)
        
        win.webContents.on("paint",(event,_,image) => {
            if (target.isDestroyed() || !readytoshow.has(id)) return

            const { width, height } = image.getSize()
            const { x, y } = win.getBounds()

            width && height && sendframe(id,x - hostx,y - hosty,width,height,image.toBitmap())
        })

        // "ready-to-show" isn't reliably emitted for offscreen windows, so emit it once the page has loaded if it hasn't been already
        let ready = false
        win.once("ready-to-show",() => ready = true)
        win.webContents.once("did-finish-load",() => !ready && win.emit("ready-to-show"))

        win.once("closed",() => {
            for (const set of [
                attached,
                pending,
                readytoshow
            ]) {
                set.delete(id)
            }
            
            if (target.isDestroyed()) return

            target.webContents.send("remove",id)
            attached.size || target.hide() // Unmap the fullscreen overlay while no notifications are showing
        })
    },
    // Prevents frames from being drawn before content is ready
    // Frames painted before `shownotify()` flash the default 800x600 `BrowserWindow`, centred on screen with a white background
    shownotify: (win: BrowserWindow) => {
        if (!gamescope.active || win.isDestroyed() || !attached.has(win.id)) return

        readytoshow.add(win.id)

        const target = gethost()
        target.isVisible() || target.showInactive()

        win.webContents.invalidate() // Only show frames at the intended size/position when ready to show
    },
    // The Decky plugin sets `SAN_STATUS_FILE` when launching SAN, and reads it to display the currently tracked game
    writestatus: () => {
        const file = process.env.SAN_STATUS_FILE
        if (!file) return

        try {
            const { trophymode, setplat } = sanconfig.get().store

            // Written to a temp file first, so the plugin never reads a partially written file
            fs.writeFileSync(`${file}.tmp`,JSON.stringify({
                tracking: tracking.steam ?? tracking.ra,
                pid: process.pid,
                testsignal: testsignal ? "SIGUSR2" : null,
                updated: Date.now(),
                trophymode,
                setplat
            }))
            
            fs.renameSync(`${file}.tmp`,file)
        } catch (err) {
            log.write("WARN",`Unable to write status file "${file}": ${err instanceof Error ? err.message : err}`)
        }
    },
    gettesttype: (): string | null => {
        const file = process.env.SAN_TEST_FILE
        if (!file) return null
        
        try {
            const { type } = JSON.parse(fs.readFileSync(file,"utf-8"))
            return typeof type === "string" ? type : null
        } catch {
            return null
        }
    },
    // Lets the Decky plugin trigger a test notification by signalling this process, which is much faster than launching a second instance with `--testnotify`
    // Only enabled when launched by the plugin, and advertised in the status file, as an unhandled `SIGUSR2` would terminate the process (`SIGUSR1` is reserved by Node's inspector)
    listentestsignal: (trigger: () => void) => {
        if (!gamescope.active || !process.env.SAN_STATUS_FILE) return

        process.on("SIGUSR2",trigger)
        testsignal = true
        gamescope.writestatus()
    },
    updatestatus: ({ appid, gamename, achievements, ra }: StatsObj) => {
        if (!gamescope.active) return

        const src = ra ? "ra" : "steam"

        counted[src].clear()
        tracking[src] = appid ? {
            appid,
            gamename,
            ra: !!ra,
            unlocked: achievements?.filter(ach => ach.unlocked).length ?? 0,
            total: achievements?.length ?? 0
        } : null

        gamescope.writestatus()
    },
    // Called when the Worker detects a Steam game ("appid"), before its achievement stats have loaded, or finds no stats file for it ("nostats")
    // Lets the Decky plugin show the game straight away, instead of waiting for "stats"
    gamedetected: ({ appid, gamename }: WorkerInfo,nostats?: boolean) => {
        if (!gamescope.active || !appid) return

        const current = tracking.steam
        if (current && current.appid === appid && !current.loading && !current.nostats) return // Stats have already loaded for this game

        tracking.steam = { appid, gamename: gamename ?? null, ra: false, unlocked: 0, total: 0, loading: !nostats, nostats: !!nostats }
        gamescope.writestatus()
    },
    // "stats" events are only sent when a game starts/stops being tracked, so increment the unlocked count on each achievement notification
    addunlock: ({ istestnotification, type, ra, apiname }: Notify) => {
        if (!gamescope.active) return

        const src = ra ? "ra" : "steam"
        const status = tracking[src]
        if (!status || istestnotification || type === "plat" || type === "set" || counted[src].has(apiname)) return

        counted[src].add(apiname)
        status.unlocked = Math.min(status.unlocked + 1,status.total)
        gamescope.writestatus()
    }
}
