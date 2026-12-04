import { ipcRenderer } from "electron"
import Store from "electron-store"
import path from "path"
import fs from "fs"
import fsextra from "fs-extra"
import { sanhelper, __root } from "./sanhelper"
import { dialog } from "./dialog"
import { sanconfig, customfilekeys, settingslvlkeys } from "./config"
import { log } from "./log"

const isobject = (item: any): item is Record<string,any> => typeof item === "object" && item !== null && !Array.isArray(item)

const getkeyvalue = (value: any,key: string,map = new Map<string,any>()): Map<string,any> => {
    if (!isobject(value)) {
        map.set(key,value)
        return map
    }

    for (const subkey in value) {
        if (Object.prototype.hasOwnProperty.call(value,subkey)) {
            const keypath = key ? `${key}.${subkey}` : subkey

            if (!isobject(value[subkey])) {
                map.set(keypath,value[subkey])
            } else {
                getkeyvalue(value[subkey],keypath,map)
            }
        }
    }

    return map
}

const rewritepath = (assetsdir: string,value: string | string[]) => {
    if (!value) return log.write("WARN",`Received ${typeof value} - skipping...`)
    const valuepath = (value: string) => path.join(assetsdir,path.basename(value)).replace(/\\/g,"/")

    if (Array.isArray(value)) return value.map(subvalue => subvalue = valuepath(subvalue))
    return valuepath(value)
}

const converttoobject = (obj: Record<string,any>) => {
    const res: Record<string,any> = {}

    for (const [key,value] of Object.entries(obj)) {
        const keys = key.split(".")
        let current = res

        while (keys.length > 1) {
            const subkey = keys.shift()!

            if (!current[subkey]) {
                current[subkey] = {}
            }

            current = current[subkey]
        }

        current[keys[0]] = value
    }

    return res
}

const assets = {
    import: (customisation: Customisation,assetsdir: string,type: NotifyType) => {
        const customfilesmap = new Map<string,any>()
        
        for (const key of customfilekeys) {        
            if (customisation[key] === undefined) {
                log.write("WARN",`"customisation.${type}.${key}" does not exist`)
                continue
            }

            getkeyvalue(customisation[key],key,customfilesmap)
        }

        if (!customfilesmap.size) throw new Error(`No keys found in "contentmap" for "${type}"`)

        customfilesmap.forEach((value,key) => {
            if (!value || (typeof value !== "string" && !Array.isArray(value)) || key.endsWith("elems")) return
            customfilesmap.set(key,rewritepath(assetsdir,value))
        })

        const newkeys = converttoobject(Object.fromEntries(customfilesmap))

        // Populate all empty, non-exported `customicons` keys with default values
        for (const [preset,value] of Object.entries(newkeys.customicons)) {
            if (value === "") {
                if (sanconfig.defaulticons.has(preset)) {
                    newkeys.customicons[preset] = sanconfig.defaulticons.get(preset)
                } else {
                    log.write("ERROR",`Unable to find "${preset}" in "sanconfig.defaulticons" - skipping...`)
                }
            }
        }

        return { ...customisation, ...newkeys } as Customisation
    },
    export: (customisation: Customisation,assetsdir: string,type: NotifyType) => {
        const contentmap = new Map<string,any>()

        for (const key of customfilekeys) {
            if (customisation[key] === undefined) {
                log.write("WARN",`"customisation.${type}.${key}" does not exist`)
                continue
            }

            const customicons = customisation[key] as { [key: string]: CustomIcon | string }

            if (key === "customicons") {
                for (const preset in customicons) {
                    if (!("plat" in customicons)) customicons.plat = sanhelper.setfilepath("img","ribbon.svg")
                    if (preset !== customisation.preset && preset !== "plat") (customicons as any)[preset] = ""
                }

                customisation.customicons = customicons
            }

            getkeyvalue(customisation[key],key,contentmap)
        }

        if (!contentmap.size) throw new Error(`No keys found in "contentmap" for "${type}"`)

        fs.mkdirSync(assetsdir,{ recursive: true })

        for (const [key,value] of contentmap) {
            if (!value || typeof value !== "string" && (!Array.isArray(value) || !value.every(item => typeof item === "string" && ["unlockmsg","title","desc"].every(elem => item !== elem)))) continue

            try {
                if (Array.isArray(value)) {
                    value.forEach(subvalue => fsextra.copySync(subvalue,path.join(assetsdir,path.basename(subvalue))))
                } else if (key === "sounddir") {
                    const sounddirpath = path.join(assetsdir,path.basename(value)) // `value` is the "sounddir" folder path
                    fs.mkdirSync(sounddirpath,{ recursive: true })

                    for (const validfile of fs.readdirSync(value).filter(file => sanhelper.audioextensions.includes(path.extname(file)))) {
                        fsextra.copySync(path.join(value,validfile),path.join(sounddirpath,validfile))
                    }
                } else {
                    fsextra.copySync(value,path.join(assetsdir,path.basename(value)))
                }
            } catch (err) {
                throw new Error(`Error copying asset from "customisation.${type}.${key}": ${(err as Error).message}`)
            }
        }
    }
}

export const usertheme = {
    data: (newtype?: NotifyType) => {
        const config = sanconfig.get()
        const type = sanhelper.basetype(newtype || sanhelper.type as NotifyType) // `set` has no Theme select list of its own - its Themes are stored in (and selected via) the `plat` Theme select list
        const userthemes = config.get(`customisation.${type}.usertheme`) as UserTheme[]

        return { config, type, userthemes }
    },
    update: (newtype?: NotifyType) => {
        let { config, type, userthemes } = usertheme.data(newtype)
        let enabled = userthemes.find(theme => theme.enabled)?.id as number

        // If no theme is enabled, enable the first one
        if (enabled === undefined) {
            config.set(`customisation.${type}.usertheme.0.enabled`,true)

            ;({ config, type, userthemes } = usertheme.data())
            enabled = userthemes.find(theme => theme.enabled)?.id as number
        }

        const synced = usertheme.issynced(config)

        requestAnimationFrame(() => {
            const enabledtheme = userthemes.find(theme => theme.id === enabled)

            if (!document.querySelector("dialog[selection]")) return document.querySelector(`#usertheme > span`)!.textContent = enabledtheme?.label ?? ""

            document.querySelectorAll(`dialog[selection] .contentsub > .rect`)!.forEach(btn => {
                const id = parseInt(btn.id.replace(/[^\d]+/g, ""))
                const theme = userthemes.find(theme => theme.id === id)

                if (!theme) return btn.remove()
                
                document.querySelector(`#${btn.id} > span`)!.textContent = theme.label
                document.querySelector(`#usertheme > span`)!.textContent = enabledtheme?.label ?? ""

                btn.toggleAttribute("enabled",btn.id === `usertheme${enabled}`)
            })

            const themeselect = document.querySelector(`dialog[selection]:has([id^="usertheme"])`)

            if (themeselect) {
                if (themeselect.querySelector("button#userthemesync")) return

                const btnwrapper = document.querySelector(`dialog[selection] .btnwrapper`)!
                btnwrapper.querySelector("button#backbtn")!.remove()

                const html = `
                    <button id="userthemesync">
                        <div id="userthemesyncstars">
                            <span id="stars_main"></span>
                            <span id="stars_semi"></span>
                        </div>
                        <span></span>
                    </button>
                `

                btnwrapper.insertAdjacentHTML("beforeend",html)

                const sync = btnwrapper.querySelector("button#userthemesync")! as HTMLButtonElement
                sync.onclick = event => usertheme.sync(config,event.target as HTMLButtonElement,type)

                const span = sync.querySelector("button#userthemesync > span")!

                sync.toggleAttribute("sync",(synced && synced === type) as boolean)
                ;(synced && synced !== type) && themeselect.setAttribute("synced",synced)

                ;(async () => {
                    const { language } = await import("./language")
                    const syncstr = await language.get("synctheme",["customiser","theme","content"])
                    const typestr = synced ? await language.get((config.get("trophymode") ? "trophy" : "") + synced) : ""
                    const syncedwithstr = `${await language.get("syncedwith",["customiser","theme","content"])} ${typestr}`

                    span.textContent = !synced ? syncstr : (synced !== type ? syncedwithstr : syncstr)
                })()

                btnwrapper.appendChild(sync)
            }
        })
    },
    issynced: (config: Store<Config>) => {
        let synced: NotifyType | null = null
        const customisation = config.get("customisation")

        for (const type in customisation) {
            (customisation[type] as Customisation).synctheme && (synced = type as NotifyType)
        }

        return synced
    },
    set: (id: number,event?: Event,newtype?: NotifyType) => {
        const { config, type, userthemes } = usertheme.data(newtype)
        const dialogelem = document.querySelector("dialog")
        if (event && (event.target as HTMLElement).classList.contains(`userthemedelbtn`)) return usertheme.delete(type,event.target!)
        
        const updatedthemes = userthemes.map(theme => {
            theme.enabled = theme.id === id
            return theme
        })
        
        const selected = updatedthemes.find(theme => theme.enabled)!
        const customisation = { ...selected.customisation as Customisation }

        // Persist current value of any Settings-level keys stored under `config.customisation.<type>.<key>`
        for (const key of settingslvlkeys) {
            (customisation as any)[key] = config.get(`customisation.${type}.${key}`)
        }

        const linkedtypes: NotifyType[] = type === "plat" ? ["plat","set"] : [type]

        // Checks all keys in current type (and its linked "set" type) on import and adds defaults if missing
        ;(async () => {
            const { sanconfig } = await import("./config")

            for (const type of linkedtypes) {
                const customobj = sanconfig.defaultobj("customisation",type) as Customisation
                await sanconfig.validateconfigobj(customobj,type)
            }
        })()

        if (type === "plat") {
            // Load the "set" customisation saved with the selected "plat" Theme into `config.customisation.set`
            // Themes saved before "set" existed (e.g. imported from V1.9) have none, so a default is created and saved to the Theme here
            const defaultset = sanconfig.create().customisation.set.usertheme[0].customisation as Customisation
            const setcustomisation = { ...defaultset, ...selected.set } as Customisation
            const storedset = { ...setcustomisation }

            for (const key of settingslvlkeys) {
                delete (storedset as any)[key]
                ;(setcustomisation as any)[key] = config.get(`customisation.set.${key}`)
            }

            selected.set = storedset
            setcustomisation.usertheme = config.get(`customisation.set.usertheme`) as UserTheme[]

            config.set(`customisation.set`,setcustomisation)
            ;(async () => await sanconfig.validatecustomicons("set"))()
        }

        customisation.usertheme = []

        updatedthemes.forEach((theme: UserTheme) => {
            delete (theme.customisation as any).usertheme
            customisation.usertheme.push(theme)
        })

        config.set(`customisation.${type}`,customisation)
        type === "plat" && (async () => await sanconfig.linkset(config))()

        ;(async () => {
            if (!event) {
                const importlog = document.querySelector(".wrapper#importlog")
                if (!importlog) return

                const { language } = await import("./language")
                importlog.innerHTML = await language.get("importdone",["customiser","theme","content"])
            }
        })()

        dialogelem && dialog.close()
        usertheme.update()
    },
    create: (label: string,icon: string,customobj?: Customisation,update?: string,userthemedir?: string,usecustomfiles?: boolean,newtype?: NotifyType,setcustomobj?: Customisation) => {
        const { config, type, userthemes } = usertheme.data(newtype)
        const ids = userthemes.map(theme => theme.id) as number[]
        const labelmatch = userthemes.find(theme => theme.label === label)

        const newid = labelmatch ? labelmatch.id as number : (ids.length ? Math.max(...ids) + 1 : 0)

        const customisation: Customisation = structuredClone(customobj || config.get(`customisation.${type}`) as Customisation)
        delete (customisation as any).usertheme

        for (const key of settingslvlkeys) {
            delete (customisation as any)[key]
        }

        const theme: UserTheme = {
            id: newid,
            label,
            icon: icon.replace(/^(url\(["']?)|(["']?\))$/g,""),
            customisation,
            enabled: true,
            userthemedir: (userthemedir || "").replace(/\\/g,"/")
        }

        usecustomfiles && (theme.usecustomfiles = true)

        // "plat" Themes carry their own "set" customisation. When saving/updating (no `customobj`), this is the current "set" config
        // When importing/copying (`customobj` present), only `setcustomobj` is used - never the current "set" config, as it belongs to a different Theme
        const settheme = type === "plat" ? (customobj ? setcustomobj : config.get(`customisation.set`) as Customisation | undefined) : undefined

        if (settheme) {
            const setcopy = { ...settheme } as Customisation
            delete (setcopy as any).usertheme

            for (const key of settingslvlkeys) {
                delete (setcopy as any)[key]
            }

            theme.set = setcopy
        }

        const updated = userthemes.map(exists => ({ ...exists, enabled: false }))
        const i = updated.findIndex(exists => exists.id === newid)
        
        i >= 0 ? (updated[i] = theme) : updated.push(theme)

        config.set(`customisation.${type}.usertheme`,updated)
        type === "plat" && (async () => await sanconfig.linkset(config))()

        if (customobj) {
            (async () => await sanconfig.validatecustomicons(type))()
            usertheme.set(theme.id as number,undefined,type)
            window.dispatchEvent(new CustomEvent("tabchanged",{ detail: { type: type } }))
            return theme.id as number
        }

        usertheme.update(newtype)

        if (!update) {
            dialog.close()
            return theme.id as number
        }

        const updatedbtn = document.getElementById(update)

        if (updatedbtn) {
            updatedbtn.removeAttribute("updated")
            updatedbtn.addEventListener("animationend",({ animationName }: AnimationEvent) => {
                if (!config.get("noanim")) return updatedbtn.removeAttribute("updated")
                animationName === "updated" && updatedbtn.removeAttribute("updated")
            },{ once: true })
            requestAnimationFrame(() => updatedbtn.setAttribute("updated",""))
        }

        return theme.id as number
    },
    delete: (type: string,target: EventTarget) => {
        const { config } = usertheme.data()
        let { userthemes } = usertheme.data()
        const id = parseInt((target as HTMLElement).id.replace(/[^\d]+/g,""))

        const remaining: UserTheme[] = []

        userthemes.forEach(theme => {
            if (theme.id !== id) return remaining.push(theme)
            
            try {
                // A linked "plat"/"set" pair shares one `userthemedir` - only remove it once no other Theme references it
                const shared = theme.userthemedir && (["main","semi","rare","plat","set"] as NotifyType[]).some(t => ((config.get(`customisation.${t}.usertheme`) ?? []) as UserTheme[]).some(other => other.userthemedir === theme.userthemedir && !(t === type && other.id === theme.id)))
                if (shared) return log.write("INFO",`"${theme.userthemedir}" is still used by a linked Theme - skipping dir removal`)

                const userthemedir = path.join(sanhelper.appdata,"userthemes")
                if (!fs.existsSync(userthemedir)) return

                const subdirs = fs.readdirSync(userthemedir)
                let match: string | null = null

                for (const dirname of subdirs) {
                    const filepath = path.join(userthemedir,dirname,"usertheme.json")
                    if (!fs.existsSync(filepath)) throw new Error(`No "usertheme.json" file found in "${path.join(userthemedir,dirname)}"`)

                    const json = JSON.parse(fs.readFileSync(filepath).toString())

                    if (json.userthemedir === theme.userthemedir) {
                        match = dirname
                        break
                    }
                }

                if (!match) return log.write("INFO",`No imported Theme dirs matching "${theme.userthemedir}" found in "${userthemedir}"`)

                const removeimportdir = (dir: string): boolean => {
                    if (!fs.existsSync(dir)) return false

                    fs.rmSync(dir,{ recursive: true, force: true })
                    log.write("INFO",`"${dir}" removed successfully`)

                    return true
                }

                const userthemespresetdir = path.join(sanhelper.appdata,"userthemes",match)
                const res = removeimportdir(userthemespresetdir)
                if (!res) throw new Error(`"${userthemespresetdir}" does not exist`)
            } catch (err) {
                log.write("ERROR",`Error removing "${theme.label}": ${(err as Error).stack}`)
            }
        })

        if (!remaining.length) return
      
        config.set(`customisation.${type}.usertheme`,remaining)
        type === "plat" && (async () => await sanconfig.linkset(config))()

        remaining.forEach(theme => document.getElementById(`usertheme${theme.id}`)!.style.setProperty("--icon",`url('${fs.existsSync(theme.icon) ? theme.icon : "../../img/sanlogotrophy.svg"}')`))

        const enabled = remaining.find(theme => theme.enabled)
        !enabled && (config.set(`customisation.${type}.usertheme.0.enabled`,true))

        usertheme.update()
    },
    import: async () => {
        const { language } = await import("./language")
        const importhandler = () => ipcRenderer.once("importtheme",async (event,file: string) => {
            if (!file) return
            if (path.extname(file[0]) !== ".san") return log.write("WARN",`"${file[0]}" is not a valid import file`)

            const destpath = path.join(sanhelper.appdata,"userthemes")
            const dest = path.join(destpath,path.basename(file[0]))
            const parsed = path.parse(dest)
            const importlog = document.querySelector(".wrapper#importlog > span")!

            parsed.name = `${parsed.name}_${sanhelper.type}`
            parsed.ext = ".zip"
            parsed.base = `${parsed.name}${parsed.ext}`
            
            try {
                fsextra.copySync(file[0],dest)
                log.write("INFO",`"${file[0]}" copied to "${dest}" successfully`)
                importlog.innerHTML = await language.get("importcopied",["customiser","theme","content"])

                const zipdest = path.format(parsed)

                fs.renameSync(dest,zipdest)
                log.write("INFO",`"${zipdest}" renamed successfully`)
                importlog.innerHTML = await language.get("importrenamed",["customiser","theme","content"])

                const { default: AdmZip } = await import("adm-zip")
                const zip = new AdmZip(zipdest)

                parsed.ext = ""
                parsed.base = `${parsed.name}${parsed.ext}`

                const themedir = path.format(parsed)

                zip.extractAllTo(themedir,true)
                fs.rmSync(zipdest,{ recursive: true, force: true })
                log.write("INFO",`"${zipdest}" dir extracted and cleaned up successfully`)
                importlog.innerHTML = await language.get("importextracted",["customiser","theme","content"])

                const json = path.join(themedir,"usertheme.json")
                const importtheme: UserTheme = JSON.parse(fs.readFileSync(json).toString())
                const { customisation, set } = importtheme

                if (!customisation) throw new Error(`Error loading imported usertheme: "customisation" missing from object`)
                
                const { type } = sanhelper
                const basetype = sanhelper.basetype(type)
                const assetsdir = path.join(themedir,"assets")
                const config = sanconfig.get()

                importtheme.icon = path.join(assetsdir,path.basename(importtheme.icon)).replace(/\\/g,"/")
                importtheme.userthemedir = parsed.name

                importlog.innerHTML = await language.get("importrewriting",["customiser","theme","content"])

                const newcustomisation = assets.import(customisation,assetsdir,basetype)
                const newsetcustomisation = (sanhelper.plattype(type) && set) ? assets.import(set,path.join(assetsdir,"set"),"set") : undefined // V1.9 files have no "set" - `usertheme.set()` creates a default "set" customisation for the Theme

                importlog.innerHTML = await language.get("importconverting",["customiser","theme","content"])

                // Update `usertheme.json` with converted values
                importtheme.customisation = { ...newcustomisation }
                newsetcustomisation && (importtheme.set = { ...newsetcustomisation })
                fs.writeFileSync(json,JSON.stringify(importtheme,null,4))

                importlog.innerHTML = await language.get("importcreating",["customiser","theme","content"])

                usertheme.create(importtheme.label,importtheme.icon,newcustomisation,undefined,parsed.name,config.get("usecustomfiles"),basetype,newsetcustomisation)
            } catch (err) {
                log.write("ERROR",`Error importing Theme: ${err as Error}`)
                importlog.parentElement!.setAttribute("error","")
                importlog.innerHTML = await language.get("importfailed",["customiser","theme","content"])
            }
        })

        dialog.open({
            title: await language.get("importtheme",["customiser","theme","content"]),
            type: "default",
            icon: sanhelper.setfilepath("icon","import.svg"),
            sub: await language.get("importsub",["customiser","theme","content"]),
            addHTML: `<div class="wrapper" id="importlog"><span>${await language.get("importidle",["customiser","theme","content"])}</span></div>`,
            buttons: [{
                id: "import",
                label: await language.get("import",["customiser","theme","content"]),
                icon: sanhelper.setfilepath("icon","import.svg"),
                click: async () => {
                    const importlog = document.querySelector(".wrapper#importlog > span")!
                    importlog.parentElement!.removeAttribute("error")
                    importlog.innerHTML = await language.get("importidle",["customiser","theme","content"])

                    importhandler()
                    ipcRenderer.send("importtheme")
                }
            }]
        })
    },
    export: () => {
        const src = path.join(sanhelper.appdata,"temp","exporttheme")

        ipcRenderer.once("exporttheme",async (event,dest: string | undefined) => {
            if (!dest) return

            const { default: AdmZip } = await import("adm-zip")
            const zip = new AdmZip()
            const parsed = path.parse(dest)

            parsed.ext = ".san"
            parsed.base = `${parsed.name}${parsed.ext}`

            try {
                fs.existsSync(src) && fs.rmSync(src,{ recursive: true, force: true })
                fs.mkdirSync(path.join(src,"assets"),{ recursive: true })
                log.write("INFO",`"${src}" dir created successfully`)

                const basetype = sanhelper.basetype(sanhelper.type)
                const theme = usertheme.data(basetype).userthemes.find(theme => theme.enabled) as UserTheme // The "set" customisation is stored inside the selected "plat" Theme, so exporting a "plat" Theme exports both

                if (!theme?.customisation) throw new Error("Error loading current usertheme")

                const icondir = fs.existsSync(path.join(__root,"img",path.basename(theme.icon))) ? "img" : "icon"
                theme.icon = (!path.isAbsolute(theme.icon) ? path.join(__root,icondir,path.basename(theme.icon)) : theme.icon).replace(/\\/g,"/")

                try {
                    fsextra.copySync(theme.icon,path.join(src,"assets",path.basename(theme.icon)))
                } catch (err) {
                    throw new Error(`Error copying Theme icon "${theme.icon}": ${(err as Error).message}`)
                }

                theme.version = sanhelper.semver
                theme.userthemedir = parsed.name

                assets.export(theme.customisation,path.join(src,"assets"),basetype)
                theme.set && assets.export(theme.set,path.join(src,"assets","set"),"set") // Assets for "set" are stored in "assets/set", so they won't collide with "plat" assets of the same filename

                const json = JSON.stringify(theme,null,4)
                fs.writeFileSync(path.join(src,"usertheme.json"),json)

                zip.addLocalFolder(src)
                zip.writeZip(dest)
                log.write("INFO",`"${dest}" ZIP archive created successfully`)

                fs.renameSync(dest,path.format(parsed))
                fs.rmSync(src,{ recursive: true, force: true })
                log.write("INFO",`"${src}" removed successfully`)
            } catch (err) {
                log.write("ERROR",`Error exporting Theme: ${(err as Error).stack}`)

                ;(async () => {
                    const { language } = await import("./language")

                    dialog.open({
                        title: await language.get("exporterrortitle",["customiser","theme","content"]),
                        type: "default",
                        icon: sanhelper.setfilepath("icon","error.svg"),
                        sub: await language.get("exporterrorsub",["customiser","theme","content"]),
                        addHTML: `<div class="wrapper" id="exportthemeerror"><code>${err as Error}</code></div>`
                    })
                })()
            }
        })

        ipcRenderer.send("exporttheme")
    },
    sync: (config: Store<Config>,btn: HTMLButtonElement,elemtype: NotifyType) => {
        const key = `customisation.${elemtype}.synctheme`
        const value = !config.get(key) as boolean

        config.set(key,value)
        btn.toggleAttribute("sync",value)
    },
    syncedtheme: (config: Store<Config>,syncobj: Customisation) => {
        // Syncs the Theme over all notification types if `customisation.${type}.synctheme` is enabled
        const customisation = config.get(`customisation`)

        for (const type in customisation) {
            const customobj = customisation[type] as Customisation
            const ignore = [
                "primarycolor",
                "secondarycolor",
                "tertiarycolor",
                "percentbadgecolor",
                "sspercentbadgecolor"
            ]

            if (customobj.synctheme) {
                syncobj = {
                    ...syncobj,
                    ...Object.keys(syncobj).reduce((acc,key) => {
                        acc[key] = (key in customobj && !ignore.includes(key)) ? customobj[key] : syncobj[key]
                        return acc
                    },{} as Customisation)
                }

                break
            }
        }

        return syncobj
    },
    themeswitchinfo: (config: Store<Config>,appid: number,notify?: { customisation: Customisation,type: NotifyType,getsrc?: boolean },ra?: boolean) => {
        const themeswitch: [key: string,ThemeSwitch] | undefined = usertheme.hasthemeswitch(appid,ra)
        if (!notify) return { themeswitchcustomisation: null, themeswitchsrc: null, enabled: !!themeswitch }

        const { customisation, type, getsrc } = notify

        let customobj = { ...customisation }
        let src = config.get("monitor")

        delete (customobj as any).usertheme

        if (themeswitch) {
            const basetype = sanhelper.basetype(type)
            const theme = (config.get(`customisation.${basetype}.usertheme`) as UserTheme[]).find(theme => theme.id === themeswitch[1].themes[basetype])
            const themecustomisation = type === "set" ? theme?.set : theme?.customisation

            if (theme && themecustomisation) {
                customobj = themecustomisation

                for (const key of settingslvlkeys) {
                    (customobj as any)[key] = config.get(`customisation.${type}.${key}`)
                }

                getsrc && (src = themeswitch[1].src)
            } else {
                log.write("ERROR",`Unable to load Theme for AppID "${appid}" via Auto-Switch Themes - assigned Theme may have been deleted`)
            }
        }

        return { themeswitchcustomisation: customobj, themeswitchsrc: src, enabled: !!themeswitch }
    },
    themeswitchentries: () => Object.entries(JSON.parse(localStorage.getItem("themeswitch") || "{}")) as [string,ThemeSwitch][],
    hasthemeswitch: (appid: number,ra?: boolean) => {
        const entries = usertheme.themeswitchentries()
        return entries.find(item => parseInt(item[0]) === appid) ?? (ra ? entries.find(item => item[1].radefault || item[0] === "-100") : undefined) // Check if `themeswitch` id is "-100" (`rathemeswitchvalue`) as a fallback if `themeswitch.radefault` cannot be found
    },
    gettypecustomisation: (config: Store<Config>,type: NotifyType,themeswitch?: [key: string,ThemeSwitch]) => {
        const basetype = sanhelper.basetype(type)
        const theme = themeswitch && (config.get(`customisation.${basetype}.usertheme`) as UserTheme[]).find(theme => theme.id === themeswitch[1].themes[basetype])
        return ((type === "set" ? theme?.set : theme?.customisation) as Customisation) ?? config.get(`customisation.${type}`) as Customisation
    }
}