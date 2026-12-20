import { app, ipcMain, BrowserWindow, Tray, Menu, nativeImage, dialog, Notification, screen, globalShortcut, BrowserWindowConstructorOptions, NotificationConstructorOptions, clipboard } from "electron"
import path from "path"
import fs from "fs"
import Store from "electron-store"
import { sanhelper, __root } from "./sanhelper"
import { log } from "./log"
import { sanconfig } from "./config"
import { language } from "./language"
import { update } from "./update"
import { gameart } from "./gameart"
import { screenshot } from "./screenshots"
import { audio } from "./audio"
import { resourceusage } from "./resourceusage"
// import { plugins } from "../plugins/plugins"

let appid: number = 0
let gameid: number = 0 // RetroAchievements GameID
let extwin: BrowserWindow | null = null
let statwin: BrowserWindow | null = null
let gametimerwin: BrowserWindow | null = null
let replay: { queueobj: WinType, src?: number } | null = null
let emu: string | null = null

const extwinsstate: ExtWinsState = {
    ext: null,
    stat: null,
    gametimer: null
}

const gamedisplaystate: GameDisplay = {
    steam: { gamename: null, achnum: undefined },
    ra: { gamename: null, achnum: undefined }
}

const { defaultextwins } = sanconfig

export const listeners = {
    setexit: () => {
        ipcMain.on("exit",(event,reason) => {
            if (extwin) {
                extwin.destroy()
                extwin = null
            }

            log.backup(sanconfig.get())

            log.write("EXIT",reason || `No exit reason provided.`)
            app.exit()
        })
    },
    set: (win: BrowserWindow): void => {
        listeners.setexit()

        const logsdir = path.join(sanhelper.appdata,"logs")
        const sanhelperlog = sanhelper.initlogger(logsdir,"sanhelper.log")
        log.write("INFO",sanhelperlog)

        fs.writeFileSync(path.join(logsdir,"sanhelperworker.log"),"")

        ipcMain.on("appusage",async event => event.reply("appusage",await resourceusage.app()))
        ipcMain.on("systemusage",async event => event.reply("systemusage",sanconfig.get().store.logresourceusage ? await resourceusage.system() : `Error: "logresourceusage" not enabled in config`))
        ipcMain.on("resourceusage",(event,value: boolean) => resourceusage[value ? "init" : "stop"]())

        sanconfig.get().store.logresourceusage && resourceusage.init()

        app.on("second-instance",() => win.show())

        win.webContents.on("before-input-event",(event,input) => ((input.code === "Minus" || input.code === "Equal") && (input.control || input.meta)) && event.preventDefault()) // Prevent page zoom

        // Fixes issue where non-standard Windows scaling values - e.g. 149% - causes window to grow larger each time `savewindowstate()` is called
        const roundbounds = (value: number,type: "size" | "pos") => {
            const factor = type === "size" ? 10 : 5
            return Math[type === "size" ? "floor" : "round"](value / factor) * factor
        }

        const savewindowstate = (wintype: BrowserWindow,key?: string) => {
            const config = sanconfig.get()
            const { width, height, x, y } = wintype.getBounds()

            const bounds = {
                x: roundbounds(x,"pos"),
                y: roundbounds(y,"pos")
            } as { x: number, y: number, width?: number, height?: number }

            if (wintype === win) {
                bounds.width = roundbounds(width,"size")
                bounds.height = roundbounds(height,"size")
            }

            return key ? config.set(key,bounds) : config.set(bounds)
        }

        win.on("close",() => savewindowstate(win))

        let tray: Tray | null = null
        tray = new Tray(path.join(__root,"img","sanlogo_idle.png"))

        const updatetray = async (tray: Tray,gamename?: string | null,achnum?: number) => {
            tray && tray.removeAllListeners()

            tray.setToolTip(`Steam Achievement Notifier (V${sanhelper.version})`)
            tray.setImage(path.join(__root,"img",`sanlogo_${achnum === 0 ? "inactive" : (gamename ? "active" : "idle")}.${process.platform === "win32" ? "ico" : "png"}`))
            
            const template: Electron.MenuItemConstructorOptions[] = [
                {
                    label: gamename || await language.get("game",["app","content"]),
                    icon: nativeImage
                            .createFromPath(path.join(__root,"icon",`dot_${achnum === 0 ? "yellow" : (gamename ? "green" : "red")}.png`))
                            .resize({ width: 10 }),
                    enabled: false
                },
                {
                    type: "separator"
                },
                {
                    label: await language.get("options"),
                    icon: nativeImage
                        .createFromPath(path.join(__root,"icon","options.png"))
                        .resize({ width: 16 }),
                    type: "submenu",
                    submenu: [
                        {
                            label: await language.get("resetwindow"),
                            icon: nativeImage
                                    .createFromPath(path.join(__root,"icon","resetwin.png"))
                                    .resize({ width: 16 }),
                            click: () => ipcMain.emit("resetwin")
                        },
                        {
                            label: await language.get("restartapp"),
                            icon: nativeImage
                                    .createFromPath(path.join(__root,"icon","replay.png"))
                                    .resize({ width: 16 }),
                            click: () => ipcMain.emit("restartapp")
                        }
                    ]
                },
                {
                    label: await language.get("replaynotify",["settings","notifications","content"]),
                    icon: nativeImage
                            .createFromPath(path.join(__root,"icon","history.png"))
                            .resize({ width: 16 }),
                    click: () => ipcMain.emit("replaynotify"),
                    enabled: replay !== null
                },
                // Mouse events are ignored on Linux, so add "Show" option to system tray
                {
                    label: await language.get("show"),
                    icon: nativeImage
                            .createFromPath(path.join(__root,"icon","show.png"))
                            .resize({ width: 16 }),
                    click: () => {
                        win.show()
                        win.focus()
                    },
                    enabled: process.platform === "linux",
                    visible: process.platform === "linux"
                },
                {
                    label: await language.get("exit"),
                    icon: nativeImage
                            .createFromPath(path.join(__root,"icon","close.png"))
                            .resize({ width: 16 }),
                    click: () => {
                        savewindowstate(win)
                        ipcMain.emit("exit",null,"App exited via system tray")
                    }
                }
            ]

            tray.setContextMenu(Menu.buildFromTemplate(template))
            tray.on("double-click",() => win.show())
        }

        updatetray(tray)

        const refreshgamedisplay = () => {
            const { raui } = sanconfig.get().store
            const { steam, ra } = gamedisplaystate
            
            const active = (raui && ra.gamename) ? ra : (!!steam.gamename || steam.achnum === 0 ? steam : ra)
            updatetray(tray!,active.gamename,active.achnum)
            
            win.webContents.send("gamedisplay",{ gamename: active.gamename, achnum: active.achnum } as GameDisplayInfo)
        }

        ipcMain.on("lang",(event,gamename: string | null,num: number) => {
            updatetray(tray!,gamename,num)

            if (!statwin) return

            const workerwin = extwinsstate.stat === "ra" ? raworker : worker
            workerwin && workerwin.webContents.send("stats")
        })

        const createworker = (id: number,ra?: boolean) => {
            const prefix = ra ? "RA" : ""

            const worker = new BrowserWindow({
                title: `Steam Achievement Notifier (V${sanhelper.version}): ${prefix}Worker`,
                width: 100,
                height: 100,
                center: true,
                show: false,
                autoHideMenuBar: true,
                focusable: false,
                fullscreen: false,
                fullscreenable: false,
                minimizable: false,
                maximizable: false,
                resizable: false,
                hasShadow: false,
                movable: false,
                skipTaskbar: true,
                webPreferences: {
                    nodeIntegration: true,
                    contextIsolation: false,
                    backgroundThrottling: false
                }
            })

            log.write("INFO",`"${prefix}Worker" process #${id} created`)

            const config = sanconfig.get()
            
            worker.loadFile(path.join(__root,"dist","app",`${prefix}worker.html`.toLowerCase()))
            ;(sanhelper.devmode || config.get(`${prefix}workerdebug`)) && sanhelper.setdevtools(worker)
            worker.once("closed",() => log.write("EXIT",`"${prefix}Worker" process #${id} closed`))

            return worker
        }

        let worker: BrowserWindow | null = null
        let workerid = 0
        
        ipcMain.on("createworker",() => worker = createworker(++workerid))
        ipcMain.on("worker",(event,args) => console.log(JSON.parse(args)))

        const validateworker = (): Promise<string> => {
            return new Promise<string>((resolve,reject) => {
                if (worker) {
                    worker.destroy()
                    worker = null
                    
                    return reject(`Existing "Worker" process destroyed`)
                }

                const gameicon = path.join(sanhelper.temp,"gameicon.png")
                fs.existsSync(gameicon) && fs.rmSync(gameicon,{ force: true })

                resolve(`No running game or "Worker" processes found. Restarting "Worker" process...`)
            })
        }

        ipcMain.on("validateworker",async () => {
            try {
                ipcMain.emit("appid",null,{ appid: 0 })

                const msg = await validateworker()
                log.write("INFO",msg)

                ipcMain.emit("createworker")
            } catch (err) {
                log.write("WARN",(err as Error).message || err as Error)
                ipcMain.emit("validateworker")
            }
        })

        let raworker: BrowserWindow | null = null
        let raworkerid = 0

        ipcMain.on("createraworker",() => {
            ipcMain.once("raworkerready",() => raworker && raworker.webContents.send("rastart"))
            raworker = createworker(++raworkerid,true)
        })

        sanconfig.get().store.raemus.length && ipcMain.emit("createraworker")

        ipcMain.on("rastart",() => {
            if (raworker) return log.write("WARN",`"rastart" failed: "RAWorker" #${raworkerid} already active`)
            ipcMain.emit("createraworker")
        })
        
        ipcMain.on("rastop",(event,restart?: boolean) => {
            if (!raworker) {
                log.write("WARN",`"rastop" failed: "RAWorker" not active`)
                restart && ipcMain.emit("rastart")
                return
            }
            
            raworker.destroy()
            raworker = null

            restart && ipcMain.emit("rastart")
        })

        // Emitted from `main.ts`
        ipcMain.on("quitforupdate",() => {
            log.write("INFO",`"quitforupdate" event recieved. Closing Worker process...`)
            if (worker) {
                worker.destroy()
                worker = null
            }
        })

        if (!sanhelper.beta) {
            update.setlisteners(win)
            update.check()
        }

        ipcMain.on("checkforupdates",() => !sanhelper.devmode ? update.check() : ipcMain.emit("noupdatetest"))

        const cleartemp = (temp: string) => {
            if (!fs.existsSync(temp) || !fs.readdirSync(temp).length) return log.write("WARN",`"${temp}" is empty`)

            try {
                fs.rmSync(temp,{ recursive: true, force: true })
                fs.mkdirSync(temp,{ recursive: true })
                return log.write("INFO",`"${temp}" directory cleared successfully`)
            } catch (err) {
                log.write("ERROR",`Error clearing "${temp}" directory: ${err as Error}`)

                // Ensure the directory still exists so HDR/icon writes do not fail with ENOENT
                try {
                    fs.mkdirSync(temp,{ recursive: true })
                    log.write("INFO",`"${temp}" directory recreated after clear failure`)
                } catch (mkdirerr) {
                    log.write("ERROR",`Unable to recreate "${temp}": ${mkdirerr as Error}`)
                }
            }
        }

        ipcMain.on("cleariconcache",() => cleartemp(sanhelper.temp))

        const updategameinfo = (workerinfo: WorkerInfo,skipui?: boolean) => {
            const { appid, gamename, achnum, ra } = workerinfo
            
            win.webContents.send(`${ra ? "game" : "app"}id`,workerinfo,skipui)

            gamedisplaystate[ra ? "ra" : "steam"] = {
                ...gamedisplaystate[ra ? "ra" : "steam"],
                gamename: gamename ?? null,
                achnum
            }

            !skipui && refreshgamedisplay()
            
            return appid
        }

        ipcMain.on("appid",(event,workerinfo: WorkerInfo) => appid = updategameinfo(workerinfo))
        ipcMain.on("gameid",(event,workerinfo: WorkerInfo) => gameid = updategameinfo(workerinfo,!sanconfig.get().store.raui))

        ipcMain.on("nostats",(event,workerinfo: WorkerInfo) => {
            gamedisplaystate.steam = {
                ...gamedisplaystate.steam,
                gamename: workerinfo.gamename || `AppID ${workerinfo.appid}`,
                achnum: 0
            }

            refreshgamedisplay()
        })
        
        // Update Game Display/system tray UI on `raui` option toggle
        ipcMain.on("raui",(event,value: boolean) => {
            const workerwin = value ? raworker : worker
            workerwin && workerwin.webContents.send(`${value ? "game" : "app"}id`)
        })

        // plugins.listeners.main(win)
        
        ipcMain.on("runningappid",event => event.reply("runningappid",appid || 0))
        ipcMain.on("workeractive",(event,value: boolean) => win.webContents.send("workeractive",value))

        ipcMain.on("showtrack",(event,gamename: string,ra?: { icon: string, gameartlibhero: string }) => {
            const config = sanconfig.get()
            const { scaleFactor }: Monitor = config.get("monitors").find(monitor => monitor.primary)!

            const trackwin = new BrowserWindow({
                title: `Steam Achievement Notifier (V${sanhelper.version}): Now Tracking`,
                width: Math.round((375 / scaleFactor) * (config.get("nowtrackingscale") / 100)),
                height: Math.round((112.5 / scaleFactor) * (config.get("nowtrackingscale") / 100)),
                autoHideMenuBar: true,
                frame: false,
                transparent: true,
                focusable: false,
                minimizable: false,
                maximizable: false,
                fullscreen: false,
                fullscreenable: false,
                skipTaskbar: sanhelper.devmode,
                movable: false,
                resizable: false,
                show: false,
                webPreferences: {
                    nodeIntegration: true,
                    contextIsolation: false
                }
            })

            trackwin.setIgnoreMouseEvents(true)
            trackwin.setAlwaysOnTop(true,"screen-saver")
            sanhelper.devmode && sanhelper.setdevtools(trackwin)

            trackwin.loadFile(config.get("usecustomfiles") ? path.join(sanhelper.appdata,"customfiles","dist","app","trackwin.html") : path.join(__root,"dist","app","trackwin.html"))

            ipcMain.once("trackwinready",async () => {
                const { width, height } = trackwin.getBounds()
                const bounds = setnotifybounds({ width: width, height: height },null) as { width: number, height: number, x: number, y: number }

                const sendtrackinfo = async (gamename: string,gamearticon: string,gameartlibhero: string) => {
                    trackwin.webContents.send("gamename",await language.get("nowtracking"),gamename,gamearticon,gameartlibhero)
                    shownotify(trackwin,bounds,false,config.get("nowtracking"))
    
                    return setTimeout(() => trackwin.webContents.send("trackwinclose"),4500)
                }

                const steampath = sanhelper.steampath
                const hqicon = ra ? ra.icon : sanhelper.gethqicon(appid)
                const tempdir = sanhelper.temp
                
                const gameartobj = {
                    appid,
                    hqicon,
                    steam3id: 0,
                    steampath,
                    gamename
                }
                
                const getgameartimgs = async (obj: object): Promise<{ icon: string, gameartlibhero: string }> => {
                    return {
                        icon: await gameart.get({ ...obj, type: "icon" } as GameArt).then(res => res).catch(fallback => fallback),
                        gameartlibhero: await gameart.get({ ...obj, type: "library_hero" } as GameArt).then(res => res).catch(fallback => fallback)
                    }
                }

                try {
                    !ra && worker && worker.webContents.send("steam3id",true)

                    const { steam3id, skipss } = ra ? { steam3id: 0, skipss: true } : await new Promise<{ steam3id: number, skipss?: boolean }>(resolve => ipcMain.once("steam3id",async (event,steam3id: number = 0,skipss?: boolean) => resolve({ steam3id, skipss })))
                    const { icon, gameartlibhero } = ra ?? await getgameartimgs({ ...gameartobj, steam3id })
                    const gamearticon = ra ? null : await gameart.convertICO(icon,tempdir)

                    skipss && sendtrackinfo(gamename,gamearticon || icon,gameartlibhero)
                } catch (err) {
                    log.write("ERROR",`Error sending tracking info to Worker: ${err}`)
                    
                    const { icon, gameartlibhero } = ra ?? await getgameartimgs(gameartobj)
                    const gamearticon = ra ? null : await gameart.convertICO(icon,tempdir)

                    sendtrackinfo(gamename,gamearticon ?? icon,gameartlibhero)
                }
            })

            ipcMain.once("trackwinclose",() => trackwin.destroy())
        })

        ipcMain.on("trackwinerror",(event,err) => log.write("ERROR",err))

        ipcMain.on("errordialog",(event,obj: Electron.MessageBoxSyncOptions) => {
            const objcopy = {...obj}

            Object.assign(objcopy,{
                title: `Steam Achievement Notifier (V${sanhelper.version}): ${obj.title}`,
                noLink: true,
                icon: path.join(__root,"img","32x32.png")
            })

            const msgbox = dialog.showMessageBoxSync(win,objcopy)
            event.reply("errordialog",msgbox)
        })

        ipcMain.on("displays",event => {
            event.reply("displays",{
                primary: screen.getPrimaryDisplay(),
                all: screen.getAllDisplays()
            })
        })

        win.on("resized",() => {
            const config = sanconfig.get()
            const { width, height, x, y } = win.getBounds()

            return config.set({
                width: width,
                height: height,
                x: x,
                y: y
            })
        })

        const setwinsize = () => {
            const config = sanconfig.get()
            const { scaleFactor } = config.get("monitors").find(monitor => monitor.primary) || screen.getPrimaryDisplay()

            // Default Target Resolution:
            // 700 (1050 / 1.5x) x 500 (750 / 1.5x) @ 1.5x scaleFactor
            const windefault = {
                width: Math.round(1050 / scaleFactor),
                height: Math.round(750 / scaleFactor)
            }

            const { width, height } = windefault

            return new Promise<void>(resolve => {
                win.hide()
                win.setPosition(0,0)

                for (const win of [extwin,statwin,gametimerwin]) {
                    win && win.setPosition(0,0)
                }

                resolve()
            })
            .then(() => {
                win.setSize(width,height)

                const extwinsmap = new Map<BrowserWindow | null,ExtWins>([
                    [extwin,"ext"],
                    [statwin,"stat"],
                    [gametimerwin,"gametimer"]
                ])

                for (const [extwin,type] of extwinsmap) {
                    if (!extwin) continue
                    config.delete(`${type}winpos`) // Clear config values of active windows so `sanconfig.defaultextwins[type]` resets to default values (instead of re-applying existing persisted config values again)

                    const { width, height } = sanconfig.defaultextwins[type]
                    
                    extwin.setSize(width,height)
                    setwinbounds(config,type,extwin)
                }
            })
            .finally(() => {
                win.center()
                win.show()

                const { x, y } = win.getBounds()
                return config.set({ width, height, x, y })
            })
        }

        const displayschanged = (action: "added" | "removed" | "updated",display?: Electron.Display,) => {
            if (display) {
                const { id, label, bounds: { width, height }, scaleFactor } = display
                log.write("INFO",`Display ${action} ("${label}" | ${id} | ${width} x ${height} | ${scaleFactor}x)`)
            }

            win.webContents.send("displaysupdated")
            ipcMain.once("monitorsupdated",event => event.reply("monitorsupdated"))
        }

        screen.on("display-added",(event,newdisplay) => displayschanged("added",newdisplay))
        screen.on("display-removed",(event,olddisplay) => displayschanged("removed",olddisplay))
        screen.on("display-metrics-changed",(event,{ id, label, bounds: { width, height }, scaleFactor },changed) => {
            return new Promise<void>(resolve => {
                ["bounds","scaleFactor","rotation"].forEach(metric => {
                    if (!changed.includes(metric)) return
                    log.write("INFO",`Display "${metric}" updated ("${label}" | ${id} | ${width} x ${height} | ${scaleFactor}x)`)
                })

                resolve()
            })
            .finally(() => displayschanged("updated"))
        })

        ipcMain.on("resetwin",setwinsize)

        ipcMain.on("restartapp",() => {
            win.show()
            win.focus()
            win.webContents.send("restartapp")
        })

        ipcMain.on("startwin",(event,value: boolean) => {
            if (process.platform === "linux") {
                const autostartpath = path.join(process.env.HOME!,".config","autostart")
                const shortcutpath = path.join(autostartpath,`Steam Achievement Notifier (V${sanhelper.version}).desktop`)

                try {
                    if (!value && fs.existsSync(shortcutpath)) return fs.rmSync(shortcutpath)

                    !fs.existsSync(autostartpath) && fs.mkdirSync(autostartpath)
                    !fs.existsSync(shortcutpath) && fs.writeFileSync(shortcutpath,sanhelper.linuxshortcut)
                } catch (err) {
                    log.write("ERROR",`Error ${!value ? "removing" : "creating"} autostart entry: ${err}`)
                }

                return
            }

            app.setLoginItemSettings({
                name: `Steam Achievement Notifier (V${sanhelper.version})`,
                openAtLogin: value
            })

            sanhelper.devmode && log.write("INFO",JSON.stringify(app.getLoginItemSettings(),null,4))
        })

        // Clean up after installs of previous version
        if (!sanhelper.devmode) {
            const legacydir = update.getlegacydir()
            const legacyversion = legacydir && /\(V(\d+\.\d+)\)/.exec(path.basename(legacydir))?.[1]
            
            if (legacyversion) {
                const { desktop, startwin } = sanconfig.get().store
                update.cleanup(legacyversion,desktop,startwin) // Calls `ipcMain.emit("startwin",null,true)`, so needs to be called after the "startwin" listener is set up
            }
        }

        ipcMain.on("restart",(event,reason: string) => {
            return new Promise(async (resolve,reject) => {
                if (reason !== "Reset App confirmed by user") return resolve(reason)
                    
                await new Promise<void>(resolve => {
                    ipcMain.once("clearls",(event,msg) => {
                        log.write("INFO",msg as string)
                        resolve()
                    })

                    win.webContents.send("clearls")
                })

                try {
                    fs.rmSync(path.join(sanhelper.appdata,"config.json"))
                    fs.rmSync(path.join(sanhelper.appdata,"customfiles"),{ recursive: true, force: true })
                    resolve(reason)
                } catch (err) {
                    reject(`Error removing application data: ${err}`)
                }
            })
            .then(msg => log.write("INFO",msg as string))
            .catch(err => log.write("ERROR",err as string))
            .finally(async () => {
                app.relaunch(process.platform === "linux" && !sanhelper.devmode ? { execPath: process.env.APPIMAGE } : undefined)
                log.write("EXIT",`Exited due to "restart" event: ${reason || `No restart reason provided.`}`)

                try {
                    fs.renameSync(path.join(sanhelper.appdata,"logs","san.log"),path.join(sanhelper.appdata,"logs","san_reset.log"))
                } catch (err) {
                    console.log(err)
                }

                app.exit()
            })
        })

        const createextwin = (config: Store<Config>,type: ExtWins,value: boolean) => {
            if (!value) {
                closewin(type)
                return null
            }

            const { x, y } = config.get(`${type}winpos`)
            const { wintitle, width, height, minWidth, minHeight } = sanconfig.defaultextwins[type]

            const win = new BrowserWindow({
                title: `Steam Achievement Notifier (V${sanhelper.version}): ${wintitle || "!!!MISSING"}`,
                width,
                height,
                minWidth,
                minHeight,
                x,
                y,
                autoHideMenuBar: true,
                fullscreen: false,
                fullscreenable: false,
                minimizable: false,
                maximizable: false,
                resizable: type !== "ext",
                movable: true,
                frame: false,
                transparent: true,
                skipTaskbar: false,
                alwaysOnTop: type !== "ext" && config.get(`${type}winaot`),
                webPreferences: {
                    nodeIntegration: true,
                    contextIsolation: false,
                    backgroundThrottling: false
                }
            })

            type === "ext" && !config.get("nohwa") && win.setOpacity(config.get("extwinshow") ? 1 : (sanhelper.devmode ? 0.5 : 0)) // `extwin` does not render content if transparency is set while HWA is disabled
            type !== "ext" && win.setIgnoreMouseEvents(config.get(`${type}winaot`))
            type === "gametimer" && win.setAspectRatio(2.5/1)

            if (type === "stat") {
                win.on("moved",() => setwinbounds(config,"stat",statwin!))
                win.on("resized",() => setwinbounds(config,"stat",statwin!))
                win.on("will-resize",(event,bounds) => setprogressbarwinbounds(bounds,event))
            }

            win.loadFile(path.join(__root,"dist","app",`${type}win.html`))
            sanhelper.devmode && sanhelper.setdevtools(win)

            setTimeout(() => win.setBounds({ x, y, width, height }),250) // Saved `config.get("statwinpos").height` value is not applied when positioned on a secondary monitor unless a timeout is used here

            return win
        }

        const closewin = (type: string) => {
            // Needs explicit assignment to avoid "Object has been destroyed" error
            if (type === "ext") {
                if (!extwin) return log.write("WARN",`"${type}win" not found`)

                extwin.close()
                extwin = null
            }
            
            if (type === "stat") {
                if (!statwin) return log.write("WARN",`"${type}win" not found`)

                statwin && statwin.close()
                statwin = null
            }

            if (type === "gametimer") {
                if (!gametimerwin) return log.write("WARN",`"${type}win" not found`)

                gametimerwin && gametimerwin.close()
                gametimerwin = null
            }
        }

        const setwinbounds = (config: Store<Config>,type: ExtWins,win: BrowserWindow) => {
            const { x, y, width, height } = win.getBounds()
            const bounds: { x: number, y: number, width?: number, height?: number } = { x, y }

            if (type !== "ext") {
                bounds.width = roundbounds(width,"size")
                bounds.height = roundbounds(height,"size")
            }

            config.set(`${type}winpos`,bounds)
        }

        const setwinclosevalue = (config: Store<Config>,type: ExtWins,reopenonlaunch: boolean) => {
            log.write("EXIT",`${defaultextwins[type].wintitle || "!!!MISSING"} Window ${reopenonlaunch ? "destroyed" : "closed"}.`)
            config.set(`${type}win`,reopenonlaunch)
            ipcMain.emit("configupdated",null,config.store)
        }

        ipcMain.on("extwin",(event,value: boolean) => {
            const config = sanconfig.get()
            const { notifymax } = config.store
            
            if (value && notifymax > 1) {
                log.write("WARN",`Max notifications currently set to ${notifymax}, and Stream Notifications does not support more than 1 notification at a time. Resetting to 1...`)
                config.set("notifymax",1)
            }

            win.webContents.send("notifymax",value)

            let reopenonlaunch = true // If `reopenonlaunch` is true when the app closes, the window reopens next time the app is launched (as it writes bool value to config)

            extwin = createextwin(config,"ext",value)
            if (!extwin) return

            extwin.on("moved",() => setwinbounds(config,"ext",extwin!))

            extwin.once("close",() => {
                setwinbounds(config,"ext",extwin!)
                reopenonlaunch = false
            })

            extwin.once("closed",() => {
                setwinclosevalue(config,"ext",reopenonlaunch)
                extwin = null
            })
        })

        ipcMain.on("extwinshow",(event,show: boolean) => extwin && extwin.setOpacity(show ? 1 : (sanhelper.devmode ? 0.5 : 0)))
        ipcMain.on("closeextwin",() => closewin("ext"))
        
        ipcMain.on("extwinsstate",(event,payload: ExtWinsPayload) => {
            const { win, state } = payload
            extwinsstate[win] = state
        })

        const setprogressbarwinbounds = (bounds: Electron.Rectangle,event?: any) => {
            const config = sanconfig.get()
            const { statwintype } = config.store
            if (statwintype !== "progressbar") return

            const ratio = 2.25
            event?.preventDefault()

            statwin!.setBounds({ ...bounds, height: Math.round(bounds.width / ratio) })
        }

        ipcMain.on("statwin",(event,value: boolean) => {
            if (value && statwin) return log.write("WARN",`${defaultextwins.stat.wintitle} window already active`)
            
            const config = sanconfig.get()

            let reopenonlaunch = true // If `reopenonlaunch` is true when the app closes, the window reopens next time the app is launched (as it writes bool value to config)
            
            statwin = createextwin(config,"stat",value)
            if (!statwin) return
            
            ipcMain.once("statwinready",() => {
                if (!statwin) return

                const { statwinaot, statwinunlockonly, statwinunlockonlydisplaytime } = config.store
                
                if (value) {
                    statwin.webContents.send("statwinaot",statwinaot)
                    statwin.webContents.send("statwinunlockonly",{ unlockonly: statwinunlockonly, displaytime: statwinunlockonlydisplaytime })
                }
                
                const workerwin = extwinsstate.stat === "ra" ? raworker : worker
                workerwin && workerwin.webContents.send("stats",true)
            })

            statwin.once("close",() => {
                setwinbounds(config,"stat",statwin!)
                reopenonlaunch = false
            })

            statwin.once("closed",() => {
                setwinclosevalue(config,"stat",reopenonlaunch)
                statwin = null
            })
        })

        ipcMain.on("statwinaot",(event,value: boolean) => {
            if (!statwin) return

            statwin.setAlwaysOnTop(value)
            statwin.setIgnoreMouseEvents(value)

            statwin.webContents.send("statwinaot",value)
        })

        ipcMain.on("statwintype",(event,value: "default" | "progressbar") => {
            if (!statwin) return
            
            setTimeout(() => {
                const { minWidth, minHeight } = sanconfig.defaultextwins["stat"] // Do not use the cached global (i.e. `defaultextwins["statwin"]`), as the dynamic values do not get updated
                const bounds = statwin!.getBounds()

                statwin!.setMinimumSize(minWidth,minHeight)

                const newbounds = {
                    x: roundbounds(bounds.x,"pos"),
                    y: roundbounds(bounds.y,"pos"),
                    width: roundbounds(Math.max(bounds.width,minWidth),"size"),
                    height: roundbounds(Math.max(bounds.height,minHeight),"size")
                }
                
                statwin!.setBounds(newbounds)
                setprogressbarwinbounds(newbounds)

                statwin!.webContents.send("statwintype",value)
            },250) // New `minWidth`/`minHeight` are prevented on select change unless a timeout is used here
        })

        ipcMain.on("statwinunlockonly",(event,value: boolean,displaytime?: number,show?: boolean) => {
            if (!statwin) return
            const { statwinunlockonlydisplaytime } = sanconfig.get().store

            statwin && statwin.webContents.send("statwinunlockonly",{
                unlockonly: value,
                displaytime: displaytime ?? statwinunlockonlydisplaytime,
                show
            })
        })

        let runningstatwin: Record<"steam" | "ra",number> = { steam: 0, ra: 0 }

        ipcMain.on("stats",async (event,statsobj: StatsObj,init?: boolean) => {
            if (!statwin) return
            
            const { appid, ra } = statsobj
            const active = ra ? "ra" : "steam"
            const inactive = ra ? "steam" : "ra"

            if (runningstatwin[inactive] !== 0) return log.write("WARN",`${defaultextwins.stat.wintitle} already active for ${inactive === "ra" ? "RA Game" : "App"}ID ${runningstatwin[inactive]}`)
            
            runningstatwin[active] = appid
            
            const section = ["settings","streaming","content"]
            const translations: StatsObjTranslations = {
                nogame: await language.get("game",["app","content"]),
                noachievements: await language.get("noachievements",[...section]),
                startgame: await language.get("startgame",[...section]),
                max: await language.get("max",[...section]),
                custom: await language.get("custom",[...section]),
                congrats: await language.get("congrats"),
                gamecompletedesc: await language.get("gamecompletedesc"),
            }

            statwin.webContents.send("stats",statsobj,translations,init)
        })

        ipcMain.on("steamlang",() => statwin && worker && worker.webContents.send("steamlang"))

        ipcMain.on("shortcut",(event,shouldregister?: boolean) => {
            globalShortcut.unregisterAll()
            win.webContents.send("noshortcuts",sanconfig.get().store.noshortcuts)

            if (shouldregister === false) return

            const config = sanconfig.get()
            config.get("shortcuts") && (["main",...(config.get("trophymode") ? ["semi"] : []),"rare","plat"] as NotifyType[]).forEach(type => globalShortcut.register(config.get(`customisation.${type}.shortcut`) as string,() => win.webContents.send("shortcut",type)))

            for (const type of (["stat","gametimer"] as const)) {
                globalShortcut.register(config.get(`${type}winshortcut`) as string,() => {
                    const value = config.get(`${type}win`)
                    config.set(`${type}win`,!value)
                    ipcMain.emit(`${type}win`,null,!value)
                })
            }

            globalShortcut.register(config.get("replaynotifyshortcut") as string,() => ipcMain.emit("replaynotify"))
            syncpauseshortcut()
        })

        ipcMain.on("loadfile",async (event,filetype) => {
            const type = new Map<string,{ name: string, extensions: string[] }>([
                ["img",{ name: await language.get("image"), extensions: ["png","svg","jpg","jpeg","gif"] }],
                ["audio",{ name: await language.get("audio"), extensions: ["mp3","wav","ogg","aac"] }],
                ["dir",{ name: await language.get("folder"), extensions: [] }],
                ["font",{ name: await language.get("font"), extensions: ["ttf","otf","woff","woff2"] }],
                ["log",{ name: await language.get("logfile",["settings","ra","content"]), extensions: ["log","txt"] }],
                ["sanbak",{ name: await language.get("backup",["settings","advanced","content"]), extensions: ["sanbak"] }]
            ])

            const isfile = filetype !== "dir"

            const filedialog = dialog.showOpenDialogSync({
                title: `Steam Achievement Notifier (V${sanhelper.version}): ${await language.get("select")} ${type.get(filetype)!.name}`,
                buttonLabel: await language.get("select"),
                properties: [
                    `open${isfile ? "File" : "Directory" }`,
                    "dontAddToRecent"
                ],
                ...(isfile && { filters: [type.get(filetype)!] })
            })

            event.reply("loadfile",filedialog)
        })

        const queue: WinType[] = []
        // Screenshot Only: show SAN's notification only after the capture is saved, so Steam's toast can still be in frame
        const pendingScreenshotOnly = new Map<number,{ wintypeobj: WinType, prep: Promise<void> }>()
        const earlyCaptureStarted = new Set<number>()
        const earlyCaptureFinished = new Map<number,number | undefined>()
        const runningmap = new Map<number,BrowserWindow | Notification>()
        
        const pausemap = new Map<number,"paused" | "closing">()
        const finishmap = new Map<number,() => void>()
        const customisationmap = new Map<number,Customisation>()

        // The pause shortcut is only registered while a pausable notification is on screen
        const syncpauseshortcut = () => {
            const config = sanconfig.get()
            const { notifycard, notifycardshortcut, noshortcuts, notifymax } = config.store

            const [id] = runningmap.keys()
            const pausable = notifycard && !noshortcuts && notifymax === 1 && runningmap.get(id) instanceof BrowserWindow

            globalShortcut.unregister(notifycardshortcut)
            if (!pausable) return

            !globalShortcut.register(notifycardshortcut,() => ipcMain.emit("pausenotify")) && log.write("WARN",`Unable to register "notifycardshortcut" "${notifycardshortcut}" - it may already be in use by another application`)
        }

        const clearpause = (id: number) => {
            pausemap.delete(id)
            finishmap.delete(id)
            customisationmap.delete(id)
            syncpauseshortcut()
        }
                    
        // Pauses/resumes the notification's animations (including `offscreenwin` if `extwin` is active), pauses the progress circle and increases window height
        const setplayback = (id: number,pause: boolean,shortcut: string,pos?: NotifyPos) => {
            for (const notifywin of [notifywins.get(id),offscreenwins.get(id)]) {
                if (notifywin instanceof BrowserWindow && !notifywin.isDestroyed()) {
                    notifywin.webContents.send("playback",pause,shortcut,pos)
                    notifywin.on("will-resize",event => event.preventDefault())
                }
            }

            win.webContents.send("notifypause",pause)
        }
        
        const posmap = new Map<"topleft" | "topcenter" | "topright" | "bottomleft" | "bottomcenter" | "bottomright",{ y: number, items: { id: number, win: BrowserWindow, bounds: { width: number, height: number, x: number, y: number }, type: NotifyType }[] }>()

        const gameartobj: GameArtObj = {
            icon: "../img/gameicon.png",
            libhero: "../img/sanimgbg.png",
            logo: "../img/gameicon.png"
        }

        ipcMain.on("notify",async (event,notify: Notify,iswebview?: "customiser" | "sspreview" | null,monitorid?: number) => {
            const config = sanconfig.get()
            
            if (config.get("soundonly")) {
                if (!iswebview) {
                    win.webContents.send("soundonly",notify.type)
                    log.write("INFO",`"Sound-Only Mode" activated`)
                }

                return
            }

            if (!notify.istestnotification && config.get("exportachdata")) {
                const achdata = path.join(sanhelper.appdata,"achdata.json")

                try {
                    const notifycopy = { ...notify }
                    
                    delete (notifycopy as any).customisation
                    notifycopy.gameicon = !notify.ra ? path.join(sanhelper.temp,"gameicon.png").replace(/\\/g,"/") : notify.gameicon

                    fs.writeFileSync(achdata,JSON.stringify(notifycopy,null,4))
                    log.write("INFO",`Exported achievement data for "${notify.name}" to "${achdata}"`)
                } catch (err) {
                    log.write("ERROR",`Unable to export achievement data for "${notify.name}": ${err}`)
                }
            }

            const { syncedtheme } = (await import("./usertheme")).usertheme
            notify.customisation = syncedtheme(config,notify.customisation)

            config.get("notifymax") > 1 && (notify.customisation = { ...notify.customisation, scale: config.get("customisation.main.scale") as number }) // Set all notifications to use the same scaling when Max Notifications > 1

            const { preset } = notify.customisation
            const deferssonly = !iswebview && config.get("screenshots") === "ssonly" && notify.customisation.ssenabled && preset !== "os"
            let resolveprep = () => {}
            const prep = deferssonly ? new Promise<void>(resolve => { resolveprep = resolve }) : Promise.resolve()

            if (!iswebview) {
                const wintypeobj = preset === "os" ? {
                    type: "Notification",
                    notify,
                    options: {
                        timeoutType: "never",
                        silent: true
                    } as NotificationConstructorOptions
                } : {
                    type: "BrowserWindow",
                    notify,
                    options: {
                        title: `Steam Achievement Notifier (V${sanhelper.version}): Notification`,
                        alwaysOnTop: true,
                        frame: false,
                        transparent: true,
                        focusable: false,
                        fullscreen: false,
                        fullscreenable: false,
                        maximizable: false,
                        minimizable: false,
                        autoHideMenuBar: true,
                        hasShadow: false,
                        movable: false,
                        resizable: true,
                        skipTaskbar: sanhelper.devmode,
                        webPreferences: {
                            nodeIntegration: true,
                            contextIsolation: false,
                            backgroundThrottling: false
                        }
                    } as BrowserWindowConstructorOptions
                }

                if (deferssonly) {
                    pendingScreenshotOnly.set(notify.id,{ wintypeobj: { ...wintypeobj, order: 0 } as WinType, prep })
                    // Show the notification if capture does not finish
                    setTimeout(() => {
                        if (!pendingScreenshotOnly.has(notify.id)) return
                        log.write("WARN",`Screenshot Only capture timed out for id ${notify.id} - showing notification anyway`)
                        ipcMain.emit("ssonly_screenshot_done",null,notify,monitorid)
                    },10000)
                } else {
                    queue.push({ ...wintypeobj, order: queue.length } as WinType)

                    // Sort 100% notifications last. `set` is the author's plat subtype.
                    queue.sort((a,b) => {
                        const aplat = sanhelper.plattype(a.notify.type)
                        const bplat = sanhelper.plattype(b.notify.type)
                        if (aplat && !bplat) return 1
                        if (!aplat && bplat) return -1

                        return a.order - b.order // Otherwise, preserve original order
                    }).forEach((obj,i) => obj.order = i) // Normalise to sequential order

                    const orders = queue.map(obj => obj.order)
                    const duplicates = orders.some((order,i) => orders.indexOf(order) !== i) // Safeguard to prevent duplicate `order` IDs if found

                    if (duplicates) {
                        log.write("WARN",`Notification queue contains duplicate order IDs - renormalising...`)
                        queue.forEach((obj,i) => obj.order = i)
                    }
                }
            }

            try {
                // Test, plat, and set notifications do not send `earlycapture`
                if (deferssonly && !earlyCaptureStarted.has(notify.id)) {
                    worker && worker.webContents.send("steam3id")
                    await new Promise<void>(resolve => setImmediate(resolve))
                    screenshot.configuresrc(notify,monitorid).catch(err => log.write("ERROR",`configuresrc: ${err as Error}`))
                }

                earlyCaptureStarted.delete(notify.id)

                const info = await buildnotify(notify)

                const steampath = sanhelper.steampath
                const __temp = sanhelper.temp
                const steam3id = notify.steam3id
                const hqicon = sanhelper.gethqicon(appid)
                const keypath = `customisation.${notify.type}`

                if (config.get(`${keypath}.bgstyle`) === "gameart" || config.get(`${keypath}.usegameicon`)) {
                    if (notify.ra) {
                        for (const [key,value] of Object.entries({
                            icon: notify.gameicon!,
                            libhero: notify.libhero!,
                            logo: notify.gameicon!
                        })) {
                            gameartobj[key] = value
                        }
                    } else {
                        // Gets all Game Art img files
                        for (const [key,value] of Object.entries(await gameart.getall(
                            { appid, hqicon, steam3id, steampath },
                            __temp,
                            __root
                        ))) {
                            gameartobj[key] = value
                        }
                    }
                }
                
                if (iswebview === "customiser") {
                    const { ssalldetails, screenshots, notifylinemode, notifyoverflow } = config.store
                    const { icon, libhero, logo } = gameartobj

                    return win.webContents.send("customisernotify",{
                        info,
                        customisation: notify.customisation,
                        iswebview,
                        steampath,
                        steam3id: notify.steam3id,
                        hqicon,
                        temp: sanhelper.temp,
                        ssalldetails,
                        screenshots,
                        gamearticon: icon,
                        gameartlibhero: libhero,
                        gameartlogo: logo,
                        notifylinemode,
                        notifyoverflow
                    } as Info)
                }

                if (!deferssonly) {
                    worker && worker.webContents.send("steam3id")
                    preset !== "os" && notify.customisation.ssenabled && await screenshot.configuresrc(notify,monitorid)
                }

                win.webContents.send("queue",queue)

                if (deferssonly) {
                    // Capture may have finished before notify prep completed
                    if (earlyCaptureFinished.has(notify.id)) {
                        const finishedmonitorid = earlyCaptureFinished.get(notify.id)
                        earlyCaptureFinished.delete(notify.id)
                        ipcMain.emit("ssonly_screenshot_done",null,notify,finishedmonitorid ?? monitorid)
                    }

                    return
                }

                checkifrunning(info,monitorid)
            } finally {
                resolveprep()
            }
        })

        // Unlock path: wait out Screenshot Delay, then fire the Steam hotkey and SAN capture together
        ipcMain.on("earlycapture",async (event,notify: Notify,monitorid?: number) => {
            const config = sanconfig.get()
            if (config.get("screenshots") !== "ssonly" || !notify.customisation.ssenabled || notify.customisation.preset === "os") return
            if (earlyCaptureStarted.has(notify.id)) return

            earlyCaptureStarted.add(notify.id)
            log.write("INFO",`Early Screenshot Only capture started for "${notify.apiname}" (id: ${notify.id})`)

            const delaysec = config.get("ssdelay")
            if (delaysec > 0) {
                log.write("INFO",`Applying Screenshot Delay (${delaysec}s) before Steam/SAN capture...`)
                await new Promise<void>(resolve => setTimeout(resolve,delaysec * 1000))
            }

            await takesteamss(notify.steam3id)
            screenshot.configuresrc(notify,monitorid,{ skipdelay: true }).catch(err => log.write("ERROR",`earlycapture configuresrc: ${err as Error}`))
        })

        ipcMain.on("ssonly_screenshot_done",async (event,notify: Notify,monitorid?: number) => {
            const pending = pendingScreenshotOnly.get(notify.id)
            if (!pending) {
                // Capture finished before the full notify handler registered pending state
                earlyCaptureFinished.set(notify.id,monitorid)
                return
            }

            pendingScreenshotOnly.delete(notify.id)
            earlyCaptureFinished.delete(notify.id)

            // Wait for gameart/buildnotify prep that runs in parallel with the capture
            await pending.prep

            // Use the full notify (localised name/icon), not the early-capture placeholder
            const fullnotify = pending.wintypeobj.notify
            const info = await buildnotify(fullnotify)
            queue.push({ ...pending.wintypeobj, order: queue.length } as WinType)

            // Sort 100% notifications last. `set` is the author's plat subtype.
            queue.sort((a,b) => {
                const aplat = sanhelper.plattype(a.notify.type)
                const bplat = sanhelper.plattype(b.notify.type)
                if (aplat && !bplat) return 1
                if (!aplat && bplat) return -1
                return a.order - b.order
            }).forEach((obj,i) => obj.order = i)

            if (fs.existsSync(screenshot.srcpath(fullnotify.id))) {
                await screenshot.createsswin("ssonly",fullnotify)
            } else {
                log.write("WARN",`Screenshot Only capture missing for ID ${fullnotify.id} - notification shown without screenshot file`)
            }

            win.webContents.send("queue",queue)
            checkifrunning(info,monitorid)
        })

        const buildnotify = async (notify: Notify): Promise<BuildNotifyInfo> => {
            const config = sanconfig.get()
            const { id, type, customisation, gamename, steam3id, apiname, icon, percent, hidden } = notify
            const text = await sanhelper.getnotifytext(notify)

            return {
                id,
                type,
                appid,
                gamename,
                steam3id,
                apiname,
                name: notify.name,
                unlockmsg: (customisation.usecustomtext && await sanhelper.resolvevars(customisation.customtextunlockmsg,notify)) || (type === "set" ? (gamename || await language.get("gametitle")) : notify.type === "plat" ? await language.get("congrats") : await language.get("achievementunlocked")),
                title: (customisation.usecustomtext && await sanhelper.resolvevars(customisation.customtexttitle,notify)) || text.title,
                desc: (customisation.usecustomtext && await sanhelper.resolvevars(customisation.customtextdesc,notify)) || text.desc,
                icon,
                percent: {
                    value: sanhelper.plattype(type) ? 0 : percent,
                    rarity: config.get("rarity"),
                    semirarity: config.get("semirarity"),
                    isplat: sanhelper.plattype(type)
                },
                hidden,
                notifycardprogresslbl: (customisation.usecustomtext && await sanhelper.resolvevars(customisation.customtextnotifycardprogresslbl,notify)) || text.progresslbl,
                notifycardprogressnum: sanhelper.gettotalpercent(notify)
            } as BuildNotifyInfo
        }

        const setnotifybounds = (dims: { width: number, height: number, x?: number, y?: number },type: NotifyType | null,offset = 20,wintype?: "extwin" | "sswin",customisation?: Customisation) => {
            const config = sanconfig.get()
            if (config.get("soundonly")) return
        
            const custompos = customisation ? customisation.custompos : config.get(`customisation.${type}.custompos`) as { x: number, y: number }
            const monitor = (dims.x !== undefined && dims.y !== undefined) ? screen.getDisplayNearestPoint({ x: dims.x, y: dims.y }) : ((customisation ? customisation.usecustompos : (config.get(`customisation.${type}.usecustompos`))) ? screen.getDisplayNearestPoint({ x: custompos.x, y: custompos.y }) : screen.getPrimaryDisplay())
            const scale = type ? (customisation ? customisation.scale : config.get(`customisation.${type}.scale`) as number) / 100 : 1
        
            // "screenwidth"/"screenheight" already have scaleFactor applied when returned as Electron.Display
            const screenwidth = monitor.bounds.width
            const screenheight = monitor.bounds.height
            const notifywidth = dims.width * scale
            const ssheight = (type && wintype !== "sswin" && config.get("screenshots") === "overlay" && customisation && customisation.ssdisplay) ? 175 : 0
        
            const bordersize = 50
            const glowsize = type ? bordersize * scale : 0

            const notifycard = !!type && wintype !== "sswin" && !!config.get("notifycard")
            const cardwindowheight = 175 * scale
            const cardpad = 25 * scale
            const cardglowspace = 30 * scale

            const notifyheight = notifycard ? Math.max(cardwindowheight, (dims.height + ssheight) * scale + cardpad) + cardglowspace + glowsize : (dims.height + ssheight) * scale

            // `!offset ? 0 : ...` fixes issue where presets containing HTML with a `meta` tag "offset" attribute value of 0 would still be assigned an offset, causing incorrect placement
            const top = !offset ? 0 : ((glowsize / 2) * -1) + (bordersize / 2)
            const bottom = !offset ? 0 : (glowsize / 2) - (bordersize / 2)
        
            const positions = {
                topleft: { x: top, y: top },
                topcenter: { x: (screenwidth / 2) - ((notifywidth + glowsize) / 2), y: top },
                topright: { x: (screenwidth - (notifywidth + glowsize) - top), y: top },
                bottomleft: { x: top, y: (screenheight - (notifyheight + glowsize) + bottom) },
                bottomcenter: { x: (screenwidth / 2) - ((notifywidth + glowsize) / 2), y: (screenheight - (notifyheight + glowsize) + bottom) },
                bottomright: { x: (screenwidth - (notifywidth + glowsize) + bottom), y: (screenheight - (notifyheight + glowsize) + bottom) }
            } as Positions
        
            const { x, y } = (type && wintype === "extwin") ? { x: 0, y: 0 } : (type ? (((customisation ? customisation.usecustompos : config.get(`customisation.${type}.usecustompos`)) ? custompos : positions[(customisation ? customisation.pos : config.get(`customisation.${type}.pos`)) as "topleft" | "topcenter" | "topright" | "bottomleft" | "bottomcenter" | "bottomright"])) : positions[config.get("nowtrackingpos")])
        
            return {
                width: notifywidth + glowsize,
                height: notifyheight + glowsize,
                x,
                y
            }
        }

        const shownotify = (win: BrowserWindow,bounds: { width: number, height: number, x: number, y: number },isextwin?: boolean,istrackwin?: boolean) => {
            const { width, height, x, y } = bounds
            const { extwin, extwinnotify } = sanconfig.get().store
            const offscreenpx: number | null = process.platform === "linux" && extwin && !extwinnotify ? 10000  : null
            
            isextwin && win.setResizable(true)
            win.setSize(Math.round(width),Math.round(height))

            !isextwin && win.setPosition(Math.round(x as number),offscreenpx ?? Math.round(y as number))
            istrackwin && win.show()
        }

        const notifywins = new Map<number,BrowserWindow | Notification | null>()
        const offscreenwins = new Map<number,BrowserWindow | null>()

        const iscardclickable = () => {
            const { notifycard, notifycardclick, notifymax } = sanconfig.get().store
            return notifycard && notifycardclick && notifymax === 1
        }

        const checkifrunning = (info: BuildNotifyInfo,monitorid?: number): any => {
            const i = queue.findIndex(obj => obj.notify.id === info.id)
            if (runningmap.size > (sanconfig.get().store.notifymax - 1) || queue[i].order !== 0) return setTimeout(() => checkifrunning(info,monitorid),1000)

            if (!queue[i].notify.istestnotification) {
                replay = { queueobj: queue[i], src: monitorid }
                win.webContents.send("allowreplay",replay)
            }

            const config = sanconfig.get()
            const { type, notify, notify: { customisation }, options } = queue.splice(i,1)[0]

            for (const queueobj of queue) {
                queueobj.order -= 1
            }
            
            if (type === "Notification") {
                // `toastXML` overrides all other options on Windows, but not on other platforms
                notifywins.set(notify.id,new Notification({
                    ...options,
                    title: info.title,
                    subtitle: info.unlockmsg,
                    body: info.desc,
                    icon: info.icon,
                    toastXml: `
                        <toast scenario="reminder">
                            <audio silent="true"></audio>
                            <visual>
                                <binding template="ToastGeneric">
                                    <text>${info.title}</text>
                                    <text>${info.unlockmsg}</text>
                                    <text>${info.desc}</text>
                                    <image placement="appLogoOverride" src="${info.icon}" alt="${info.apiname} Achievement Icon"/>
                                </binding>
                            </visual>
                            <actions>
                                <action content="Dismiss" arguments="action=dismiss"/>
                            </actions>
                        </toast>
                    `
                }))

                notifywins.get(notify.id)!.show()
            } else {
                notifywins.set(notify.id,new BrowserWindow(options))

                for (const [id,offscreenwin] of offscreenwins) {
                    offscreenwin && offscreenwin.destroy()
                }

                offscreenwins.clear() // For now, make sure only one `offscreenwin` exists at a time

                offscreenwins.set(notify.id,!extwin ? null : new BrowserWindow({
                    ...options,
                    title: `Steam Achievement Notifier (V${sanhelper.version}): Offscreen Notification`,
                    x: 0,
                    y: 0,
                    show: false,
                    webPreferences: {
                        nodeIntegration: true,
                        contextIsolation: false,
                        backgroundThrottling: false,
                        offscreen: {
                            deviceScaleFactor: screen.getPrimaryDisplay().scaleFactor
                        }
                    }
                }))

                offscreenwins.get(notify.id)?.webContents.setFrameRate(config.get("extwinframerate"))
                sanhelper.devmode && offscreenwins.get(notify.id)?.webContents.openDevTools({ mode: "detach" })
            }

            if (notifywins.get(notify.id)! instanceof BrowserWindow) {
                const basehtml = config.get("usecustomfiles") ? path.join(sanhelper.appdata,"customfiles","notify","base.html") : path.join(__root,"notify","base.html")
                const notifywin = notifywins.get(notify.id)! as BrowserWindow
                const offscreenwin = offscreenwins.get(notify.id)! as BrowserWindow

                notifywin.loadFile(basehtml)
                config.get("screenshots") !== "off" && config.get("ssdelay") > 0 && notifywin.setContentProtection(true) // If `ssdelay` > 0, prevents on-screen notification from being captured to prevent duplicate notifications in screenshots

                const clickable = iscardclickable()
                notifywin.setIgnoreMouseEvents(!clickable || process.platform !== "linux", { forward: clickable })
                
                notifywin.setAlwaysOnTop(true,"screen-saver",1000)
                config.get("extwin") && !config.get("nohwa") && process.platform !== "linux" && notifywin.setOpacity(!config.get("extwinnotify") ? (sanhelper.devmode ? 0.5 : 0) : 1)

                if (extwin && offscreenwin instanceof BrowserWindow) {
                    offscreenwin.loadFile(basehtml)
                    offscreenwin.setIgnoreMouseEvents(true)

                    offscreenwin.webContents.on("paint",(event,_,img) => extwin && extwin.webContents.send("imgdata",img.toDataURL())) // Send img data to offscreen window if `extwin` is active
                }

                const notifyinfo = async (isextwin?: boolean) => {
                    const { audiosrc, ssalldetails, screenshots, notifylinemode, notifyoverflow } = config.store
                    const { appid, steam3id } = info
                    const steampath = sanhelper.steampath
                    const hqicon = notify.ra ? notify.gameicon : sanhelper.gethqicon(appid)
                    const { icon, libhero, logo } = gameartobj

                    return {
                        info,
                        customisation,
                        iswebview: null,
                        steampath,
                        skipaudio: isextwin || audiosrc !== "notify",
                        steam3id,
                        hqicon,
                        temp: sanhelper.temp,
                        ssalldetails,
                        screenshots,
                        gamearticon: icon,
                        gameartlibhero: libhero,
                        gameartlogo: logo,
                        notifylinemode,
                        notifyoverflow,
                        ra: notify.ra,
                        notifycard: !!config.get("notifycard"),
                        notifycardclick: iscardclickable()
                    } as Info
                }

                // Fixes an issue where `ipcRenderer.on("notify",...)` was sometimes not received in `offscreenwin`'s `base.ts` instance, due to sending `offscreenwin.webContents.send("notify",...)` before the window was created
                // This prevents instances where notifications would sometimes appear blank in `extwin`, due to never receiving the "notify" event
                ipcMain.once(`offscreenready_${notify.id}`,async () => offscreenwin && offscreenwin.webContents.send("notify",await notifyinfo(true)))

                notifywin.once("ready-to-show",async () => {
                    const { notifymax } = config.store                    
                    const info = await notifyinfo()
                    
                    notifymax > 1 && info.customisation.preset !== "os" && audio.playhighestpriority(info,info.info.type) // Play the audio for the highest priority notification
                    ;(notifywin as BrowserWindow).webContents.send("notify",info,notify.id)

                    if (extwin) {
                        extwin.webContents.send("notify")

                        if (!offscreenwin) {
                            log.write("WARN",`"offscreenwin" not found - cannot send "notify" ipc event`)
                            return offscreenwins.clear()
                        }
                    }
                })
    
                config.get("notifydebug") && sanhelper.setdevtools(notifywin)
                
                config.get("nvda") && (async () => {
                    try {
                        await clipboard.writeText(`${info.unlockmsg}. ${info.title}. ${info.desc}.`)
                        log.write("INFO",`Achievement text written to clipboard successfully`)
                    } catch (err) {
                        log.write("ERROR",`Unable to write achievement text to clipboard: ${(err as Error).message}`)
                    }
                })()
                
                config.get("customtrigger") && setTimeout(async () => {
                    const { jstosteamkeycodes, steamkeycodes } = await import("./keycodes")
                    const sckeys = config.get("customtriggershortcut").split("+")
                    const keypresses: (string | number)[] = []
                    
                    for (const sckey of sckeys) {
                        const hotkey = `KEY_${jstosteamkeycodes.get(sckey) || sckey}`
                        const steamkeycode = steamkeycodes.get(hotkey)
                        const value = steamkeycode?.[process.platform === "win32" ? 0 : 1]

                        ;(value !== null && value !== undefined) ? keypresses.push(value) : log.write("WARN",`Custom Trigger not activated due to invalid key "${sckey}"`) // Ensure 0x-based keycodes are not accidentally excluded by checking specifically for `null`/`undefined`
                    }

                    if (keypresses.length < sckeys.length) return log.write("WARN",`Custom Trigger failed due to invalid key(s)`)

                    sanhelper.triggerkeypress(keypresses)
                },((config.get(config.get("customtriggerusedisplaytime") ? `customisation.${notify.type}.displaytime` : "customtriggerdelay") as number) * 1000) + (config.get("customtriggerusedisplaytime") ? 1000 : 0))
    
                ipcMain.once("notifyready",(event,res: Res) => {
                    const { msg, dims } = res

                    const preparewin = (win: BrowserWindow | null,isextwin?: boolean) => {
                        if (!win) return log.write("WARN",`Error preparing ${isextwin ? "extwin" : "notifywin"}: Window was not found`)

                        // Set as <meta> tag dimensions, then send to `setnotifybounds` to calculate actual size
                        win.setSize(dims.width,dims.height)
                        const bounds = setnotifybounds({ width: dims.width, height: dims.height },notify.type,dims.offset,isextwin ? "extwin" : undefined,notify.customisation) as { width: number, height: number, x: number, y: number }
                        log.write("INFO",msg)

                        // Stack/offset notifications with the same `customisation.pos` value
                        if (config.store.notifymax > 1) {
                            const { pos } = notify.customisation
                            const top = pos.startsWith("top")

                            let stack = posmap.get(pos)
                            
                            if (!stack) {
                                stack = { y: bounds.y, items: [] }
                                posmap.set(pos,stack)
                            }

                            let offset = 0

                            const { notifyspace, customisation } = config.store
                            
                            for (const item of stack.items) {
                                offset += item.bounds.height + Math.round(notifyspace * (customisation[item.type].scale / 100))
                            }
                            
                            bounds.y = top ? stack.y + offset : stack.y - offset

                            stack.items.push({ id: notify.id, win: notifywin, bounds, type: notify.type })
                            posmap.set(pos,stack)
                        }

                        shownotify(win,bounds,isextwin)
                        !isextwin && win.setResizable(false)
                    }
                    
                    preparewin(notifywin as BrowserWindow)
                    extwin && [(offscreenwin as BrowserWindow),extwin].forEach(win => preparewin(win,true))
                    ipcMain.emit(`offscreenready_${notify.id}`)
                })
            }

            const notifywin = notifywins.get(notify.id)! as BrowserWindow
            const offscreenwin = offscreenwins.get(notify.id)! as BrowserWindow 

            (config.get("audiosrc") === "app" || notifywin instanceof Notification && config.get("audiosrc") !== "off") && win.webContents.send("appaudio",notify.type)

            runningmap.set(notify.id,notifywin)
            customisationmap.set(notify.id,customisation)
            
            syncpauseshortcut()

            ipcMain.emit(`${notify.id}`) // Sends event to `createsswin()` to build screenshot for `notify.id`
            
            const { statwinunlockonly, statwinunlockonlydisplaytime, statwinunlockonlysync } = config.store
            statwin && ipcMain.emit("statwinunlockonly",null,statwinunlockonly,statwinunlockonlysync ? config.get(`customisation.${notify.type}.displaytime`) : statwinunlockonlydisplaytime,true)

            win.webContents.send("notifyprogress",notify.customisation.displaytime)
            log.write("INFO",`"${notify.apiname}" | unlocktime: ${notify.unlocktime} | notifytime: ${new Date(Date.now()).toISOString()}`)

            config.get("logresourceusage") && (async () => {
                log.write("INFO",`[RESOURCEUSAGE] System:\n\n${JSON.stringify(await resourceusage.system(),null,4)}`)
                log.write("INFO",`[RESOURCEUSAGE] App:\n\n${JSON.stringify(await resourceusage.app(),null,4)}`)
            })()

            const notifyfinished = (id: number) => {
                notifywin instanceof BrowserWindow ? notifywin.webContents.send("notifyfinished",id) : ipcMain.emit("notifyfinished",null,id)

                log.write("INFO",`Animation for ID ${id} finished - closing notification window...`)
                
                if (extwin) {
                    if (!offscreenwin) return log.write("WARN",`"offscreenwin" not found - cannot send "notifyfinished" ipc event`)
                    offscreenwin.webContents.send("notifyfinished",id)
                }
            }

            finishmap.set(notify.id,() => { try { notifyfinished(notify.id) } catch {} })

            // "animend" is received from `base.ts`, rather than controlled from here via Timeout
            // This allows notifications to dictate when to close, rather than being closed after `displaytime` with no context of animation progress
            // When the "Native OS" preset is selected, the legacy `setTimeout()` will be used instead
            ;customisation.preset === "os" ? setTimeout(() => { try { notifyfinished(notify.id) } catch {} },customisation.displaytime * 1000) : ipcMain.once(`animend_${notify.id}`,(event,id: number) => { try { notifyfinished(id) } catch {} })
        }

        // Closes the notification
        ipcMain.on("notifyfinished",async (event,id: number) => {
            const notify = { id: Array.from(notifywins.keys()).find(key => key === id) }
            const notifywin = notifywins.get(id)
            const offscreenwin = offscreenwins.get(id)
            
            if (!notify.id || notify.id !== id || !notifywin) return

            try {
                const msg = await new Promise<string>(async resolve => {
                    if (!notifywin) log.write("WARN",`"notifywin" for ID ${id} not found - cannot close window`)

                    notifywin && notifywin.close()
                    notify.id && notifywins.delete(notify.id)

                    if (extwin) {
                        extwin.webContents.send("notifyfinished",id)

                        if (!offscreenwin) log.write("WARN",`"offscreenwin" not found - cannot close window`)

                        offscreenwin && offscreenwin.close()
                        notify.id && offscreenwins.delete(notify.id)
                    }

                    resolve(`Notification window for ID ${id} closed successfully`)
                })

                log.write("INFO",msg)
                runningmap.delete(id)
                clearpause(id)

                // Reposition and re-offset remaining notifications
                for (const [pos,stack] of posmap.entries()) {
                    const stackcopy = stack.items
                    const i = stack.items.findIndex(item => item.id === id)
                    if (i === -1) continue

                    stack.items.splice(i,1)

                    if (!stack.items.length) {
                        posmap.delete(pos)
                        continue
                    }

                    const top = pos.startsWith("top")

                    let offset = 0

                    const config = sanconfig.get()
                    const { notifyspace, customisation } = config.store

                    for (const item of stackcopy) {
                        const bounds = { ...item.bounds }
                        bounds.y = top ? stack.y + offset : stack.y - offset

                        setTimeout(() => { try { item.win.setBounds(bounds,true) } catch {} },50) // `try/catch` prevents "Object has been destroyed" error

                        item.bounds = bounds

                        offset += bounds.height + Math.round(notifyspace * (customisation[item.type].scale / 100))
                    }

                    stack.items = stackcopy
                    posmap.set(pos,stack)
                }

                win.webContents.send("queue",queue)
            } catch (err) {
                log.write("ERROR",`Error closing notification window for ${id}: ${err}`)
            } finally {
                win.webContents.send("notifyprogress",0,true)
            }
        })

        ipcMain.on("notifyfailed",(event,err?: Error,id?: number,apiname?: string) => {
            let success = true
            let catcherr: Error | null = null

            const notifywin = id ? notifywins.get(id) : null
            const offscreenwin = id ? offscreenwins.get(id) : null
            if (!id || !notifywin) return log.write("ERROR",`No ${!id ? "ID" : `window for ID ${id}`} found`)
            
            try {
                notifywin && (notifywin instanceof BrowserWindow ? notifywin.destroy() : notifywin.close()) // Destroys/closes the window
                notifywins.delete(id)
    
                offscreenwin && offscreenwin.destroy() // Destroys/closes the window
                offscreenwins.delete(id)

                // Emit dummy events to trigger `.once()` listeners, which removes them for subsequent notifications
                // Note: "notifyready" event cannot be triggered here, as it causes an error which prevents subsequent notifications from displaying
                ;["notifyfinished","animend"].forEach(event => ipcMain.emit(event,null,id))
                
                id && runningmap.delete(id)
                clearpause(id)
    
                win.webContents.send("notifyprogress",0,true) // Resets UI progress circle
            } catch (err) {
                success = false
                catcherr = err as Error
            }

            return log.write("ERROR",`Notification window failed${apiname ? ` for ${apiname}` : ""}${err ? `: ${err}` : ""}\n\n${success ? "✅" : "❌"} Cleanup ${success ? "performed successfully" : `failed: ${catcherr || ""}`}`)
        })

        ipcMain.on("notifyhover",(event,hover: boolean) => {
            if (!iscardclickable() || process.platform === "linux") return
            BrowserWindow.fromWebContents(event.sender)?.setIgnoreMouseEvents(!hover,{ forward: true })
        })

        // First press pauses the running notification, second press closes it
        ipcMain.on("pausenotify",() => {
            const { notifymax, notifycardshortcut } = sanconfig.get().store
            const [id] = runningmap.keys()
            if (id === undefined || notifymax !== 1 || !(runningmap.get(id) instanceof BrowserWindow)) return

            const state = pausemap.get(id)
            if (state === "closing") return

            if (!state) {
                pausemap.set(id,"paused")

                const customisation = customisationmap.get(id)
                setplayback(id,true,notifycardshortcut,customisation && !customisation.usecustompos ? customisation.pos : undefined)

                return log.write("INFO",`Notification ${id} paused`)
            }

            pausemap.set(id,"closing")
            ipcMain.removeAllListeners(`animend_${id}`)
            log.write("INFO",`Notification ${id} closed early`)
            finishmap.get(id)?.()
        })

        ipcMain.on("replaynotify",() => {
            if (!replay) return log.write("WARN",`Unable to replay notification: Replay queue is empty`)
            const { queueobj: { notify }, src } = replay
            ipcMain.emit("notify",null,notify,null,src)
        })

        ipcMain.on("sendwebhook",(event,notify: Notify) => win.webContents.send("sendwebhook",notify,notify.ra ? gameid : appid))

        let poswin: BrowserWindow | null = null

        ipcMain.on("custompos",(event,type: NotifyType,shouldreset: boolean) => {
            const config = sanconfig.get()
            if (poswin) return
            if (shouldreset) return config.set(`customisation.${type}.custompos`,{ x: 0, y: 0 })

            const { width: notifywidth, height: notifyheight } = sanhelper.getpresetbounds(`customisation.${type}.preset`)
            const { width, height } = setnotifybounds({ width: Math.round(notifywidth), height: Math.round(notifyheight) },type) as { width: number, height: number }
            const customisation = config.get(`customisation.${type}`) as Customisation
            
            poswin = new BrowserWindow({
                title: `Steam Achievement Notifier (V${sanhelper.version}): Notification Position`,
                width: Math.round(width),
                height: Math.round(height),
                x: config.get(`customisation.${type}.custompos.x`) as number,
                y: config.get(`customisation.${type}.custompos.y`) as number,
                show: false,
                alwaysOnTop: true,
                frame: false,
                transparent: true,
                fullscreen: false,
                fullscreenable: false,
                maximizable: false,
                minimizable: false,
                autoHideMenuBar: true,
                hasShadow: false,
                resizable: false,
                skipTaskbar: sanhelper.devmode,
                webPreferences: {
                    nodeIntegration: true,
                    contextIsolation: false,
                    backgroundThrottling: false
                }
            })

            poswin.loadFile(path.join(__root,"dist","app","poswin.html"))
            sanhelper.devmode && sanhelper.setdevtools(poswin)
            poswin.on("ready-to-show",() => poswin!.webContents.send("poswin",type,{ width: Math.round(notifywidth * (customisation.scale / 100)), height: Math.round(notifyheight * (customisation.scale / 100)) }))

            ipcMain.once("poswinready",() => poswin!.show())
            ipcMain.once("poswincoords",() => {
                const { x, y } = poswin!.getBounds()
                config.set(`customisation.${type}.custompos`,{ x: x, y: y })
            })

            poswin.once("closed",() => {
                log.write("INFO",`"Notification Position" window closed`)
                win.webContents.send("poswinclosed")
                poswin = null
            })
        })

        ipcMain.on("closeopenwins",() => {
            if (!poswin) return

            poswin.destroy()
            poswin = null
            log.write("EXIT",`"Notification Position" window closed due to Customiser being closed while open`)
        })

        ipcMain.on("themeiconcustom",event => {
            const themedialog = dialog.showOpenDialogSync({
                title: `Steam Achievement Notifier (V${sanhelper.version}): Select Theme Icon`,
                buttonLabel: "Select",
                properties: [
                    "openFile",
                    "dontAddToRecent"
                ],
                filters: [
                    {
                        name: "Image",
                        extensions: ["png","svg","jpg","jpeg","gif"]
                    }
                ]
            })

            event.reply("themeiconcustom",themedialog)
        })

        let logwin: BrowserWindow | null = null

        ipcMain.on("logwin",(event,logcontents: string,logtype: LogFiles | "bak") => {
            if (logwin) return

            logwin = new BrowserWindow({
                title: `Steam Achievement Notifier (V${sanhelper.version}): App Log`,
                width: 300,
                minWidth: 300,
                height: 400,
                minHeight: 400,
                center: true,
                autoHideMenuBar: true,
                fullscreen: false,
                fullscreenable: false,
                resizable: true,
                frame: false,
                transparent: true,
                webPreferences: {
                    nodeIntegration: true,
                    contextIsolation: false,
                    backgroundThrottling: false
                }
            })

            logwin.loadFile(path.join(__root,"dist","app","logwin.html"))
            sanhelper.devmode && sanhelper.setdevtools(logwin)

            ipcMain.once("logwinready",event => event.reply("updatelogwin",logcontents,logtype))
            
            logwin.once("closed",() => {
                log.write("EXIT",`"App Log" window closed`)
                logwin = null
                sanconfig.get().set("logtype","san") // Reset "logtype" to "san" on exit
            })
        })

        ipcMain.on("updatelogwin",(event,logcontents: string,logtype: LogFiles | "bak",filename?: string) => logwin && logwin.webContents.send("updatelogwin",logcontents,logtype,filename))
        
        ipcMain.on("updatelogtype",(event,logtype: LogFiles | "bak",filename?: string) => {
            sanconfig.get().set("logtype",logtype)
            win.webContents.send("updatelogtype",logtype,filename)
        })

        const takesteamss = async (steam3id: number) => {
            if (!sanconfig.get().store.steamss) return log.write("INFO",`"steamss" not active`)

            try {
                const VDF = await import("simple-vdf")
                const localconfig = fs.readFileSync(path.join(sanhelper.steampath,"userdata",`${steam3id}`,"config","localconfig.vdf")).toString()
                const sshotkey = VDF.parse(localconfig)?.UserLocalConfigStore?.system?.InGameOverlayScreenshotHotKey || "KEY_F12"
                
                const { steamkeycodes } = await import("./keycodes")
                const hotkey = steamkeycodes.get(sshotkey)?.[process.platform === "win32" ? 0 : 1]
                if (!hotkey) return log.write("WARN",`"${sshotkey}" not found in "steamkeycodes" Map`)

                sanhelper.triggerkeypress([hotkey])
                log.write("INFO",`Steam screenshot hotkey triggered for steam3id ${steam3id}`)
            } catch (err) {
                log.write("ERROR",`Error triggering Steam screenshot: ${err}`)
            }
        }

        ipcMain.on("steam3id",async (event,steam3id: number,skipss?: boolean) => {
            if (skipss) return log.write("INFO",`"skipss" received - skipping screenshot...`)
            await takesteamss(steam3id)
        })

        const listenersvars = {
            get appid(): number { return appid },
            get win(): BrowserWindow { return win },
            get worker(): BrowserWindow | null { return worker },
            get gameartobj(): GameArtObj { return gameartobj }
        }

        for (const key of Object.keys(listenersvars) as (keyof typeof listenersvars)[]) {
            ipcMain.on(`ss_${key}`,() => {
                const value = listenersvars[key]
                const type = typeof value === "number" ? "num" : "obj"
                ipcMain.emit(`ss_${key}${type}`,null,value)
            })
        }

        ipcMain.on("buildnotify",async (event,notify: Notify) => ipcMain.emit("buildnotifyobj",null,await buildnotify(notify)))
        ipcMain.on("setnotifybounds",async (event,bounds: { width: number, height: number, x: number, y: number }) => ipcMain.emit("setnotifyboundsobj",null,setnotifybounds(bounds,null)))

        ipcMain.on("gpu",() => {
            const gpu = new BrowserWindow({
                width: 300,
                height: 300,
                autoHideMenuBar: true
            })

            gpu.loadURL("chrome://gpu")
        })

        ipcMain.on("importtheme",async event => {
            const impdialog = dialog.showOpenDialogSync({
                title: `Steam Achievement Notifier (V${sanhelper.version}): Import Theme`,
                properties: [
                    "openFile",
                    "dontAddToRecent"
                ],
                buttonLabel: await language.get("importtheme",["customiser","theme","content"]),
                filters: [{
                    "name": `Steam Achievement Notifier (V${sanhelper.version}) File`,
                    extensions: ["san"]
                }]
            })

            event.reply("importtheme",impdialog)
        })

        ipcMain.on("exporttheme",async event => {
            const { filePath: expdialog } = await dialog.showSaveDialog({
                title: `Steam Achievement Notifier (V${sanhelper.version}): Export Theme`,
                properties: [
                    "showOverwriteConfirmation",
                    "dontAddToRecent"
                ],
                buttonLabel: await language.get("exporttheme",["customiser","theme","content"]),
                filters: [{
                    "name": "ZIP Archive",
                    extensions: ["zip"]
                }]
            })

            event.reply("exporttheme",expdialog)
        })

        ipcMain.on("montest",(event,id: number) => {
            const config = sanconfig.get()

            try {
                const screens = screen.getAllDisplays()
                for (const screen of screens) {
                    screen.id === id && log.write("INFO",`Monitor Info: mainlabel: ${screen.label} | mainid: ${screen.id} | rendererid: ${id}${config.get("monitor") === id ? " (Current)" : ""}`)
                }

                if (!screens.find(screen => screen.id === id)) throw new Error(`Display "id" ${id} not found in current monitors`)
            } catch (err) {
                dialog.showErrorBox(`Monitor Test Failed!`,(err as Error).stack || (err as Error).message)
            }
        })

        ipcMain.on("storekey",async (event,key: string) => {
            const { safeStorage } = await import("electron")
            const encrypted = key.length ? (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key).toString("base64") : key) : "" // safeStorage encryption is not available on Steam Deck
    
            const config = sanconfig.get()
            config.set("rakey",encrypted)
            log.write("INFO",`"rakey"${safeStorage.isEncryptionAvailable() ? " securely" : ""} stored in config successfully`)

            event.reply("keystored",encrypted)
        })

        const decryptrakey = async (key: string): Promise<string | Error> => {
            try {
                const { safeStorage } = await import("electron")
                return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(key,"base64")) : key
            } catch (err) {
                sanconfig.get().set("rakey","") // Reset "rakey" in config on decryption failure to prompt user to re-enter
                return err as Error
            }
        }

        ipcMain.on("decryptrakey",async (event,key: string) => {
            const decrypted = await decryptrakey(key)
            event.reply("decryptrakey",decrypted)
        })

        ipcMain.on("ragame",async (event,status: RAStatus,ragame?: RAGame) => win.webContents.send("ragame",status,ragame))
        ipcMain.on("emu",(event,_emu: string | null) => emu = _emu) // Updates global `emu` variable with name of current emulator (or `null` if nothing is running)
        ipcMain.on("getemu",event => ipcMain.emit("sendemu",null,emu)) // Sends emulator name to `screenshot.ts` if `notify.ra` is true
        ipcMain.on("raconnection",(event,raconnection: RAConnection) => {
            win.show()
            win.focus()
            win.webContents.send("raconnection",raconnection) // Forward RA connection events from `raworker.ts` to `renderer.ts`
        })

        ipcMain.on("betaunsupported",() => {
            if (!sanhelper.beta) return

            setTimeout(() => {
                worker && worker.destroy()
                worker = null
            },1000)

            updatetray(tray)
        })

        // ipcMain.on("addtosteam",(event,imgpath: string,width: number,height: number) => {
        //     if (!fs.existsSync(imgpath)) return log.write("WARN",`Unable to add media to Steam: "${imgpath}" does not exist`)
        //     worker && worker.webContents.send("addtosteam",imgpath,width,height)
        // })

        ipcMain.on("gametimerwin",(event,value: boolean) => {
            if (value && gametimerwin) return log.write("WARN",`${defaultextwins.gametimer.wintitle} window already active`)
            const config = sanconfig.get()
            
            let reopenonlaunch = true // If `reopenonlaunch` is true when the app closes, the window reopens next time the app is launched (as it writes bool value to config)

            gametimerwin = createextwin(config,"gametimer",value)
            if (!gametimerwin) return

            ipcMain.once("gametimerwinready",() => {
                const value = config.get("gametimerwinaot")
                value && gametimerwin!.webContents.send("gametimerwinaot",value)

                for (const workerwin of [worker,raworker]) {
                    workerwin && workerwin.webContents.send("gametimer")
                }
            })

            gametimerwin.on("moved",() => setwinbounds(config,"gametimer",gametimerwin!))
            gametimerwin.on("resized",() => setwinbounds(config,"gametimer",gametimerwin!))

            gametimerwin.once("close",() => {
                setwinbounds(config,"gametimer",gametimerwin!)
                reopenonlaunch = false
            })

            gametimerwin.once("closed",() => {
                setwinclosevalue(config,"gametimer",reopenonlaunch)
                gametimerwin = null
            })
        })

        const runninggametimer: { steam: RunningGameTimer, ra: RunningGameTimer } = { steam: { appid: 0, started: 0 }, ra: { appid: 0, started: 0 } }

        ipcMain.on("gametimer",(event,workerinfo: WorkerInfo) => {
            const { appid, ra } = workerinfo
            const active = ra ? "ra" : "steam"
            const inactive = ra ? "steam" : "ra"

            if (runninggametimer[inactive].appid !== 0) return log.write("WARN",`${defaultextwins.gametimer.wintitle} already active for ${inactive === "ra" ? "RA Game" : "App"}ID ${runninggametimer[inactive].appid}`)
            
            if (appid) {
                runninggametimer[active].appid = appid
                if (runninggametimer[active].started === 0) runninggametimer[active].started = Date.now()
            } else {
                !gametimerwin && runninggametimer[active].appid && ipcMain.emit("stopgametimer",null,runninggametimer[active].appid,active,true) // Fixes issue where Game Timer will continue to count up after game has exited if Game Timer option is not enabled
            }

            // Fixes issue where Game Timer entry for the active game will not be written to localStorage if the Game Timer option is not enabled at game launch, which then causes an error when `gametimer.stop()` is called after closing the game
            if (!gametimerwin) return appid && win.webContents.send("creategametimerentry",appid)
            gametimerwin.webContents.send("gametimer",workerinfo,runninggametimer[active])
        })

        ipcMain.on("stopgametimer",(event,appid: number,active: "steam" | "ra",nowindow?: boolean) => {
            if (nowindow) {
                log.write("WARN",`Game Timer window inactive - stopping Game Timer for AppID ${appid}...`)

                const { started } = runninggametimer[active]
                win.webContents.send("stopgametimer",appid,active,started)
                return
            }

            runninggametimer[active] = {
                appid: 0,
                started: 0
            }

            log.write("INFO",`Game Timer for AppID ${appid} cleared`)
        })

        ipcMain.on("resetgametimer",(event,appid: number) => {
            try {
                if (!gametimerwin) throw new Error("Game Timer window inactive")

                const activetimers = Object.entries(runninggametimer).filter(([_,timer]) => timer.appid !== 0 && timer.started !== 0)
                if (!activetimers.length) throw new Error(`No active Game Timer found for AppID ${appid}`)
                if (activetimers.length > 1) throw new Error("Multiple active Game Timers found")
                
                const [active] = activetimers[0] as ["steam" | "ra",RunningGameTimer]
                runninggametimer[active].started = Date.now()
    
                gametimerwin.webContents.send("resetgametimer",runninggametimer[active])
            } catch (err) {
                ipcMain.emit("resetgametimerstatus",null,undefined,err as Error)
            }
        })

        ipcMain.on("resetgametimerstatus",(event,appid?: number,err?: Error) => win.webContents.send("resetgametimerstatus",appid,err))

        ipcMain.on("gametimerappid",async event => {
            const appid = await new Promise<number | null>(resolve => {
                if (!gametimerwin) return resolve(null)
                
                ipcMain.once("gametimerwinappid",(event,appid: number) => resolve(appid))
                gametimerwin.webContents.send("gametimerwinappid")
            })

            event.reply("gametimerappid",appid)
        })

        ipcMain.on("gametimerwinaot",(event,value: boolean) => {
            if (!gametimerwin) return

            gametimerwin.setAlwaysOnTop(value)
            gametimerwin.setIgnoreMouseEvents(value)

            gametimerwin.webContents.send("gametimerwinaot",value)
        })

        ipcMain.on("copylog",async (event,contents: string) => {
            try {
                await clipboard.writeText(contents)
                log.write("INFO",`Log contents written to clipboard successfully`)
            } catch (err) {
                log.write("ERROR",`Unable to write log contents to clipboard: ${(err as Error).message}`)
            }
        })

        ipcMain.on("uimode",(event,value: "basic" | "advanced") => win.webContents.send("uimode",value))

        return
    }
}