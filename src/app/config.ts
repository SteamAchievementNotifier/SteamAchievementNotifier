import { screen } from "electron"
import fs from "fs"
import path from "path"
import Store from "electron-store"
import { __root, sanhelper } from "./sanhelper"

// Caches parsed `config.json` contents, so `config.get()` does not re-read the entire file on disk for every element when opening menus
// Cache is cleared on write (i.e. `config.set()`), and when the current block ends or reaches an `await`
class SANStore<T extends Record<string,any>> extends Store<T> {
    private cache?: T

    get store(): T {
        if (!this.cache) {
            this.cache = super.store
            queueMicrotask(() => this.cache = undefined)
        }
        
        return this.cache
    }

    set store(value: T) {
        this.cache = undefined
        super.store = value
    }

    get<Key extends keyof T>(key: Key): T[Key]
    get<Key extends keyof T>(key: Key,defaultvalue: Required<T>[Key]): Required<T>[Key]
    get<Key extends string,Value = unknown>(key: Exclude<Key,keyof T>,defaultvalue?: Value): Value
    get(key: string,defaultvalue?: unknown): unknown {
        const value = super.get(key as any,defaultvalue as any)
        return typeof value === "object" && value !== null ? structuredClone(value) : value
    }
}

// Contains keys whose values are filepaths in "config"
const configfilekeys = [
    "ovpath",
    "imgpath"
]

// Contains keys whose values are stored in "config.customisation.<type>" but should be treated as Settings-level (i.e. persist between Theme switches)
export const settingslvlkeys: (keyof Customisation)[] = [
    "ovpos",
    "ovx",
    "ovy",
    "ovmatch",
    "elemsmatch"
]

// Contains keys whose values are filepaths in "config.customisation.<type>"
export const customfilekeys = [
    "bgimg",
    "customfont",
    "customicons",
    "customimgicon",
    "hiddenicon",
    "maskimg",
    "sounddir",
    "soundfile",
    "percentbadgeimg",
    "iconborderimg",
    "notifycardkeyimg"
].flatMap(id => {
    if (id === "percentbadgeimg") return ["bronze","silver","gold"].flatMap(type => [`${id}${type}`,`ss${id}${type}`])
    if (id === "iconborderimg") return ["bronze","silver"].map(type => `${id}${type}`).concat(id)
    if (id === "notifycardkeyimg") return [1,2,3].map(n => `${id}${n}`)
    
    return [id]
})

// Contains non-"shortcut" suffixed key names for all options that are assigned a `globalShortcut`
// Additionally, passes boolean flag for whether partial combos should be allowed
export const shortcutkeys = new Map<string,boolean>([
    ["statwin",false],
    ["gametimerwin",false],
    ["replaynotify",false],
    ["notifycard",false],
    ["customtrigger",true]
])

const defaultuserthemelbls = {
    main: "Main",
    semi: "Semi-Rare",
    rare: "Rare",
    plat: "100%",
    set: "Set"
} as const

const defaultcolors = {
    primary: {
        main: "203e7a",
        semi: "60707a",
        rare: "663399",
        plat: "4e75c9",
        set: "ae45bd"
    },
    secondary: {
        main: "0c2a66",
        semi: "4c5c66",
        rare: "521f85",
        plat: "3a61b5",
        set: "8a2be2"
    }
} as const

export const sanconfig = {
    get defaultfiles(): { [key: string]: any } {
        const customobj = sanconfig.defaultobj("customisation")

        customobj.customicons = Object.fromEntries(sanconfig.defaulticons)
        ;(customobj.customicons as CustomIcon).plat = sanhelper.setfilepath("img","ribbon.svg")

        return Object.fromEntries(Object.entries(customobj).filter(([key]) => customfilekeys.includes(key)))
    },
    get defaulticons(): Map<string,CustomIcon> {
        const trophies: string[] = [
            sanhelper.setfilepath("img","sanlogotrophy_bronze.svg"),
            sanhelper.setfilepath("img","sanlogotrophy_silver.svg"),
            sanhelper.setfilepath("img","sanlogotrophy_gold.svg")
        ]

        return new Map<string,CustomIcon>([
            ["default",{
                logo: sanhelper.setfilepath("img","sanlogosquare.svg"),
                index: {
                    percent: 1,
                    hiddenicon: 2,
                    decoration: 1
                } as Index,
                decoration: sanhelper.setfilepath("img","sanlogotrophy.svg"),
                elems: ["unlockmsg","title","desc"],
                sselems: ["title","desc"]
            }],
            ["xqjan",{
                logo: sanhelper.setfilepath("img","steamlogonew.svg"),
                index: {
                    percent: 1,
                    hiddenicon: 2,
                    decoration: 0
                } as Index,
                decoration: null,
                elems: ["unlockmsg","title","desc"],
                sselems: ["title","desc"]
            }],
            ["steamdeck",{
                logo: null,
                decoration: sanhelper.setfilepath("img","ribbonbw.svg"),
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 1
                } as Index,
                elems: ["title","desc"],
                sselems: ["title","desc"]
            }],
            ["epicgames",{
                logo: null,
                decoration: trophies,
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 1
                } as Index,
                elems: ["title"],
                sselems: ["title"]
            }],
            ["xboxone",{
                logo: sanhelper.setfilepath("img","sanlogotrophy.svg"),
                decoration: sanhelper.setfilepath("img","s.svg"),
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 1
                },
                elems: ["unlockmsg","title","desc"],
                sselems: ["unlockmsg","title"]
            }],
            ["xbox360",{
                logo: sanhelper.setfilepath("img","sanlogotrophy_small.svg"),
                decoration: null,
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 1
                } as Index,
                elems: ["unlockmsg","title"],
                sselems: ["unlockmsg","title"]
            }],
            ["ps5",{
                logo: sanhelper.setfilepath("img","sanlogo.svg"),
                decoration: trophies,
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 1
                } as Index,
                elems: ["title","desc"],
                sselems: ["title","desc"]
            }],
            ["ps4",{
                logo: sanhelper.setfilepath("img","sanlogo.svg"),
                decoration: trophies,
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 2
                } as Index,
                elems: ["unlockmsg","title"],
                sselems: ["unlockmsg","title"]
            }],
            ["ps3",{
                logo: null,
                decoration: trophies,
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 2
                } as Index,
                elems: ["unlockmsg","title"],
                sselems: ["unlockmsg","title"]
            }],
            ["windows",{
                logo: sanhelper.setfilepath("img","sanlogotrophy.svg"),
                decoration: null,
                index: {
                    percent: 2,
                    hiddenicon: 2,
                    decoration: 1
                } as Index,
                elems: ["unlockmsg","title","desc"],
                sselems: ["unlockmsg","title","desc"]
            }],
            ["gfwl",{
                logo: sanhelper.setfilepath("img","sanlogotrophy_small.svg"),
                decoration: null,
                index: {
                    percent: 1,
                    hiddenicon: 1,
                    decoration: 1
                } as Index,
                elems: ["unlockmsg","title"],
                sselems: ["unlockmsg","title"]
            }],
            ["os",{
                logo: null,
                decoration: null,
                index: null,
                elems: null,
                sselems: null
            }]
        ])
    },
    defaultobj: (objtype: "config" | "customisation",props?: { id: number, imgpath: string, target: { width: number, height: number }, width: number, height: number } | NotifyType): Config | Customisation => {
        if (objtype === "config" && typeof props === "object") {
            const { id, imgpath, target, width, height } = props!

            const obj: Config = {
                lang: "english",
                desktop: false,
                startwin: false,
                startmin: false,
                nohwa: false,
                litemode: false,
                rarity: 10,
                semirarity: 25,
                soundonly: false,
                extwin: false,
                extwinframerate: 60,
                extwinshow: true,
                extwinpos: {
                    x: 0,
                    y: 0
                },
                extwinnotify: true,
                audiosrc: "notify",
                nowtracking: true,
                nowtrackingscale: 100,
                nowtrackingpos: "bottomright",
                shortcuts: false,
                steamss: false,
                screenshots: "off",
                ssmode: "screen",
                hdrmode: false,
                monitor: id,
                monitors: [] as Monitor[],
                lastknownmonitorlbl: "",
                ssdelay: 0,
                ovpath: imgpath,
                imgpath: imgpath,
                noanim: false,
                nvda: false,
                tooltips: true,
                notifydebug: false,
                pollrate: 250,
                width: target.width,
                height: target.height,
                x: Math.round((width / 2) - (target.width / 2)),
                y: Math.round((height / 2) - (target.height / 2)),
                usecustomfiles: false,
                norestartdialog: false,
                noupdatedialog: false,
                noiconcache: false,
                exclusions: [],
                inclusionlist: false,
                logtype: "san",
                ssalldetails: [
                    "steamdeck",
                    "epicgames",
                    "xbox360",
                    "ps5",
                    "ps4",
                    "ps3",
                    "windows",
                    "gfwl"
                ],
                webhooks: false,
                webhookmain: true,
                webhooksemi: true,
                webhookrare: true,
                webhookplat: true,
                webhookset: true,
                webhooktest: false,
                webhookurl: "",
                webhooklaststatus: "",
                webhookspoilers: false,
                webhookembedcolormain: `#${defaultcolors.primary.main}`,
                webhookembedcolorsemi: `#${defaultcolors.primary.semi}`,
                webhookembedcolorrare: `#${defaultcolors.primary.rare}`,
                webhookembedcolorplat: `#${defaultcolors.primary.plat}`,
                webhookembedcolorset: `#${defaultcolors.primary.set}`,
                webhookappid: false,
                // discord: {
                //     userid: "",
                //     avatarurl: "",
                //     webhookurl: ""
                // },
                steamlang: false,
                maxsteamlangretries: 10,
                showsystrayopts: false,
                statwin: false,
                statwinpos: {
                    width: 250,
                    height: 500,
                    x: 0,
                    y: 0
                },
                statwinmaxdisplay: "max",
                statwinmaxcustom: 1,
                statwinnospoilers: true,
                statwinshortcut: "CTRL+SHIFT+O",
                statwinaot: false,
                statwinopacity: false,
                statwindisplaymode: "locked",
                statwintype: "default",
                statwinunlockonly: false,
                statwinunlockonlydisplaytime: 10,
                statwinunlockonlysync: false,
                raemus: [],
                retroarchpath: "",
                dolphinpath: "",
                pcsx2path: "",
                duckstationpath: "",
                ppsspppath: "",
                flycastpath: "",
                rauser: "",
                rakey: "",
                rauseemudir: false,
                raui: false,
                exportachdata: false,
                colorprofile: "none",
                replaynotifyshortcut: "CTRL+SHIFT+BACKSPACE",
                customtrigger: false,
                customtriggershortcut: "ALT+SHIFT+F10",
                customtriggerdelay: 0,
                customtriggerusedisplaytime: false,
                trophymode: false,
                lognum: 1,
                notifymax: 1,
                notifyspace: -25,
                audiocooldown: 1000,
                ssext: "png",
                notifylinemode: "max",
                notifyoverflow: "ellipsis",
                ssaddtosteam: false,
                backuppath: "",
                gametimerwin: false,
                gametimerwinpos: {
                    width: 250,
                    height: 100,
                    x: 0,
                    y: 0
                },
                gametimerwinshortcut: "CTRL+SHIFT+G",
                gametimerwinaot: false,
                gametimerwinopacity: false,
                noshortcuts: false,
                workerdebug: false,
                logresourceusage: false,
                uimode: "advanced",
                setplat: true,
                plugins: false,
                notifycard: false,
                notifycardshortcut: "CTRL+SHIFT+P",
                notifycardclick: false,
                customisation: {
                    main: {} as Customisation,
                    semi: {} as Customisation,
                    rare: {} as Customisation,
                    plat: {} as Customisation,
                    set: {} as Customisation
                }
            }

            return obj
        } else {
            const customobj: Customisation = {
                soundmode: "file",
                soundfile: "",
                sounddir: "",
                volume: 100,
                preset: "default",
                displaytime: 10,
                scale: 100,
                bgstyle: "solid",
                gradientangle: 90,
                bgimg: "",
                bgachicon: false,
                bgimgbrightness: 100,
                brightness: 100,
                blur: 0,
                roundness: 25,
                fontsize: 100,
                usecustomfontsizes: false,
                unlockmsgfontsize: 100,
                titlefontsize: 100,
                descfontsize: 100,
                opacity: 100,
                glow: false,
                glowcolor: "#8a2be2",
                glowsize: 50,
                glowx: 0,
                glowy: 0,
                glowanim: "off",
                glowspeed: 50,
                glowrarity: false,
                glowcolorbronze: "#a05526",
                glowcolorsilver: "#828282",
                glowcolorgold: "#b4904a",
                mask: false,
                maskimg: sanhelper.setfilepath("img","san_trophy_mask.png"),
                useoutline: false,
                outline: "solid",
                outlinecolor: "#8a2be2",
                outlinewidth: 50,
                fontcolor: "#ffffff",
                usecustomfontcolors: false,
                unlockmsgfontcolor: "#ffffff",
                titlefontcolor: "#ffffff",
                descfontcolor: "#ffffff",
                fontoutline: false,
                fontoutlinecolor: "#000000",
                fontoutlinescale: 1,
                fontshadow: false,
                fontshadowcolor: "#000000",
                fontshadowscale: 1.5,
                fontshadowx: 0,
                fontshadowy: 0,
                iconroundness: 0,
                usegameicon: false,
                gameicontype: "icon",
                usecustomimgicon: false,
                customimgicon: sanhelper.setfilepath("img","sanlogosquare.svg"),
                customicons: {},
                showdecoration: false,
                pos: "bottomcenter",
                usecustompos: false,
                custompos: {
                    x: 0,
                    y: 0
                },
                animdir: "up",
                ovpos: "bottomcenter",
                ovmatch: false,
                ovx: 0,
                ovy: 0,
                primarycolor: "",
                secondarycolor: "",
                tertiarycolor: "#ffffff",
                gameart: "",
                shortcut: "",
                customfont: "",
                showhiddenicon: true,
                replacelogo: false,
                hiddenicon: "",
                previewhiddenicon: false,
                usepercent: false,
                elems: [
                    "unlockmsg",
                    "title",
                    "desc"
                ],
                sselems: [
                    "title",
                    "desc"
                ],
                elemsmatch: false,
                hiddeniconpos: 2,
                sshiddeniconpos: 2,
                decorationpos: 1,
                ssdecorationpos: 1,
                percentbadge: false,
                sspercentbadge: false,
                percentbadgepos: "bottomcenter",
                sspercentbadgepos: "bottomcenter",
                percentbadgecolor: `#${sanhelper.settypevalue(props as NotifyType,defaultcolors.primary)}`,
                sspercentbadgecolor: `#${sanhelper.settypevalue(props as NotifyType,defaultcolors.primary)}`,
                percentbadgefontsize: 100,
                sspercentbadgefontsize: 100,
                percentbadgefontcolor: "#ffffff",
                sspercentbadgefontcolor: "#ffffff",
                percentbadgeroundness: 50,
                sspercentbadgeroundness: 50,
                percentbadgex: 0,
                sspercentbadgex: 0,
                percentbadgey: 0,
                sspercentbadgey: 0,
                percentbadgeimg: false,
                sspercentbadgeimg: false,
                percentbadgeimgbronze: sanhelper.setfilepath("img","sanlogotrophy_bronze.svg"),
                sspercentbadgeimgbronze: sanhelper.setfilepath("img","sanlogotrophy_bronze.svg"),
                percentbadgeimgsilver: sanhelper.setfilepath("img","sanlogotrophy_silver.svg"),
                sspercentbadgeimgsilver: sanhelper.setfilepath("img","sanlogotrophy_silver.svg"),
                percentbadgeimggold: sanhelper.setfilepath("img","sanlogotrophy_gold.svg"),
                sspercentbadgeimggold: sanhelper.setfilepath("img","sanlogotrophy_gold.svg"),
                synctheme: false,
                ssdisplay: false,
                iconanim: props !== "main",
                ssenabled: true,
                iconscale: 100,
                iconshadowcolor: "#ffb84e99",
                iconanimcolor: "#ffb84e",
                logoscale: 100,
                decorationscale: 100,
                showiconborder: false,
                iconborderimg: sanhelper.setfilepath("img","saniconborder.png"),
                iconborderpos: "front",
                iconborderscale: 100,
                iconborderx: 0,
                iconbordery: 0,
                iconborderrarity: false,
                iconborderimgbronze: sanhelper.setfilepath("img","saniconborder_bronze.png"),
                iconborderimgsilver: sanhelper.setfilepath("img","saniconborder_silver.png"),
                textvspace: 0,
                decorationshadow: true,
                usecustomtext: false,
                customtextunlockmsg: "",
                customtexttitle: "",
                customtextdesc: "",
                customtextnotifycardprogresslbl: "",
                scrollrepeat: 1,
                notifycardprogresslblfontcolor: "#ffffff",
                notifycardprogressnumfontcolor: "#ffffff",
                notifycardshortcutbtncolor: "#bbbbbb",
                notifycardshortcutbtnkeycolor: "#dddddd",
                notifycardshortcutbtnfontcolor: "#161616",
                notifycardcustomkeys: false,
                notifycardcombolen: "3",
                notifycardkeyimg1: sanhelper.setfilepath("img","keys/_ctrl.svg"),
                notifycardkeyimg2: sanhelper.setfilepath("img","keys/_shift.svg"),
                notifycardkeyimg3: sanhelper.setfilepath("img","keys/p.svg"),
                usertheme: [] as UserTheme[]
            }

            return customobj
        }
    },
    defaultcustomobj: (customobj: Customisation,type: NotifyType) => {
        return {
            primarycolor: `#${sanhelper.settypevalue(type,defaultcolors.primary)}`,
            secondarycolor: `#${sanhelper.settypevalue(type,defaultcolors.secondary)}`,
            shortcut: `CTRL+SHIFT+${sanhelper.settypevalue<number | string>(type,{ main: 1, semi: "W", rare: 2, plat: 3, set: "S" })}`,
            elems: sanconfig.defaulticons.get(customobj.preset)!.elems,
            usertheme: [{
                id: 0,
                label: `Default ${sanhelper.settypevalue(type,defaultuserthemelbls)}`,
                icon: sanhelper.setfilepath("img","sanlogotrophy.svg"),
                customisation: {} as Customisation,
                enabled: true
            }] as UserTheme[]
        }
    },
    create: (validate?: boolean): Config => {
        // When calling from renderer, it cannot access the `screen` API - so create a dummy object to bypass
        const dummyscreen: DefaultBounds = {
            id: 0,
            bounds: {
                width: 1050,
                height: 750
            },
            scaleFactor: 1
        }

        process.type === "browser" && Store.initRenderer()
        
        const { id, bounds: { width, height }, scaleFactor }: Electron.Display | DefaultBounds = process.type === "browser" ? screen.getPrimaryDisplay() : dummyscreen
        const target = {
            width: Math.round(1050 / scaleFactor),
            height: Math.round(750 / scaleFactor)
        }

        const imgpath = path.join(process.env[process.platform === "linux" ? "HOME" : "userprofile"]!,"Pictures",`Steam Achievement Notifier (V${sanhelper.version})`).replace(/\\/g,"/")

        const props = { id, imgpath, target, width, height }
        const obj = sanconfig.defaultobj("config",props) as Config

        validate && sanconfig.validateconfigobj(obj)

        for (const type in obj.customisation) {
            const customobj = sanconfig.defaultobj("customisation",type as NotifyType) as Customisation

            if (validate) sanconfig.validateconfigobj(customobj,type as NotifyType)

            if (!validate) {
                sanconfig.defaulticons.forEach((value: CustomIcon,key: string) => {
                    customobj.customicons[key] = value
                    sanhelper.plattype(type as NotifyType) && (customobj.customicons.plat = sanhelper.setfilepath("img","ribbon.svg"))
                })

                Object.assign(customobj,sanconfig.defaultcustomobj(customobj,type as NotifyType))

                customobj.usertheme[0].customisation = { ...customobj as any }
                delete (customobj.usertheme[0].customisation as any).usertheme

                obj.customisation[type] = customobj
            }
        }

        return obj
    },
    get: (watch?: boolean): Store<Config> => new SANStore<Config>({
        cwd: sanhelper.appdata,
        watch: watch || false
    }),
    validateconfigkeys: async (configkeys: string[],objkeys: string[],obj: Config | Customisation,type?: string) => {
        const config = sanconfig.get()
        const log = (await import("./log")).log
        
        for (const key of objkeys) {
            if (!configkeys.includes(key)) {
                log.write("WARN",`"${key}" missing in ${type ? `"customisation.${type}"` : "config"}`)

                try {
                    config.set(type ? `customisation.${type}.${key}` : key,obj[key as string])
                    log.write("INFO",`"${key}" written to ${type ? `"customisation.${type}"` : "config"} successfully`)
                } catch (err) {
                    log.write("ERROR",`Error writing missing "${key}" key to config: ${err as Error}`)
                }
            }

            const ssalldetails = "ssalldetails"

            if (!type && key === ssalldetails) {
                for (const id of obj[key] as any) {
                    if (!config.get(key).includes(id)) {
                        log.write("WARN",`"${id}" missing in "config.${ssalldetails}"`)
                        
                        try {
                            config.set(ssalldetails,obj[key as string])
                            log.write("INFO",`"${id}" written to "config.${ssalldetails}" successfully`)
                        } catch (err) {
                            log.write("ERROR",`Error writing missing "${id}" key to "config.${ssalldetails}": ${err as Error}`)
                        }
                    }
                }
            }
        }

        const missingfiles = await sanconfig.validatefiles(config,objkeys,type as NotifyType | undefined)
        missingfiles.size && sanconfig.resetmissingfiles(missingfiles,config,log)
    },
    linkset: async (config: Store<Config>,defaultset?: Customisation) => {
        defaultset ||= sanconfig.create().customisation.set.usertheme[0].customisation as Customisation // Each "plat" Theme stores its "set" customisation in `theme.set` - `customisation.set.usertheme` mirrors that key

        const platthemes = (config.get(`customisation.plat.usertheme`) ?? []) as UserTheme[]

        platthemes.forEach((theme,i) => {
            const legacy = (theme as any).settheme as Customisation | undefined

            if (legacy) {
                !theme.set && config.set(`customisation.plat.usertheme.${i}.set`,legacy)
                config.delete(`customisation.plat.usertheme.${i}.settheme` as any)
            }

            !theme.set && !legacy && config.set(`customisation.plat.usertheme.${i}.set`,{ ...defaultset })
        })

        const linked = (config.get(`customisation.plat.usertheme`) as UserTheme[]).map(theme => {
            const customisation = { ...defaultset, ...theme.set } as Customisation
            delete (customisation as any).usertheme

            for (const key of settingslvlkeys) {
                delete (customisation as any)[key]
            }

            return { id: theme.id, label: theme.label, icon: theme.icon, customisation, enabled: theme.enabled, userthemedir: theme.userthemedir } as UserTheme
        })

        config.set(`customisation.set.usertheme`,linked)
    },
    validatecustomicons: async (type: NotifyType) => {
        const config = sanconfig.get()
        const log = (await import("./log")).log
        const defaulticons = new Map<string,CustomIcon | string>(sanconfig.defaulticons)

        const customicons = config.get(`customisation.${type}.customicons`) as { [key: string]: any }
        const userthemes = config.get(`customisation.${type}.usertheme`) as UserTheme[]

        sanhelper.plattype(type) && defaulticons.set("plat",sanhelper.setfilepath("img","ribbon.svg"))

        const defaulticonkeys = Array.from(defaulticons.keys())
        const customiconkeys = Object.keys(customicons)

        const filter = (objkeys: string[]) => defaulticonkeys.filter(key => !objkeys.includes(key))
        const createnewkeys = (obj: { [key: string]: any },type: string) => {
            return filter(customiconkeys).map(key => {
                log.write("WARN",`"${key}" preset missing from default icons for ${type}`)

                return Object.assign(obj,{
                    ...obj,
                    [key]: defaulticons.get(key)
                })
            })
        }

        if (filter(customiconkeys).length) {
            try {
                config.set(`customisation.${type}.customicons`,createnewkeys(customicons,`"${type}" config`).find(obj => obj))
                log.write("INFO",`Default icons for "${type}" updated successfully`)
            } catch (err) {
                log.write("ERROR",`Error updating default icons for "${type}": ${err}`)
            }
        }

        const missingfiles = await sanconfig.validatefiles(config,["customicons"],type as NotifyType | undefined)
        missingfiles.size && sanconfig.resetmissingfiles(missingfiles,config,log)

        const { customisation } = sanconfig.create()
        const defaultkeys = Object.keys(customisation[type]).filter(key => key !== "usertheme" && !settingslvlkeys.includes(key as keyof Customisation))

        // Prevents re-validating missing filepaths in "set" userthemes on every launch
        if (type === "plat") {
            const defaultset = customisation.set.usertheme[0].customisation as Customisation
            const defaultsetkeys = Object.keys(defaultset).filter(key => key !== "usertheme" && !settingslvlkeys.includes(key as keyof Customisation))
            const userthemes = (config.get("customisation.plat.usertheme") ?? []) as UserTheme[]

            for (const [i,theme] of userthemes.entries()) {
                if (!theme.set) continue
                await sanconfig.validateconfigkeys(Object.keys(theme.set),defaultsetkeys,defaultset,`plat.usertheme.${i}.set`)
            }
        }

        // Link the default "set" customisation to any "plat" Theme saved before "set" `NotifyType` existed
        sanhelper.plattype(type) && await sanconfig.linkset(config,customisation.set.usertheme[0].customisation as Customisation)

        userthemes.forEach((theme,i) => {
            if (type === "set") return // "set" validation already handled by `sanconfig.linkset()` above

            const userthemecustomicons = theme.customisation!.customicons
            const userthemeiconkeys = Object.keys(userthemecustomicons)

            if (filter(userthemeiconkeys).length) {
                try {
                    config.set(`customisation.${type}.usertheme.${i}.customisation.customicons`,createnewkeys(userthemecustomicons,`"${theme.label}" User Theme`).find(obj => obj))
                    log.write("INFO",`Default icons for "${theme.label}" User Theme updated successfully`)
                } catch (err) {
                    log.write("ERROR",`Error updating default icons for "${theme.label}" User Theme: ${err}`)
                }
            }

            // Validate all previously saved User Themes, and add new keys with default values if missing
            const themekeys = Object.keys(theme.customisation!)
            sanconfig.validateconfigkeys(themekeys,defaultkeys,customisation[type],`${type}.usertheme.${i}.customisation`)
        })
    },
    validatefiles: async (config: Store<Config>,keys: string[],type?: NotifyType) => {
        const files = new Map<string[],string>([])

        for (const key of keys) {
            if ((sanconfig.defaultfiles as Object).hasOwnProperty(key)) {
                const value = config.get(type ? `customisation.${type}.${key}` : key)
    
                if (value) {
                    if (typeof value === "object" && key === "customicons") {
                        const valueobj = value as { [key: string]: any }
    
                        for (const preset in valueobj) {
                            const presetobj = valueobj[preset] as { [key: string]: any }

                            if (typeof presetobj === "string") {
                                preset === "plat" && files.set([`${key}.${preset}`,`customisation.${type}.${key}.${preset}`],presetobj)
                            } else {
                                for (const icontype in presetobj) {
                                    ["logo","decoration"].forEach(id => icontype === id && valueobj[preset][icontype] && files.set([`${key}.${preset}.${icontype}`,`customisation.${type}.${key}.${preset}.${icontype}`],valueobj[preset][icontype]))
                                }
                            }
                        }
                    } else {
                        files.set([key,type ? `customisation.${type}.${key}` : key],value as string)
                    }
                }
            }
        }

        // If the value is an Array, return the key plus the index of the missing file appended to the key string. If it's a string, just return as normal
        return new Map(Array.from(files).flatMap(([key,value]) => Array.isArray(value) ? value.map((file,i) => !fs.existsSync(file) ? [[`${key[0]}.${i}`,`${key[1]}.${i}`],file] : null).filter((entry): entry is [string[],string] => !!entry) : !fs.existsSync(value) ? [[key,value]] : []))
    },
    resetmissingfiles: (files: Map<string[],string>,config: Store<Config>,log: any) => files.forEach((value,key) => {
        log.write("WARN",`"${value}" does not exist, but is currently in use by "${key[1]}" - resetting to default...`)

        try {
            const defaultfile = key[0].split(".").map(key => isNaN(Number(key)) ? key : Number(key)).reduce((acc:any,key) => acc[key],sanconfig.defaultfiles)
            config.set(key[1],defaultfile)
            log.write("INFO",`"${key[1]}" reset to "${defaultfile}" successfully`)
        } catch (err) {
            log.write("ERROR",`Unable to reset "${key}" to default value: ${err as Error}`)
        }
    }),
    validateconfigobj: async (obj: Config | Customisation,type?: NotifyType) => {
        const config = sanconfig.get()
        const customisation = `customisation.${type}`

        // Creates new notification type object in config if missing
        if (type && !config.get(customisation)) {
            const customobj = sanconfig.defaultobj("customisation",type) as Customisation
            
            Object.assign(customobj,sanconfig.defaultcustomobj(customobj,type))
            
            customobj.usertheme[0].customisation = { ...customobj as any }
            delete (customobj.usertheme[0].customisation as any).usertheme
            
            config.set(customisation,customobj)
        }

        const configkeys = Object.keys(!type ? config.store : config.get(`customisation.${type}`))
        const objkeys = Object.keys(obj)
        const keys = !type ? configfilekeys : customfilekeys

        for (const key of keys) {
            sanconfig.defaultfiles[key] = obj[key]
        }

        await sanconfig.validateconfigkeys(configkeys,objkeys,obj,type)
        type && await sanconfig.validatecustomicons(type)
    },
    get defaultextwins(): Record<ExtWins,ExtWinConfig> {
        const config = sanconfig.get()
        const { statwinpos, statwintype, gametimerwinpos } = config.store
        
        return {
            ext: {
                wintitle: "Stream Notifications",
                width: 300,
                height: 50,
                minWidth: 125,
                minHeight: 50,
            },
            stat: {
                wintitle: "Achievement Stats Overlay",
                width: statwinpos?.width ?? 250,
                height: statwinpos?.height ?? (statwintype === "progressbar" ? 111 : 500),
                minWidth: 250,
                minHeight: statwintype === "progressbar" ? 111 : 300,
            },
            gametimer: {
                wintitle: "Game Completion Timer",
                width: gametimerwinpos?.width ?? 250,
                height: gametimerwinpos?.height ?? 100,
                minWidth: 250,
                minHeight: 100,
            }
        }
    }
}