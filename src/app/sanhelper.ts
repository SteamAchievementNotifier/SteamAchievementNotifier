import { app, ipcRenderer, shell } from "electron"
import path from "path"
import fs from "fs"
import Store from "electron-store"
import { usertheme } from "./usertheme"
import { keycodes } from "./keycodes"
import { language } from "./language"
import tippy, { followCursor, Instance, Props } from "tippy.js"
import * as sanhelper_rs from "sanhelper.rs"
import { selectorelems } from "./elemselector"
import { createcolorpicker } from "./colorpicker"
import { raelems, rasupported } from "./ra"
import semver from "semver"

const { initLogger, testPanic } = sanhelper_rs.log

export const __root: string = path.resolve(__dirname,"..","..")

const tippies: Instance<Props>[][] = []
const plugintippies: Instance<Props>[][] = []

const defaulttippy = {
    placement: "bottom",
    followCursor: true,
    allowHTML: true,
    arrow: false,
    animation: "scale",
    trigger: "mouseenter",
    offset: [0,25],
    delay: [1000,10],
    maxWidth: 150,
    theme: "default",
    plugins: [followCursor]
} as Props

let currenttippy: any = null

// Element ids that should not reload the Customiser webview
const noreload = (elem: HTMLElement) => {
    return [
        "ovpos",
        "scale",
        "soundmode",
        "soundfile",
        "sounddir",
        "volume",
        "usecustompos"
    ].find(id => elem.id === id)
}

const deps = new Map<string,(string | null)[][]>([
    ["keypressrs",[
        ["steamss",null],
        ["customtrigger","notifications"]
    ]],
    ["hdr",[
        ["hdrmode",null]
    ]],
    ["wmctrl",[
        ["ssmode",null]
    ]]
])

const trophyimgpath = (trophy: NotifyType | TrophyType | "",customiser?: boolean) => path.join(__root,"img",`san${customiser ? "customiser" : "text"}logo${trophy}_colors.svg`).replace(/\\/g,"/")

export const sanhelper = {
    get devmode(): boolean { return process.env.npm_lifecycle_event === "dev" },
    // In devmode, run `npm run dev -- --beta` to enable Beta environment
    get beta(): boolean { return !sanhelper.devmode ? !!JSON.parse(fs.readFileSync(path.join(__root,"package.json")).toString())?.beta : (process.type === "renderer" ? ipcRenderer.sendSync("beta") : app.commandLine.hasSwitch("beta")) },
    // `process.env.npm_package_version` is not available in the Renderer on build
    get semver(): string | undefined { return sanhelper.devmode ? process.env.npm_package_version! : (process.type === "renderer" ? ipcRenderer.sendSync("version") : app.getVersion()) },
    get version(): string { return `${semver.major(sanhelper.semver ?? "0.0.0")}.${semver.minor(sanhelper.semver ?? "0.0.0")}` },
    // Portable mode is enabled when `portable.txt` exists in the app folder
    get portabledir(): string | undefined {
        const appdir = path.dirname(process.execPath)
        return fs.existsSync(path.join(appdir,"portable.txt")) ? appdir : undefined
    },
    get appdata(): string { return path.join(process.platform === "linux" ? path.join(process.env.HOME!,".local","share") : process.env.localappdata!,`Steam Achievement Notifier (V${sanhelper.version})${sanhelper.devmode ? " [DEVMODE]" : ""}`) },
    get temp(): string { return sanhelper.devmode ? path.join(__root,"temp") : (process.platform === "linux" ? path.join(sanhelper.appdata,"resources","temp") : path.join(__root,"..","temp")) },
    get icon(): string {
        const iconfile = `sanlogo.${process.platform === "win32" ? "ico" : "png"}`
        const localicon = path.join(sanhelper.appdata,iconfile)

        if (!fs.existsSync(localicon)) {
            const log = { write: async (level: "INFO" | "ERROR",msg: string) => (await import("./log")).log.write(level,msg) }

            try {
                fs.mkdirSync(sanhelper.appdata,{ recursive: true })
                fs.copyFileSync(path.join(sanhelper.devmode ? __root : process.resourcesPath,"img",iconfile).replace(/\\/g,"/"),localicon)
                log.write("INFO",`"${iconfile}" copied to "${localicon}" successfully`)
            } catch (err) {
                log.write("ERROR",`Error copying "${iconfile}" to "${localicon}": ${err as Error}`)
            }
        }

        return localicon
    },
    get steampath(): string { return sanhelper_rs.getSteamPath() },
    get activesteamuser(): number | null { return sanhelper_rs.getSteamActiveUser() },
    get gameinfo(): AppInfo { return sanhelper_rs.getAppInfo()[0] },
    getgamenamefromappid: async (appid: number) => {
        if (appid < 100) return undefined
        const url = `https://store.steampowered.com/api/appdetails?appids=${appid}`

        const res = await fetch(url)
        if (!res.ok) throw new Error(`Error fetching app info for Steam AppID ${appid}: [${res.status}] ${res.statusText}`)
        
        const json = await res.json()
        return json[appid]?.data?.name
    },
    get audioextensions(): string[] { return [
            ".wav",
            ".mp3",
            ".ogg",
            ".aac",
            ".m4a"
    ]},
    get datetimestr(): string {
        const d = new Date()
        const pad = (num: number) => num.toString().padStart(2,"0")
        return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
    },
    getosinfo: async () => {
        if (process.platform !== "win32" && process.platform !== "linux") return `Unsupported platform ("${process.platform}")`
        
        const os = await import("os")
        
        if (process.platform === "win32") {
            const buildno = parseInt(os.release().split(".")[2])
    
            if (buildno >= 22000) return `Windows 11 (${buildno})`
            if (buildno >= 10240) return `Windows 10 (${buildno})`
            
            return `Windows [Unsupported] (${buildno})`
        }
        
        try {
            const match = fs.readFileSync("/etc/os-release","utf8").match(/^PRETTY_NAME="(.+)"$/m)
            if (match) return match[1]
        } catch {}
        
        return `Linux kernel (${os.release()})`
    },
    gethqicon: (appid: number = 0) => sanhelper_rs.getHqIcon(appid),
    getwindowbounds: (windowtitle: string) => sanhelper_rs.getWindowBounds(windowtitle),
    get getfocusedwin(): sanhelper_rs.FocusedWin | null { return sanhelper_rs.getFocusedWin() },
    initlogger: (appdata: string,filename: string,append: boolean = false) => initLogger(appdata,filename,append),
    getalldisplayinfo: () => sanhelper_rs.getAllDisplays(),
    hdrscreenshot: (monitorid: number,sspath: string,area?: [number,number,number,number]) => sanhelper_rs.hdrScreenshot(monitorid,sspath,area),
    testpanic: () => testPanic(),
    errorhandler: (log: any) => {
        const handleerr = (err: string) => {
            document.body.setAttribute("error","")
            log.write("ERROR",err)
        }
        
        ipcRenderer.on("error",(event,err) => handleerr((err as Error).stack || err as string))
        window.onerror = (event,src,lineno,colno,err) => handleerr(err ? `${err.stack}` : event.toString())
        window.onunhandledrejection = err => handleerr(err.toString())
        process.on("uncaughtException",(err: Error) => handleerr(`${err.stack}`))
        process.on("unhandledRejection",(err: Error) => handleerr(`${err.stack}`))
    },
    settypevalue: <T>(type: NotifyType,values: { main: T,semi: T,rare: T,plat: T,set?: T }) => values[type] ?? values.plat,
    basetype: (type: NotifyType): "main" | "semi" | "rare" | "plat" => type === "set" ? "plat" : type,
    plattype: (type: NotifyType) => type === "plat" || type === "set",
    // On build, the Notifications API cannot access the `img` files within the asar
    setfilepath: (dir: "img" | "icon" | "sound",filename: string) => path.join((dir === "img" && !sanhelper.devmode) ? (process.platform === "linux" ? path.join(sanhelper.appdata,"resources") : process.resourcesPath) : __root,dir,filename).replace(/\\/g,"/"),
    showtrack: (gamename: string) => ipcRenderer.send("showtrack",gamename),
    senderrordialog: (obj: Electron.MessageBoxSyncOptions, callback: (res: any) => void): void => {
        ipcRenderer.send("errordialog",obj)
        ipcRenderer.once("errordialog",(event,res) => callback(res))
    },
    getdisplays: (): Promise<Display[]> => {
        return new Promise<Display[]>(resolve => {
            const monitors: Display[] = []
    
            ipcRenderer.once("displays",(event,displays: {
                primary: Display,
                all: Display[]
            }) => {
                const primary = displays.all.find(d => displays.primary.id === d.id)
    
                for (const i in displays.all) {
                    Object.assign(displays.all[i],{
                        primary: primary && primary.id === displays.all[i].id
                    })
    
                    monitors.push(displays.all[i])
                }
    
                resolve(monitors)
            })

            ipcRenderer.send("displays")
        })
    },
    findelectrondisplay: (id: number) => sanhelper_rs.findElectronDisplay(id),
    setdevtools: async (win: Electron.BrowserWindow) => {
        const { BrowserWindow, screen } = await import("electron")
        const { width, height } = screen.getPrimaryDisplay().bounds

        const devtools = new BrowserWindow({
            width: Math.round(width / 5),
            height: Math.round(height / 1.125),
            autoHideMenuBar: true
        })

        win.webContents.setDevToolsWebContents(devtools.webContents)
        win.webContents.openDevTools({ mode: "detach" })
        devtools.setPosition(Math.round(width - (width / 5 + 20)),Math.round((height - (height / 1.125)) / 2))

        win.once("closed",() => devtools.destroy())

        return
    },
    get type(): NotifyType { return (["set","main","semi","rare","plat"] as const).find(attr => document.body.hasAttribute(attr))! },
    logcontents: (logtype: LogFiles | "bak",filename?: string) => fs.readFileSync(path.join(sanhelper.appdata,"logs",filename || `${logtype}.log`),"utf-8").replace(/(\r\n|\n|\r)/g,"<br>"),
    createlogwin: () => ipcRenderer.send("logwin",sanhelper.logcontents("san"),"san"),
    updatelogwin: (logtype: LogFiles | "bak",filename?: string) => ipcRenderer && ipcRenderer.send("updatelogwin",sanhelper.logcontents(logtype,filename),logtype,filename),
    showcustomfiles: () => shell.openPath(path.join(sanhelper.appdata,"customfiles")),
    appdatadir: () => shell.openPath(sanhelper.appdata),
    cleariconcache: () => ipcRenderer.send("cleariconcache"),
    switchtab: ({ target }: Event) => {
        target instanceof HTMLElement && (["main","semi","rare","plat","set"] as const).forEach(attr => document.body.toggleAttribute(attr,target.hasAttribute(attr)))
        usertheme.update()
        sanhelper.reloadelemselector()
    },
    switchcustomisertab: ({ target }: Event,trophymode: boolean) => {
        const attrs = ["main",...(trophymode ? ["semi"] : []),"rare", "plat"] as NotifyType[]
        const i = attrs.indexOf(attrs.find(attr => document.body.hasAttribute(attr))!)
        
        if (i === -1) return
        
        switch ((target as HTMLElement)!.id) {
            case "customiserbackbtn":
                if (i > 0) {
                    document.body.removeAttribute("set")
                    document.body.setAttribute(attrs[i - 1],"")
                    document.body.removeAttribute(attrs[i])
                    window.dispatchEvent(new CustomEvent("tabchanged", { detail: { type: attrs[i - 1] } }))
                }
                break
            case "customisernextbtn":
                if (i < attrs.length - 1) {
                    document.body.removeAttribute("set")
                    document.body.setAttribute(attrs[i + 1],"")
                    document.body.removeAttribute(attrs[i])
                    window.dispatchEvent(new CustomEvent("tabchanged", { detail: { type: attrs[i + 1] } }))
                }
                break
        }

        usertheme.update()
        sanhelper.reloadelemselector()
    },
    getshortcut: (config: Store<Config>,target: HTMLElement,id?: string) => {
        const btn = document.getElementById(id || "shortcutbtn")! as HTMLButtonElement
        const type = !id ? (["main","semi","rare","plat"] as const).find(attr => (target as HTMLElement).hasAttribute(attr)) : null
        const keys = config.get(id || `customisation.${type}.shortcut`) as string

        return btn.textContent = keys.replace(/\+/g," + ")
    },
    setshortcut: (config: Store<Config>,event: Event,id?: string,partialcombo: boolean = false) => {
        const target = event.target as HTMLElement
        const { type } = sanhelper
        const keys: string[] = []
        const shortcutbtn = document.getElementById(id ? id : "shortcutbtn")! as HTMLButtonElement
        let count: number = 0
        let pressed: string[] = []

        ipcRenderer.send("shortcut",false) // "false" unregisters all shortcuts then returns
        
        const keydown = (event: KeyboardEvent) => {
            const key = event.code.toUpperCase()

            if (pressed.includes(key)) return
            pressed.push(key)

            keys.push(key)

            count++
            count === 3 && stop()
        }

        const stop = async () => {
            target.removeAttribute("set")

            window.removeEventListener("keydown",keydown)
            timer && clearTimeout(timer)

            let sctimer: NodeJS.Timeout | null = null
            const replaced = keys.map(key => keycodes.has(key) ? keycodes.get(key) : key.replace(/KEY|DIGIT|ARROW/g,"").replace(/NUMPAD/g,"NUM"))

            if (keys.length === 3 || (partialcombo && keys.length >= 1)) {
                const shortcut = replaced.join("+")
                const exists = (["main","semi","rare","plat"] as const).find(type => config.get(`customisation.${type}.shortcut`) === shortcut)

                const configshortcuts = Object.keys(config.store)
                    .filter(key => /^[A-Za-z0-9]+shortcut$/.test(key))
                    .map(key => config.get(key))
                    .filter(value => value === shortcut)

                if (exists || configshortcuts.includes(shortcut)) {
                    target.setAttribute("error","")
                    shortcutbtn.textContent = `In use${exists ? ` by ${(exists === "plat" ? "100%" : exists)}` : ""}!`.toUpperCase()

                    return sctimer = setTimeout(() => {
                        target.removeAttribute("error")
                        sanhelper.getshortcut(config,document.body,id)
                        ipcRenderer.send("shortcut",true)
                    },1500)
                }

                config.set(id ? id : `customisation.${type}.shortcut`,shortcut)
            }

            !sctimer && sanhelper.getshortcut(config,document.body,id)
            ipcRenderer.send("shortcut",!config.get("noshortcuts"))
        }

        target.setAttribute("set","")
        window.addEventListener("keydown",keydown)
        const timer = setTimeout(stop,5000)
    },
    updategamelbl: async (gamename: string | null) => document.querySelector(".rect#game > span")!.textContent = gamename || await language.get("game",["app","content"]),
    steamlang: () => ipcRenderer.send("steamlang"),
    get linuxshortcut(): string {
        return [
            "[Desktop Entry]",
            `Name=Steam Achievement Notifier (V${sanhelper.version})`,
            `Comment=Steam Achievement Notifier (V${sanhelper.version})`,
            `Exec="${!sanhelper.devmode ? process.env.APPIMAGE : ""}"`,
            `Icon=${sanhelper.icon}`,
            "Terminal=false",
            "Type=Application",
            "Categories=Utility;"
        ].join("\n")
    },
    createshortcut: (value: boolean,shortcutpath: string) => {
        if ((!value && !fs.existsSync(shortcutpath)) || (value && fs.existsSync(shortcutpath))) return

        if (value && !fs.existsSync(shortcutpath)) {
            if (process.platform === "linux") {
                const iconsdir = path.join(process.env.HOME!,".icons")
                !fs.existsSync(iconsdir) && fs.mkdirSync(iconsdir)

                return fs.writeFileSync(shortcutpath,sanhelper.linuxshortcut)
            }

            return shell.writeShortcutLink(shortcutpath,"create",{
                target: process.execPath,
                icon: sanhelper.icon,
                iconIndex: 0,
                cwd: path.join(process.execPath,"..")
            })
        }

        return fs.rmSync(shortcutpath)
    },
    repairshortcut: (): { repaired: boolean, err?: string } => {
        if (sanhelper.devmode || (process.platform === "linux" && !process.env.APPIMAGE)) return { repaired: false, err: "Unable to repair desktop shortcut in devmode" }

        const shortcutdir = sanhelper.desktopshortcutpath(process.platform)
        if (!shortcutdir) return { repaired: false }

        const shortcutpath = path.join(shortcutdir,`Steam Achievement Notifier (V${sanhelper.version}).${process.platform === "linux" ? "desktop" : "lnk"}`)
        if (!fs.existsSync(shortcutpath)) return { repaired: false }

        try {
            if (process.platform === "linux") {
                if (fs.readFileSync(shortcutpath).toString() === sanhelper.linuxshortcut) return { repaired: false }
                
                fs.writeFileSync(shortcutpath,sanhelper.linuxshortcut)
                return { repaired: true }
            }

            const shortcut = shell.readShortcutLink(shortcutpath)
            const { icon } = sanhelper
            const cwd = path.join(process.execPath,"..")

            if (shortcut.icon === icon && shortcut.iconIndex === 0 && shortcut.target === process.execPath && shortcut.cwd === cwd) return { repaired: false }

            return { repaired: shell.writeShortcutLink(shortcutpath,"update",{
                target: process.execPath,
                cwd,
                icon,
                iconIndex: 0
            }) }
        } catch (err) {
            return { repaired: false, err: (err as Error).message }
        }
    },
    desktopshortcutpath: (platform: string) => {
        if (platform !== "win32" && platform !== "linux") return ""

        try {
            const xdgdesktopdir = fs.readFileSync(path.join(process.env.HOME!,".config","user-dirs.dirs")).toString().split("\n").find(item => item.includes("XDG_DESKTOP_DIR"))?.match(/"([^"]+)"/)?.[1]?.replace(/^\$(?:\{)?HOME(?:\})?/,process.env.HOME!)
            if (!xdgdesktopdir || (xdgdesktopdir && !fs.existsSync(xdgdesktopdir))) throw new Error(`"${xdgdesktopdir}" not found - reverting to default Desktop path...`)
            
            return xdgdesktopdir
        } catch (err) {
            return path.join(process.env[platform === "linux" ? "HOME" : "USERPROFILE"]!,"Desktop")
        }
    },
    desktop: (value: boolean) => {
        const shortcutdir = sanhelper.desktopshortcutpath(process.platform)
        shortcutdir && sanhelper.createshortcut(value,path.join(shortcutdir,`Steam Achievement Notifier (V${sanhelper.version}).${process.platform === "linux" ? "desktop" : "lnk"}`))
    },
    startwin: (value: boolean) => ipcRenderer.send("startwin",value),
    nohwa: (value: boolean) => ipcRenderer.send("restart",`"nohwa" Settings option toggled to ${value}.`),
    setplat: (value: boolean) => {
        document.body.toggleAttribute("setplat",value)
        if (value || !document.body.hasAttribute("set")) return

        document.body.removeAttribute("set")
        window.dispatchEvent(new CustomEvent("tabchanged",{ detail: { type: "plat" } }))
    },
    soundonly: (value: boolean) => {
        document.body.toggleAttribute("soundonly",value)
        window.dispatchEvent(new Event("soundonly"))
    },
    extwin: (value: boolean) => ipcRenderer.send("extwin",value),
    extwinshow: (value: boolean) => ipcRenderer.send("extwinshow",value),
    audiosrc: (value: "notify" | "app" | "off") => document.body.toggleAttribute("muted",value === "off"),
    shortcuts: () => ipcRenderer.send("shortcut",true),
    statwin: (value: boolean) => ipcRenderer.send("statwin",value),
    statwinunlockonly: (value: boolean) => ipcRenderer.send("statwinunlockonly",value),
    gametimerwin: (value: boolean) => ipcRenderer.send("gametimerwin",value),
    gametimerwinaot: (value: boolean) => ipcRenderer.send("gametimerwinaot",value),
    // plugins: (value: boolean) => ipcRenderer.send("plugins",value),
    uimode: (value: "basic" | "advanced") => ipcRenderer.send("uimode",value),
    noanim: (value: boolean) => document.body.toggleAttribute("noanim",value),
    tooltips: (value: boolean) => sanhelper.settooltips(value),
    noshortcuts: (value: boolean) => ipcRenderer.send("shortcut",!value),
    workerdebug: () => ipcRenderer.send("validateworker"),
    logresourceusage: (value: boolean) => ipcRenderer.send("resourceusage",value),
    usecustomfiles: () => ipcRenderer.send("closeextwin"),
    ramode: (value: boolean) => ipcRenderer.send("ra",value),
    raui: (value: boolean) => ipcRenderer.send("raui",value),
    trophymode: (value: boolean,config: Store<Config>,customiser?: boolean) => {
        ;(async () => await sanhelper.verifylocalstorage("themeswitch"))() // Patches `localStorage.themeswitch.<appid>.themes` to add missing keys (e.g. "semi") if missing when Trophy Mode is toggled
        
        document.body.toggleAttribute("trophymode",value)

        const { customisation, trophymode } = config.store

        const trophymap: Record<NotifyType,NotifyType | TrophyType | ""> = {
            main: trophymode ? "bronze" : "",
            semi: trophymode ? "silver" : "",
            rare: trophymode ? "gold" : "rare",
            plat: "plat",
            set: "plat"
        }

        const synced = usertheme.issynced(config)

        for (const type of Object.keys(customisation) as NotifyType[]) {
            synced && synced === type && config.set(`customisation.${type}.synctheme`,false) // Removes synced Themes when toggling Trophy Mode
            document.querySelectorAll(`.logo#${customiser ? "customiser" : ""}logo > img[${type}]`).forEach(img => (img as HTMLImageElement).src = trophyimgpath(trophymap[type],customiser))
            
            // Reset and remove (via CSS) "Use Rarity" options when Trophy Mode is enabled
            if (value) {
                for (const id of ["glow","iconborder"] as const) {
                    (type === "main" || type === "semi") && config.set(`customisation.${type}.${id}rarity`,false)
                }
            }
        }

        ipcRenderer.send("shortcut",!config.get("noshortcuts"))

        if (customiser) return // Below actions should only happen on app load

        ;(async () => language.load())()
        !value && document.body.hasAttribute("semi") && (document.querySelector(".wrapper#tabs > .tab[main]")! as HTMLButtonElement).click() // Switch tab back to "Main" if "Semi" is currently selected when toggling Settings > Notifications > Trophy Mode off
    },
    getcheckbox: (config: Store<Config>,elem: HTMLInputElement,keypath?: string) => elem.checked = config.get((keypath ? `${keypath}.` : "") + elem.id) as boolean,
    setcheckbox: (config: Store<Config>,event: Event,keypath?: string) => {
        const elem = (event.target instanceof HTMLSpanElement ? event.target.parentElement!.querySelector(`input[type="checkbox"]`)! : event.target!) as HTMLInputElement
        if (raelems.find(id => elem.id === id)) return

        if (process.platform === "linux") {
            for (const [lib,entries] of deps) {
                for (const [id,section] of entries) {
                    if (elem.id === id && !config.get(id) && sanhelper.depsinstalled(lib as "keypressrs" | "hdr" | "wmctrl",section || "media")) return
                }
            }
        }

        config.set((keypath ? `${keypath}.` : "") + elem.id,!config.get((keypath ? `${keypath}.` : "") + elem.id) as boolean)
        
        // `elem.checked` property does not update when clicking `input` element if `requestAnimationFrame`/`setTimeout` is not used here.
        requestAnimationFrame(() => {
            elem.checked = config.get((keypath ? `${keypath}.` : "") + elem.id) as boolean
            
            const sanhelperfn = (sanhelper as Record<string,any>)[elem.id] // Call the function matching the id of the element in the `sanhelper` object (ensuring a callable function actually exists beforehand)
            typeof sanhelperfn === "function" && sanhelperfn(config.get(elem.id) as boolean, elem.id === "trophymode" ? config : undefined)

            sanhelper.updatetabs(noreload(elem) !== undefined)
        })
    },
    setvalue: (config: Store<Config>,elem: (HTMLInputElement | HTMLSelectElement),keypath?: string) => {
        const key = config.get((keypath ? `${keypath}.` : "") + elem.id)

        if (elem.id === "monitors" && elem instanceof HTMLSelectElement) {
            elem.textContent = "" // Resets `<select>` options to prevent duplicates

            const monitors = key as Monitor[]
            
            const currentmonitor = monitors.find(monitor => monitor.id === config.get("monitor")) || monitors.find(monitor => monitor.primary)
            if (!currentmonitor) throw new Error(`Current monitor "id" ${config.get("monitor")} not found in "monitors" array`)

            for (const monitor of monitors) {
                const opt = document.createElement("option")
                opt.value = monitor.id.toString()
                opt.text = monitor.label
                elem.appendChild(opt)
            }

            elem.value = currentmonitor.id.toString()
            elem.onchange = ({ target }: Event) => {
                const select = target as HTMLSelectElement
                const id = parseInt(select.value)

                config.set("monitor",id)
                sanhelper.devmode && ipcRenderer.send("montest",id)
            }

            return
        }

        if (elem.id === "themeselect") {
            const typethemes = config.get(`customisation.${sanhelper.type}.usertheme`) as UserTheme[]
            const themeselect = elem as HTMLSelectElement

            themeselect.innerHTML = ""
            typethemes.sort((a,b) => (a.id as number) - (b.id as number)).map(theme => `<option value="theme${theme.id}" ${theme.enabled ? "selected" : ""}>${theme.label}</option>`).forEach(opt => themeselect.insertAdjacentHTML("beforeend",opt))

            themeselect.onchange = event => {
                usertheme.set(parseInt((event.target as HTMLOptionElement).value.replace(/^theme/,"")),event)
                sanhelper.updatetabs()
                sanhelper.reloadelemselector()
            }

            return
        }
        
        if ((["title","desc"] as const).map(value => `testnotifycustomtext${value}` as const).some(value => value === elem.id)) {
            elem.value = (config.get(elem.id) || "") as string
            
            elem.onchange = event => {
                const target = event.target as HTMLInputElement
                
                config.set(elem.id,target.value || "")

                sanhelper.updatetabs()
                sanhelper.reloadelemselector()
            }
            
            return
        }

        if (elem.id === "statwintype") {
            elem.value = config.get("statwintype")

            elem.onchange = event => {
                const target = event.target as HTMLInputElement
                
                config.set(elem.id,target.value)

                sanhelper.updatetabs()
                sanhelper.reloadelemselector()

                ipcRenderer.send("statwintype",target.value)
            }

            return
        }

        const selectinputtype = (target: EventTarget) => ((target instanceof HTMLSelectElement ? target as HTMLSelectElement : target as HTMLInputElement)).value
        
        const skipelems = [
            ...selectorelems,
            ...raelems
        ]
        
        if (skipelems.find(id => elem.id === id)) return // Fixes issue where switching Customiser tabs/setting Screenshots to "off" causes an error on next line

        elem.value = elem.id === "scale" && config.get("notifymax") > 1 ? `${config.get(`customisation.main.${elem.id}`)}` : key.toString()

        if (elem instanceof HTMLInputElement && elem.type === "color") return elem.onclick = event => event.preventDefault()

        elem.onchange = ({ target }: Event) => {
            const scalelock = elem.id === "scale" && config.get("notifymax") > 1 // Locks all notification types to the same scaling if Max Notifications > 1
            
            config.set(`${scalelock ? `customisation.main.` : (keypath ? `${keypath}.` : "")}${elem.id}`,(target instanceof HTMLInputElement && (!scalelock && (target.type === "range" || target.type === "number"))) ? parseFloat(target.value) : ((scalelock || typeof key === "number") ? parseInt(selectinputtype(target!)) : selectinputtype(target!)))
            sanhelper.updatetabs(noreload(elem) !== undefined)

            if (elem.id === "lang") {
                (async () => {
                    await language.load()
                    window.dispatchEvent(new Event("lang"))
                })()

                sanhelper.tooltips(config.get("tooltips"))
            }

            elem.id === "preset" && (async () => await sanhelper.resetelemselector(document.querySelector("#customiser")!))()
            elem.id === "audiosrc" && sanhelper.audiosrc(config.get("audiosrc"))
            elem.id === "screenshots" && sanhelper.loadadditionaltooltips(document.querySelector(`dialog[menu] #settingscontent`)!)
            elem.id === "rauser" && ipcRenderer.emit("ra") // If `ra` Settings elements are updated, restart the `startra()` function in `worker.ts` with current settings
            elem.id === "uimode" && sanhelper.uimode(config.get("uimode"))
            
            // Updates labels and tooltips for percentage-based options while Customiser is open
            // Also ensures Silver Percentage value is always reset to be above the Rare Percentage value on change
            for (const id of (["rarity","semirarity"] as const)) {
                if (elem.id === "rarity") {
                    const { rarity, semirarity } = config.store
                    const input = document.querySelector(`input[type="range"]#semirarity`)! as HTMLInputElement
                    const rounded = Math.ceil(rarity) + 1
                    
                    if (rarity > semirarity) {
                        config.set("semirarity",rounded)
                        input.value = `${rounded}`
                    }
                    
                    input.min = `${rounded}`
                }

                if (elem.id === id) {
                    (async() => language.load())()
                    sanhelper.tooltips(config.get("tooltips"))
                }
            }

            if (elem.id === "rakey") {
                sanhelper.storerakey(elem.value)
                ipcRenderer.emit("ra")
            }

            if (process.platform === "linux") {   
                for (const [lib,entries] of deps) {
                    for (const [id,section] of entries) {
                        if (id === "ssmode" && elem.id === id && sanhelper.depsinstalled(lib as "keypressrs" | "hdr" | "wmctrl",section || "media")) {
                            config.set("ssmode","screen")
                            elem.value = "screen"
                            return
                        }
                    }
                }
            }
        }

        if (elem.hasAttribute("unit") || elem.id === "notifymax") {
            elem.parentElement!.setAttribute("value",elem.id === "glowspeed" ? `${parseInt(elem.value) * 0.2}` : elem.value)
            elem.oninput = ({ target }: Event) => (elem as HTMLInputElement).parentElement!.setAttribute("value",(target as HTMLInputElement).id === "glowspeed" ? `${parseInt((target as HTMLInputElement).value) * 0.2}` : (target as HTMLInputElement).value)
        }
    },
    setbtn: async (config: Store<Config>,elem: HTMLButtonElement,keypath?: string) => {
        elem.removeAttribute("novalue")

        const { type } = sanhelper
        const key = config.get((keypath ? `${keypath}.` : "") + (elem.id.startsWith("notifycardkeyimg") ? elem.id : elem.id.replace(/\d/,"")))
        
        elem.onclick = () => {
            const attr = ["img","audio","dir","font","sanbak"].find(attr => elem.hasAttribute(attr))

            ipcRenderer.once("loadfile",(event,path) => {
                if (!path) return
                const filepath = path[0].replace(/\\/g,"/")

                const iconkey = ["logo","decoration","plat"].find(id => elem.id.replace(/\d/,"") === id)
                const newkeypath = (keypath ? `${keypath}.` : "") + (iconkey ? (Array.isArray(config.get((keypath ? `${keypath}.` : "") + iconkey)) ? `${iconkey}.${parseInt(elem.id.replace(/[^\d]/g,"")) - 1}` : iconkey) : elem.id)

                config.set(newkeypath,filepath)
                
                if (["backup","restore"].map(id => `${id}path`).includes(elem.id)) {
                    elem.textContent = filepath
                    const okbtn = document.querySelector("dialog .btnwrapper > button#okbtn") as HTMLButtonElement | null
                    okbtn && (okbtn.tabIndex = 0)
                }
                
                sanhelper.updatetabs(noreload(elem) !== undefined)
            })

            ipcRenderer.send("loadfile",attr)
        }

        if (["backup","restore"].map(id => `${id}path`).includes(elem.id)) return
        if (!elem.classList.contains("img")) return elem.textContent = key ? key.toString().replace(/\\/g,"/") : (await language.get(`default${elem.id}`) || "MISSING!!!")
        if (!elem.classList.contains("customicon")) return elem.style.setProperty("--img",`url('${key ? key : sanhelper.setfilepath(elem.id === "hiddenicon" ? "icon" : "img",`${elem.id === "hiddenicon" ? (key || "lock.svg") : "sanimgbg.png"}`)}')`)

        const customiconkey = (): string | null => Array.isArray(key) ? key[parseInt(elem.id.replace(/[^\d]/g,"")) - 1] as string : key as string || null
        if (!customiconkey() || (!sanhelper.plattype(type) && elem.id === "plat") || (elem.id.includes("decoration") && (!Array.isArray(key) && elem.id !== "decoration1"))) return elem.setAttribute("novalue","")

        elem.style.setProperty("--img",`url('${customiconkey()}')`)

        if (elem.id.includes("decoration")) {
            const { rarity, semirarity, trophymode } = config.store
            const i = parseInt(elem.id.replace(/[^\d]/g,""))
            const raritylbl = i === 1 ? `> ${semirarity}%` : (i === 2 ? `< ${semirarity}% & > ${rarity}%` : `< ${rarity}%`)

            // Only bronze/silver icons should appear for "main" type, and gold for "rare"/"plat"
            // If Trophy Mode is active, each rarity should only show for the corresponding type (i.e. "> 50%" > "main"/"< 50% & > rarity%" > "semi"/"< rarity%" > "rare")
            if (Array.isArray(key)) {
                if (trophymode) {
                    const typemap = new Map<NotifyType,number>([
                        ["main",0],
                        ["semi",1],
                        ["rare",2],
                        ["plat",2]
                    ])

                    const basetype = sanhelper.basetype(type)
                    const rarityindex = typemap.get(basetype)

                    if (rarityindex === undefined) {
                        const { log } = await import("./log")
                        log.write("WARN",`No Trophy Mode rarity found for type "${type}" (basetype: "${basetype}" | elem: "${elem.id}")`)
                        return elem.setAttribute("novalue","")
                    }

                    if ((i - 1) !== rarityindex) return elem.setAttribute("novalue","")
                }

                if (((type === "main" || type === "semi") && (i - 1) > 1) || ((type !== "main" && type !== "semi") && (i - 1) < 2)) return elem.setAttribute("novalue","")
            }
            
            elem.parentElement!.querySelector("span")!.textContent = sanhelper.plattype(type) ? await language.get("decoration",["customiser","icons","content"]) : `${await language.get(Array.isArray(key) ? "rarity" : "decoration",["customiser","icons","content"])}${Array.isArray(key) ? `: ${raritylbl}` : ""}`
        }
    },
    updatetabs: (noreload?: boolean) => window.dispatchEvent(new CustomEvent("tabchanged",{ detail: { type: sanhelper.type, noreload } })),
    maxwidth: (wideelems: string[],id: string) => wideelems.includes(id) ? 200 : defaulttippy.maxWidth,
    settooltips: (value: boolean) => {
        tippies.forEach(tt => tt.forEach(inst => inst.destroy()))
        tippies.length = 0

        const range = new Map<string,string>([
            ["rarity","%"],
            ["semirarity","%"],
            ["nowtrackingscale","%"],
            ["pollrate","ms"],
            ["maxsteamlangretries",""],
            ["extwinframerate","FPS"],
            ["customtriggerdelay","s"],
            ["lognum",""],
            ["notifymax",""],
            ["notifyspace","px"],
            ["audiocooldown","ms"],
            ["statwinunlockonlydisplaytime","s"]
        ])

        const wideelems = [
            "exportachdata"
        ]

        range.forEach((value,key) => {
            const elem = document.getElementById(key)

            if (elem) {
                const tt = tippy(`#${key}`,{
                    ...defaulttippy,
                    content: `${(elem as HTMLInputElement).value}${value}`,
                    maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                    appendTo: "parent",
                    hideOnClick: false,
                    placement: "top",
                    followCursor: false,
                    offset: [0,5],
                    delay: [0,10],
                    theme: "default value",
                    onTrigger(inst) {
                        (elem as HTMLInputElement).oninput = () => inst.setProps({ content: `${(elem as HTMLInputElement).value}${value}` })
                        inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                    }
                })
    
                tippies.push(tt)
            }
        })

        if (!value) return

        const elems = [
            "game",
            "usertheme",
            "customise",
            "test",
            "link"
        ]

        elems.forEach(async id => {
            const parent = document.querySelector(`.rect:has(> #${id})`) as any
            
            const tt = tippy(`#${id}`,{
                ...defaulttippy,
                maxWidth: sanhelper.maxwidth(wideelems,id),
                content: await language.get(id,["tooltips"]),
                onTrigger(inst) {
                    inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })

                    parent?.querySelector("button") && parent._tippy.hide()
                }
            }) as Instance<Props>[]

            tippies.push(tt)
        })

        const btns = [
            "kofi",
            "discord",
            "github"
        ]

        btns.forEach(async id => {
            const tt = tippy(`#${id}`,{
                ...defaulttippy,
                maxWidth: sanhelper.maxwidth(wideelems,id),
                content: await language.get(id,["tooltips"]),
                placement: "top",
                followCursor: false,
                offset: [0,15],
                delay: [0,10],
                onTrigger(inst) {
                    inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                }
            }) as Instance<Props>[]

            tippies.push(tt)
        })

        const settings = document.querySelector(`dialog[menu] #settingscontent`) as HTMLElement
        const settingsbtns = Array.from(document.querySelectorAll(`dialog[menu] #settingscontent button`)).filter(btn => btn.id && !btn.hasAttribute("plugin")).map(btn => btn.id)

        if (settings) {
            const props = {
                appendTo: settings,
                onTrigger(inst: Instance<Props>) {
                    inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                }
            }
            
            settings.querySelectorAll(`
                #settingscontent input:not([plugin]),
                #settingscontent .optbtn,
                #settingscontent select,
                #settingscontent .rect:not([plugin]),
                #settingscontent > .cont:has(button${settingsbtns.map(id => `#${id}`).join(",")}) > .optcont > button
            `)!.forEach(elem => {
                if (!elem || elem.closest("#raemuswrapper")) return // Prevents duplicate tooltips for `#raemuswrapper`, which are set in `loadadditionaltooltips()`

                requestAnimationFrame(async () => {
                    const tt = tippy(settingsbtns.includes(elem.id) ? `#${elem.id}` : `
                        .opt:not(:has(> .sub, > .opt, > .iconbtn)):has(#${elem.id}),
                        .opt:has(> .sub, > .opt, > .iconbtn):has(> #${elem.id}) > #${elem.id},
                        .opt:has(> .sub, > .opt, > .iconbtn):has(> #${elem.id}) > span
                    `,{
                        ...defaulttippy,
                        maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                        content: `${(await language.get(`${elem.id === "exclusionlist" && settings.querySelector(`.optcont:has(button#listmode[mode="inclusion"]`) ? elem.id.replace(/^ex/,"in") : elem.id}`,["tooltips"]) as string | undefined)?.replace(/\$version/g,sanhelper.version)}${(elem.id === "replaynotify" && !document.body.hasAttribute("allowreplay") ? await language.get("replaynotifyempty",["tooltips"]) : "")}`,
                        ...props
                    }) as Instance<Props>[]
            
                    tippies.push(tt)
                })
            })

            // Allows elements with the `.iconbtn` class to have a separate tooltip to the parent `.opt` element
            settings.querySelectorAll(`.opt:has(> .iconbtn) > .iconbtn`).forEach(async elem => {
                const tt = tippy(`#settingscontent .opt:has(> .iconbtn#${elem.id}) > .iconbtn#${elem.id}`,{
                    ...defaulttippy,
                    content: await language.get(elem.id,["tooltips"]),
                    ...props
                })
                
                tippies.push(tt)
            })
            
            sanhelper.loadadditionaltooltips(settings)
        }

        const customiser = document.querySelector("#customiser") as HTMLElement

        const rarityids = [
            "glowcolor",
            "iconborderimg"
        ] as const

        if (customiser) {
            customiser.querySelectorAll(`
                #customisercontent input,
                #customisercontent .optbtn,
                #customisercontent select,
                #customisercontent .rect
            `)!.forEach(async elem => {
                let content = await language.get(elem.id.includes("decoration") ? elem.id.replace(/\d/,"") : elem.id,["tooltips"])

                for (const id of rarityids) {
                    if (!elem.id.startsWith(id)) continue

                    for (const rarity of (["bronze","silver","gold"] as const)) {
                        if (elem.id !== id + rarity) continue

                        const config = (await import("./config")).sanconfig.get()
                        content = language.configregex(config,content,"%")
                    }
                }

                const tt = tippy(`
                    .opt:not(#posbtns, :has(> .sub, > .opt)):has(#${elem.id}:not(.optbtn)),
                    .opt:not(#posbtns, :has(> .sub, > .opt)):has(.optbtn#${elem.id}) > #${elem.id},
                    .opt:not(#posbtns, :has(> .sub, > .opt)):has(.optbtn#${elem.id}) > span,
                    .opt:has(> .sub, > .opt):has(> #${elem.id}) > #${elem.id},
                    .opt:has(> .sub, > .opt):has(> #${elem.id}) > span,
                    .opt#posbtns > #${elem.id}
                `,{
                    ...defaulttippy,
                    maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                    content,
                    onTrigger(inst) {
                        inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                    }
                }) as Instance<Props>[]
                
                tippies.push(tt)
            })

            customiser.querySelectorAll(
                `.wrapper#webviewbtns > .menubtn`
            )!.forEach(async elem => {
                const tt = tippy(`#${elem.id}`,{
                    ...defaulttippy,
                    maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                    content: await language.get(elem.id,["tooltips"]),
                    onTrigger(inst) {
                        inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                    }
                })

                tippies.push(tt)
            })

            customiser.querySelectorAll(`
                .opt:has(.menubtn.delbtn) > .delbtn,
                .opt:has(.menubtn.visibilitybtn) > .visibilitybtn
            `)
            .forEach(async elem =>  {
                const tt = tippy(`.opt:has(#${elem.parentElement!.querySelector(`.optbtn`)!.id}) > .${elem.classList.contains("visibilitybtn") ? "visibilitybtn" : "delbtn"}`,{
                    ...defaulttippy,
                    maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                    content: await language.get(elem.classList.contains("visibilitybtn") ? "visibilitybtn" : "delbtn",["tooltips"]),
                    onTrigger(inst) {
                        inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                    }
                })

                tippies.push(tt)
            })

            sanhelper.loadadditionaltooltips(customiser)
        }

        const selection = document.querySelector("dialog[selection]")

        if (selection) {
            requestAnimationFrame(() => {
                selection.querySelectorAll(
                    `button#userthemesync`
                )!.forEach(async elem => {
                    const tt = tippy(`#${elem.id}`,{
                        ...defaulttippy,
                        maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                        content: await language.get(elem.id,["tooltips"]),
                        appendTo: "parent",
                        onTrigger(inst) {
                            inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                        }
                    })

                    tippies.push(tt)
                })
            })
        }

        const exclusionlistnewdialog = document.querySelector(`dialog:has(#exclusionappid)`)
        
        if (exclusionlistnewdialog && exclusionlistnewdialog.querySelector(`input[appid]`)) {
            requestAnimationFrame(() => {
                exclusionlistnewdialog.querySelectorAll(
                    `button#detectedappid`
                )!.forEach(async elem => {
                    const tt = tippy(`#${elem.id}`,{
                        ...defaulttippy,
                        content: await language.get(elem.id,["tooltips"]),
                        appendTo: "parent",
                        onTrigger(inst) {
                            inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                        }
                    })

                    tippies.push(tt)
                })
            })
        }
    },
    loadadditionaltooltips: (menuelem: HTMLElement) => requestAnimationFrame(() => {
        if (!menuelem) return

        const elems = [
            "#elemselector select",
            "#elemselector input",
            "#elemselector button",
            "#webhookwrapper input",
            `button[id$="shortcut"]`,
            `.multiselect#raemuswrapper input[type="checkbox"]`,
            `.multiselect#raemuswrapper input[type="text"]`,
            `.opt > input[type="checkbox"]#radefault`
        ].join(",")

        menuelem.querySelectorAll(elems)!.forEach(async elem => {
            const prevtt = tippies.find(tt => tt[0]?.reference === elem.parentElement) // Removes previous tooltips from `tippies` array when present

            if (prevtt) {
                tippies.splice(tippies.indexOf(prevtt),1)
                prevtt.forEach(tt => tt.destroy())
            }

            const trophies = [
                "bronze",
                "silver",
                "gold",
                "plat"
            ] as TrophyType[] | "plat"

            let content = (await language.get(elem.id,["tooltips"])).replace(/\$type/,await language.get(menuelem.id === "settingscontent" ? "screenshot" : "notification",["tooltips"]))

            for (const type of (["main","semi","rare","plat"] as NotifyType[])) {
                if (elem.id === `webhook${type}` || elem.id === `webhookembedcolor${type}`) {
                    const config = (await import("./config")).sanconfig.get()
                    content = (await language.get(elem.id,["tooltips"])).replace(new RegExp(`\\$${type}`,"g"),await language.get((config.get("trophymode") ? "trophy" : "") + type))
                }
            }

            for (const id of trophies) {
                if (elem.id.endsWith(id)) {
                    const config = (await import("./config")).sanconfig.get()
                    content = sanhelper.plattype(sanhelper.type) && elem.id.endsWith("percentbadgeimggold") ? await language.get("percentbadgeimgplat",["tooltips"])  : language.configregex(config,content,"%")
                }
            }

            const wideelems = [...rasupported].flatMap(id => rasupported.includes(id) ? [id,`${id}path`] : [id])
            const elemselectorbtns = [...trophies].map(id => `percentbadgeimg${id}`)

            const tt = tippy(`#${menuelem.id} .opt:has(> #${elem.id})${elem.classList.contains("rect") ? ` > #${elem.id}` : ""}`,{
                ...defaulttippy,
                appendTo: "parent",
                content: content,
                maxWidth: sanhelper.maxwidth(wideelems,elem.id),
                triggerTarget: !elem.id.startsWith("webhookembedcolor") && ![...rasupported].some(id => elem.id === id) && ![...elemselectorbtns,"resetpbimgs"].some(id => elem.id === id) ? elem.parentElement : ([...rasupported,...elemselectorbtns].some(id => elem.id === id) ? [elem,elem.previousElementSibling!] : elem),
                onTrigger(inst) {
                    currenttippy && currenttippy !== inst && currenttippy.hide()
                    currenttippy = inst

                    inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                }
            }) as Instance<Props>[]

            tippies.push(tt)
        })

        const range = new Map<string,string>([
            ["percentbadgefontsize","%"],
            ["sspercentbadgefontsize","%"],
            ["percentbadgeroundness","%"],
            ["sspercentbadgeroundness","%"],
            ["percentbadgex","px"],
            ["sspercentbadgex","px"],
            ["percentbadgey","px"],
            ["sspercentbadgey","px"],
        ])

        range.forEach((value,key) => {
            const elem = document.getElementById(key)

            if (elem) {
                const tt = tippy(`#${key}`,{
                    ...defaulttippy,
                    content: `${(elem as HTMLInputElement).value}${value}`,
                    appendTo: "parent",
                    hideOnClick: false,
                    placement: "top",
                    followCursor: false,
                    offset: [0,5],
                    delay: [0,10],
                    theme: "default value",
                    onTrigger(inst) {
                        (elem as HTMLInputElement).oninput = () => inst.setProps({ content: `${(elem as HTMLInputElement).value}${value}` })
                        inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                    }
                })
    
                tippies.push(tt)
            }
        })

        const menu = document.getElementById(menuelem.id.endsWith("content") ? menuelem.id : `${menuelem.id}content`) // Changing `menuelem` to `#customisercontent` would be easier, but stops displaying tooltips when changed for some reason

        menu?.querySelectorAll(`input[type="color"]`)?.forEach(async clr => {
            const { sanconfig } = await import("./config")
            const config = sanconfig.get()
            const dialog = document.querySelector(`dialog[menu]:has(#${menu?.id})`)
            const color = clr as HTMLInputElement

            color.style.setProperty("--configcolor",config.get(`${!color.id.startsWith("webhookembedcolor") ? `customisation.${sanhelper.type}.` : ""}${color.id}`) as string)
    
            const tt = tippy(`#${color.id}`,{
                allowHTML: true,
                appendTo: dialog || document.body,
                interactive: true,
                maxWidth: "none",
                trigger: "click",
                offset: [0,20],
                placement: menuelem.id === "customiser" ? "left" : "right",
                onTrigger: inst => {
                    currenttippy && currenttippy !== inst && currenttippy.hide()
                    currenttippy = inst

                    inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                },
                onMount: inst => {
                    menu.addEventListener("scroll",() => inst.hide(),{ once: true })
    
                    const html = `
                        <input type="text" spellcheck="false" maxlength="9">
                        <span id="colorcode"></span>
                        <div id="picker"></div>
                    `
        
                    inst.setContent(html)
                    createcolorpicker(inst,color,menuelem)
                },
                onHidden: inst => {
                    inst.setContent("")
                    currenttippy === inst && (currenttippy = null)
                }
            })
    
            tippies.push(tt)
        })
    }),
    loadplugintooltips: (settings: HTMLElement,value: boolean) => {
        plugintippies.forEach(tt => tt.forEach(inst => inst.destroy()))
        plugintippies.length = 0

        if (!value) return

        settings.querySelectorAll<HTMLElement>(`:is(input,button)[plugin][tooltip]`).forEach(elem => {
            const opt = elem.closest<HTMLElement>(".opt") ?? elem

            const shared = opt !== elem && (!!opt.querySelector(":scope > .opt") || opt.querySelectorAll(`:scope > :is(input,button)[tooltip]`).length > 1)
            const label = elem.previousElementSibling
            const target = shared ? [elem,...(label instanceof HTMLSpanElement ? [label] : [])] : opt

            const tt = tippy([opt],{
                ...defaulttippy,
                appendTo: settings,
                onTrigger(inst: Instance<Props>) {
                    inst.setProps({ animation: document.body.hasAttribute("noanim") ? false : "scale" })
                },
                allowHTML: false,
                triggerTarget: target,
                content: elem.getAttribute("tooltip")!
            }) as Instance<Props>[]

            plugintippies.push(tt)
        })
    },
    getpresetbounds: (preset: string) => {
        const meta = () => {
            try {
                const html = fs.readFileSync(path.join(__root,"notify","presets",preset,"index.html")).toString()
                return new DOMParser().parseFromString(html,"text/html").querySelector("meta")
            } catch (err) {
                return null
            }
        }

        return {
            width: meta() ? parseInt(meta()!.getAttribute("width")!) : 300,
            height: meta() ? parseInt(meta()!.getAttribute("height")!) : 50
        }
    },
    createclosedstate: () => !localStorage.getItem("closedstate") && localStorage.setItem("closedstate",JSON.stringify([],null,4)),
    loadclosedstate: (dialog: HTMLElement) => {
        sanhelper.createclosedstate()
        const closedstate: string[] = JSON.parse(localStorage.getItem("closedstate")!)

        if (!dialog) return

        requestAnimationFrame(() => {
            const dialogtitles = dialog.querySelectorAll(".wrapper.title, .wrapper#elemselector > span.lbl")
            const doctitles = document.querySelectorAll(".wrapper.title, .wrapper#elemselector > span.lbl")

            dialogtitles && dialogtitles.forEach(elem => {
                (elem as HTMLElement).onclick = () => {
                    elem.toggleAttribute("closed",!elem.hasAttribute("closed"))
    
                    elem.hasAttribute("closed") && !closedstate.includes(elem.id) && closedstate.push(elem.id)
                    !elem.hasAttribute("closed") && closedstate.includes(elem.id) && closedstate.splice(closedstate.indexOf(elem.id),1)
    
                    localStorage.setItem("closedstate",JSON.stringify([...closedstate],null,4))
                }
    
                doctitles && doctitles.forEach(elem => {
                    elem.toggleAttribute("notransition",elem.hasAttribute("closed"))
                    elem.toggleAttribute("closed",closedstate.includes(elem.id))
                    
                    setTimeout(() => elem.removeAttribute("notransition"),200) // Remove "notransition" attribute after transition duration to prevent elements from playing transition animation when opening menu
                })
            })
        })
    },
    presskeys: (keys: (string | number)[]) => setTimeout(() => process.platform === "win32" ? sanhelper_rs.pressKeysWin32(keys as number[]) : sanhelper_rs.pressKeysLinux(keys as string[]),100),
    triggerkeypress: async (hotkeys: (string | number)[]) => {
        const { log } = await import("./log")
        const missinglib = process.platform === "linux" && sanhelper_rs.depsInstalled("keypressrs") // The required lib is missing if `sanhelper.depsinstalled()` returns a non-empty string, so the value needs to be truthy to trigger the return
        
        if (missinglib) return log.write("WARN",`Unable to trigger keypress: "${missinglib}" dependency not installed`)
        if (!hotkeys?.length) return log.write("WARN",`No valid keys provided to trigger keypress/combo`)

        sanhelper.presskeys(hotkeys)
    },
    depsinstalled: (lib: "keypressrs" | "hdr" | "wmctrl",section: string): string => {
        const missinglib = sanhelper_rs.depsInstalled(lib) // `depsInstalled()` returns the string(s) of missing deps (for logging purposes), or "" if installed
        
        if (process.platform === "linux" && missinglib) {
            if (!deps.has(lib)) throw new Error(`"${lib}" not found in "deps" map`)

            const entries = deps.get(lib)!
            const match = entries.find(([_,s]) => (s || "media") === section)

            if (!match) throw new Error(`No matching language section found for "${section}" ("${lib}")`)

            ;(async () => {
                const { dialog } = await import("./dialog")
                const { lang } = (await import("./config")).sanconfig.get().store
                const { missingdepssub } = await import(`../lang/${lang}`)

                dialog.open({
                    title: `${await language.get("missingdeps")}: ${missinglib}`,
                    type: "default",
                    icon: sanhelper.setfilepath("icon","error.svg"),
                    sub: missingdepssub(await language.get(match[0] as string,["settings",section,"content"]),missinglib)
                })
            })()

            return missinglib
        }

        return ""
    },
    resetelemselector: async (menuelem: HTMLElement) => {
        const { sanconfig } = await import("./config")
        const { type } = sanhelper
        const { defaulticons } = sanconfig
        const config = sanconfig.get()

        ;["elems","sselems"].forEach(elemtype => config.set(`customisation.${type}.${elemtype}`,defaulticons.get(config.get(`customisation.${type}.preset`) as string)![elemtype])) // Reset all element indexes to default value (listed in `sanconfig.defaulticons`) when switching presets
        const index = defaulticons.get(config.get(`customisation.${type}.preset`) as string)!.index
        selectorelems.filter(id => ["percent","hiddenicon","decoration"].find(elemid => id === `${elemid}pos`)).forEach(id => [id,`ss${id}`].forEach(key => index && config.set(`customisation.${type}.${key}`,index[`${key.replace(/^ss/,"").replace(/pos$/,"")}`])))

        sanhelper.loadadditionaltooltips(menuelem)
    },
    reloadelemselector: async () => {
        const menutype = document.getElementById("settingscontent") || document.getElementById("customiser") as HTMLElement
        if (!menutype) return

        const settings = menutype.id === "settingscontent"

        const { elemselector } = await import("./elemselector")
        elemselector(document.querySelector(`#${settings ? "settings" : "customiser"}content .wrapper:has(> ${settings ? "input#ovmatch" : "select#preset"})`)!,`${settings ? "ss" : ""}elems`)

        sanhelper.loadadditionaltooltips(menutype)
    },
    sethelpdialog: (span: HTMLSpanElement,langid: string,keys?: string[]) => span.onclick = async () => {
        const { dialog } = await import("./dialog")

        dialog.open({
            title: await language.get(langid,keys),
            type: "default",
            icon: sanhelper.setfilepath("icon","question.svg"),
            sub: await language.get(`${langid}sub`,keys)
        })

        document.querySelector("dialog[default] .contentsubitem:first-child")!.setAttribute("nobefore","")
        document.querySelectorAll(`dialog[default] span.hl.help[url]`).forEach(elem => (elem as HTMLSpanElement).onclick = () => shell.openExternal(elem.getAttribute("url")!))
    },
    storerakey: async (key: string) => ipcRenderer.send("storekey",key),
    loadraemus: (emus: string[],config: Store<Config>) => {
        const raemuswrapper = document.querySelector(".wrapper#raemuswrapper") as HTMLElement
        const elems: Set<[string,string]> = new Set([])

        const createraemus = async (id: string) => {
            const html = `
                <div class="wrapper opt">
                    <span>${await language.get(id,["settings","ra","content"])}</span>
                    <input type="checkbox" id="${id}">
                    <div class="wrapper opt">
                        <span class="lbl">${await language.get("installdir",["settings","ra","content"])}</span>
                        <input type="text" id="${id}path">
                        <button class="rect" id="${id}browse"></button>
                    </div>
                </div>
            `
            
            elems.add([id,html])
        }

        const setraemuactions = async (opt: HTMLElement,id: string,config: Store<Config>) => {
            opt.onclick = null

            const span = opt.querySelector("span") as HTMLSpanElement
            const input = opt.querySelector(`input[type="checkbox"]`) as HTMLInputElement
            const installdir = opt.querySelector(`input[type="text"]`) as HTMLInputElement
            const installdirvalue = config.get(installdir.id) as string
            
            installdir.placeholder = await language.get("placeholder",["settings","ra","content"])
            installdir.value = installdirvalue

            span.onclick = null
            input.onclick = null

            const value = config.store.raemus.includes(id)
            input.checked = value

            for (const e of [span,input]) {
                const elem = e as HTMLSpanElement | HTMLInputElement

                elem.onclick = event => {
                    const raemus = config.get("raemus")
                    const elem = event.target as HTMLSpanElement | HTMLInputElement
                    const input = (elem instanceof HTMLSpanElement ? elem.nextElementSibling : elem) as HTMLInputElement

                    const value = raemus.includes(input.id)
                    value ? raemus.splice(raemus.indexOf(input.id),1) : raemus.push(input.id)

                    config.set("raemus",raemus)
                    input.checked = config.get("raemus").includes(input.id)

                    return ipcRenderer.send(`ra${config.get("raemus").length ? "start" : "stop"}`)
                }
            }

            installdir.onchange = event => {
                const input = event.target as HTMLInputElement
                const value = input.value.replace(/\\/g,"/")

                config.set(input.id,value)

                input.value = value
            }

            const btn = opt.querySelector(`button[id$="browse"]`) as HTMLButtonElement
                
            btn.onclick = event => {
                const btn = event.target as HTMLButtonElement
                const input = btn.parentElement!.querySelector("input") as HTMLInputElement

                ipcRenderer.once("loadfile",(event,dirpath) => {
                    if (!dirpath) return
                    const value = dirpath[0].replace(/\\/g,"/")

                    config.set(input.id,value)
    
                    input.value = value
                })

                ipcRenderer.send("loadfile","log")
            }
        }

        emus.forEach(async id => await createraemus(id))

        requestAnimationFrame(async () => {
            raemuswrapper.innerHTML = ""
            raemuswrapper.onclick = null

            elems.forEach(async ([id,html]) => {
                raemuswrapper.insertAdjacentHTML("beforeend",html)
                
                const opt = raemuswrapper.querySelector(`.opt:has(input#${id})`) as HTMLElement
                opt.onclick = null
                
                await setraemuactions(opt,id,config)
            })
        })
    },
    checkbetastatus: async () => {
        document.body.setAttribute("beta","")

        const { dialog } = await import("./dialog")
        const { log } = await import("./log")

        try {
            const tagname = (await (await fetch("https://api.github.com/repos/steamachievementnotifier/steamachievementnotifier/releases")).json())[0].tag_name
            
            if (semver.gte(tagname,sanhelper.semver ?? "0.0.0")) {
                ipcRenderer.send("betaunsupported")

                dialog.open({
                    title: await language.get("betaunsupported"),
                    type: "default",
                    icon: sanhelper.setfilepath("icon","error.svg"),
                    sub: await language.get("betaunsupportedsub"),
                    buttons: [{
                        icon: sanhelper.setfilepath("icon","github.svg"),
                        id: "betaghreleases",
                        label: await language.get("betaghreleases"),
                        click: () => shell.openExternal("https://www.github.com/steamachievementnotifier/steamachievementnotifier/releases/latest")
                    },
                    {
                        icon: sanhelper.setfilepath("icon","close.svg"),
                        id: "betaexit",
                        label: await language.get("exit"),
                        click: () => ipcRenderer.send("exit",`Unsupported Beta version installed (Beta: V${sanhelper.semver} | Latest: V${tagname})`)
                    }]
                })
            }
        } catch (err) {
            log.write("ERROR",`Unable to query latest GitHub Release: ${err as Error}`)
        }
    },
    verifylocalstorage: async (id: "themeswitch" | "statwin" | "pinned") => {
        const { log } = await import("./log")
        const lsentry = localStorage.getItem(id)
    
        if (!lsentry) {
            localStorage.setItem(id,JSON.stringify(id === "pinned" ? [] : {}))
            return log.write("INFO",`"${id}" key in localStorage created successfully`)
        }

        // Patches existing "statwin" values if legacy string-based array method is currently in use (< V1.9.40)
        if (id === "statwin") {
            const lsentry: Record<string,StatsEntry[]> = JSON.parse(localStorage.getItem(id) || "{}")
            
            for (const [appid,statsentry] of Object.entries(lsentry)) {
                if (statsentry.every(item => typeof item === "string")) {
                    log.write("WARN",`AppID ${appid} uses legacy "${id}" array in localStorage - patching...`)
            
                    const statwinobj: Record<string,StatsEntry[]> = {
                        ...lsentry,
                        [appid]: statsentry.map(apiname => {
                            return {
                                apiname,
                                unlocktimestamp: -1
                            }
                        })
                    }
            
                    localStorage.setItem(id,JSON.stringify(statwinobj,null,4))
                    log.write("INFO",`"${id}" entry for AppID ${appid} patched successfully`)
                }
            }
        }
        
        if (id !== "themeswitch") return
    
        const types = ["main","semi","rare","plat"] as NotifyType[]
        let json: Record<string,ThemeSwitch>
        
        try {
            json = JSON.parse(lsentry)
        } catch {
            return log.write("WARN",`Failed to parse "${id}" key in localStorage - skipping...`)
        }
    
        for (const appid in json) {
            const themes = json[appid]?.themes
            if (!themes) continue
    
            for (const type of types) {
                if (!(type in themes)) {
                    themes[type] = 0
                    log.write("INFO",`Patched missing "${id}.${appid}.themes.${type}" key in localStorage successfully`)
                }
            }
        }
    
        let error: Error | null = null
    
        try {
            localStorage.setItem(id,JSON.stringify(json))
        } catch (err) {
            error = err as Error
        }
    
        error && log.write("WARN",`Unable to verify "${id}" key in localStorage: ${error.message}`)
    },
    settabindex: (btn: HTMLButtonElement,values: (string | null | undefined)[]) => btn.tabIndex = values.every(value => !!value) ? 0 : -1,
    restorefrombackup: (sanbak: string,log: any) => {
        const dir = sanhelper.appdata
        const tempdir = `${sanhelper.appdata}_TEMP`

        try {
            const contents = fs.readdirSync(sanbak)
            if (!contents.length) throw new Error(`"${sanbak}" is empty`)

            fs.existsSync(tempdir) && fs.rmSync(tempdir,{ recursive: true, force: true })

            if (fs.existsSync(dir)) {
                fs.renameSync(dir,tempdir)
                log.write("INFO",`"${dir}" renamed to "${tempdir}" successfully`)
            }

            try {
                fs.renameSync(sanbak,dir)
                log.write("INFO",`"${sanbak}" restored to "${dir}" successfully`)
            } catch (err) {
                // Attempt rollback to original `sanhelper.appdata` if rename fails
                try {
                    fs.renameSync(tempdir, dir)
                    log.write("WARN",`Unable to restore from "${sanbak}". Rolled back to previous app state successfully`)
                } catch (err) {
                    log.write("ERROR",`Unable to rollback to previous app state: ${(err as Error).message}`)
                }
                
                throw err
            }
        } catch (err) {
            log.write("ERROR",`Unable to restore backup: ${(err as Error).message}`)
        } finally {
            if (fs.existsSync(tempdir)) {
                try {
                    fs.rmSync(tempdir,{ recursive: true, force: true })
                    log.write("INFO",`Leftover restore directory "${tempdir}" detected and removed successfully`)
                } catch (err) {
                    log.write("WARN",`Unable to remove leftover restore directory "${tempdir}": ${(err as Error).message}`)
                }
            }
        }
    },
    removeautostartentries: (version: string,platform: string) => {
        if (platform !== "win32" && platform !== "linux") return

        if (platform === "linux") {
            const autostartpath = path.join(process.env.HOME!,".config","autostart")
            const shortcutpath = path.join(autostartpath,`Steam Achievement Notifier (V${version}).desktop`)
            
            if (fs.existsSync(shortcutpath)) {
                fs.rmSync(shortcutpath)
                return true
            }

            return false
        }

        return sanhelper_rs.removeAutostartRegKeys(version)
    },
    // "set"/"plat" notifications have no achievement title/description, so their `title`/`desc` are the translated strings
    getnotifytext: async (notify: Notify): Promise<{ title: string, desc: string, progresslbl: string }> => {
        const progresslbl = (notify.customisation.usecustomtext && notify.customisation.customtextnotifycardprogresslbl) || await language.get("customtextnotifycardprogresslbl") as string
        
        switch (notify.type) {
            case "set": return { title: notify.setname || notify.name, desc: await language.get("setcomplete") as string, progresslbl }
            case "plat": return { title: await language.get("gamecomplete") as string, desc: await language.get("gamecompletedesc") as string, progresslbl }
            default: return { title: notify.name, desc: notify.desc, progresslbl }
        }
    },
    gettotalpercent: (notify: Notify) => `${notify.achnum?.totalpercent ?? (sanhelper.plattype(notify.type) ? 100 : 10)}%`,
    resolvevars: async (text: string,notify: Notify) => {
        const isplat = sanhelper.plattype(notify.type)
        const { title, desc, progresslbl } = await sanhelper.getnotifytext(notify)

        const vars: Record<string,string> = {
            game: notify.gamename ?? "Game Title",
            title,
            desc,
            progresslbl,
            percent: `${isplat ? "100" : Math.max(parseFloat(notify.percent.toFixed(1)),0.1)}%`,
            emulator: notify.emu ?? "Emulator",
            total: `${notify.achnum?.unlocked ?? (isplat ? 10 : 1)}/${notify.achnum?.total ?? 10}`,
            totalpercent: sanhelper.gettotalpercent(notify)
        }
        
        return text.replace(/\{(\w+)\}/g,(match,key) => key in vars ? vars[key] : match)
    }
}