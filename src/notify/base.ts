import { ipcRenderer } from "electron"
import path from "path"
import fs from "fs"
import { pathToFileURL } from "url"

window.addEventListener("unhandledrejection",event => ipcRenderer.send("notifyfailed",event.reason as Error))
window.addEventListener("error",event => ipcRenderer.send("notifyfailed",event.error as Error))

const imgs = [document.getElementById("achicon")] as HTMLImageElement[]

const hiddenelems = [
    "steamdeck",
    "epicgames",
    "ps5"
]

let notifyid: number = -1
let carddata: { title: string, desc: string, icon: string, gameicon: string, notifycardprogresslbl: string, notifycardprogressnum: string, keyimgs: string[] | null } | null = null
const paused = new Set<CSSAnimation>()

const notifyhelper = {
    appendcss: (preset: string) => {
        document.querySelector(`link#${preset}css`)! && document.querySelector(`link#${preset}css`)!.remove()
    
        const link = document.createElement("link")
        link.id = `${preset}css`
        link.rel = "stylesheet"
        link.href = path.join(__dirname,"presets",preset,"styles.css")
    
        return link
    },
    cssurl: (url: string) => `url("${url.replace(/\\/g,"/").replace(/"/g,"%22")}")`,
    get audioextensions(): string[] {
        return [
            ".wav",
            ".mp3",
            ".ogg",
            ".aac"
        ]
    },
    getaudiofile: (mode: "file" | "folder",filepath: string) => {
        if (mode === "file") return filepath
    
        const sounddir = filepath as string || path.join(__dirname,"..","sound")
        const dirfiles = fs.readdirSync(sounddir)
        const valid: (string | null)[] = []
    
        for (const file of dirfiles) {
            const filepath = path.join(sounddir,file).replace(/\\/g,"/")
            notifyhelper.audioextensions.includes(path.extname(file)) && fs.statSync(filepath).size && valid.push(filepath)
        }
    
        !valid.length && valid.push(null)
    
        return valid[Math.floor(Math.random() * valid.length)]
    },
    playaudio: (customisation: Customisation, iswebview: "customiser" | "sspreview" | "ss" | null, skipaudio: boolean | undefined, type: NotifyType) => {
        if (iswebview || skipaudio) return
    
        const audio = document.querySelector("audio")!
        audio.src = notifyhelper.getaudiofile(customisation.soundmode,customisation[`sound${customisation.soundmode === "file" ? "file" : "dir"}`]) || `../sound/notify${(type !== "main" && type !== "semi") ? `_${type === "set" ? "plat" : type}` : ""}.wav`
        audio.volume = customisation.volume / 100
        audio.play()
    },
    convertICO: async (file: string,tempdir: string) => {
        if (path.extname(file) !== ".ico") return file

        // "gameicon.png" should always exist here, as it is written to "./temp" in `trackwin.ts`
        const iconpng = path.join(tempdir,"gameicon.png").replace(/\\/g,"/")
        if (fs.existsSync(iconpng)) return iconpng

        return null
    },
    checkimgload: (imgs: HTMLImageElement[]): boolean => {
        for (const img of imgs) {
            if (!img) return true
            if (!img.complete) return false
            console.log(`"${img.id}" loaded`)
        }
    
        return true
    },
    checkreadystate: (status: "ready" | "failed",obj: Info,imgs: HTMLImageElement[],res: Res): NodeJS.Timeout | void => {
        if (document.readyState !== "complete") return setTimeout(() => notifyhelper.checkreadystate(status,obj,imgs,res),250)
        if (!notifyhelper.checkimgload(imgs)) return setTimeout(() => notifyhelper.checkreadystate(status,obj,imgs,res),250)

        const { customisation, iswebview, skipaudio, info: { type, id } } = obj
        if (iswebview === "customiser" || iswebview === "sspreview") return

        ipcRenderer.send(`notify${status}`,...(status === "failed" ? [res.msg,obj.info.id,obj.info.apiname] : [res]))
        status === "ready" && ipcRenderer.sendToHost(`sscapture_${id}`)
    
        return notifyhelper.playaudio(customisation,iswebview,skipaudio,type)
    },
    setcustomisations: (customisation: Customisation,percent: PercentInfo,iswebview: "customiser" | "sspreview" | "ss" | null,appid: number,steampath: string,steam3id: number,hqicon: string,temp: string,percentimg: "bronze" | "silver" | "gold",gamearticon: string,gameartlibhero: string,gameartlogo: string,icon: string,ra?: boolean): Promise<HTMLImageElement[] | null> => {
        return new Promise<HTMLImageElement[] | null>(async (resolve,reject) => {
            const fontloader = document.getElementById("fontloader")
            fontloader && fontloader.remove()
            
            if (customisation.customfont) {   
                const style = document.createElement("style")
                style.id = "fontloader"
                style.textContent = `@font-face {\n\tfont-family: "customfont";\n\tsrc: url("${customisation.customfont}");\n\t}\n\n.wrapper#achcont > .wrapper#achcontent,\n.wrapper#notifycard {\n\tfont-family: "customfont" !important;\n\t}`
                document.head.appendChild(style)
            }

            const getpercent = (trophies?: { bronze: string | number, silver: string | number, gold: string | number }): string | number => {
                if (!trophies) return 100 - Math.round(percent.value / 5) * 5
                return percent.value > percent.semirarity ? trophies.bronze : (percent.value <= percent.semirarity && percent.value > percent.rarity ? trophies.silver : trophies.gold)
            }

            const getcustomicon = (type: "logo" | "decoration"): string => {
                const preseticons = customisation.customicons[customisation.preset] as CustomIcon
                if (preseticons.decoration && customisation.replacelogo) type = "decoration"

                const icon = preseticons[type]
                if (!icon) return ""

                if (Array.isArray(icon)) return `url('${getpercent({ bronze: icon[0],silver: icon[1],gold: icon[2] })}')`

                return `url('${icon}')`
            }
        
            iswebview === "customiser" && (customisation.scale = 100)
    
            const preloadimgs: HTMLImageElement[] = []
            const imgerrors: string[] = []
    
            const getpreloadimgurl = async (type: "bgstyle" | "usegameicon",icon: string,libhero: string,logo: string) => {
                const preloadimg = document.createElement("img")
                const url = (type === "bgstyle" && customisation.bgstyle === "bgimg") ? (customisation.bgimg || "../img/sanimgbg.png") : type === "bgstyle" ? libhero : (customisation.gameicontype === "icon" ? icon : logo)
                
                const convertedicon = (await notifyhelper.convertICO(url,temp)) || (type === "bgstyle" ? libhero : (customisation.gameicontype === "icon" ? icon : logo))
                preloadimg.id = `${type}url`
                preloadimg.src = convertedicon
    
                preloadimgs.push(preloadimg)
    
                return convertedicon
            }

            const bgimgurl: string | null = (customisation.bgstyle === "gameart" || customisation.bgstyle === "bgimg") ? (customisation.bgstyle === "bgimg" && customisation.bgachicon ? icon : await getpreloadimgurl("bgstyle",gamearticon,gameartlibhero,gameartlogo)) : null
            const gameiconurl: string | null = customisation.usecustomimgicon ? customisation.customimgicon : (customisation.usegameicon ? (ra ? gamearticon : (appid ? await getpreloadimgurl("usegameicon",gamearticon,gameartlibhero,gameartlogo) : "../img/gameicon.png")) : null)
    
            gameiconurl && ((document.getElementById("achicon")! as HTMLImageElement)!.src = gameiconurl)

            const ss = (iswebview && !customisation.elemsmatch && iswebview.startsWith("ss")) ? "ss" : ""

            const badgepos = (pos: string) => {
                const scale = customisation.scale / 100
                const badge = {
                    x: customisation[`${ss}percentbadgex`] * scale,
                    y: customisation[`${ss}percentbadgey`] * scale
                }

                const positions: { [key: string]: { x: string, y: string } } = {
                    "topleft": { x: "20%", y: "10%" },
                    "topcenter": { x: "50%", y: "10%" },
                    "topright": { x: "80%", y: "10%" },
                    "bottomleft": { x: "20%", y: "90%" },
                    "bottomcenter": { x: "50%", y: "90%" },
                    "bottomright": { x: "80%", y: "90%" }
                }

                const { x, y } = positions[pos] || positions["bottomcenter"]

                return {
                    x: `calc(${x} + ${badge.x}px) calc(${100 - parseInt(x)}% - ${badge.x}px)`,
                    y: `calc(${y} + ${badge.y}px) 0`
                }
            }

            // // Increases font-size value if being used in a screenshot `webview` to better match on-screen font-size
            // const fontsizescalefactor = iswebview && iswebview !== "customiser" ? 1.0075 : 1

            const properties = new Map<string,string>([
                ["--displaytime",`${customisation.displaytime}s`],
                ["--scale",`${customisation.scale / 100}`],
                ["--gradientangle",`${customisation.gradientangle}deg`],
                ["--bgimg",`url('${bgimgurl}')`],
                ["--bgimgbrightness",`${customisation.bgimgbrightness}%`],
                ["--brightness",`${customisation.brightness}%`],
                ["--roundness",`${(customisation.roundness / 4) * (customisation.scale / 100)}px`],
                ["--fontsize", `${customisation.usecustomfontsizes ? 1 : customisation.fontsize / 100}`],
                ["--opacity", `${customisation.opacity / 100}`],
                ["--iconroundness",customisation.iconroundness === 100 ? "50%" : `${(customisation.iconroundness / 6) * (customisation.scale / 100)}px`],
                ["--fontoutline",customisation.fontoutline ? `${(customisation.scale / 100) * customisation.fontoutlinescale}px ${customisation.fontoutlinecolor}` : "none"],
                ["--fontshadow",customisation.fontshadow ? `drop-shadow(${customisation.fontshadowx}px ${customisation.fontshadowy}px ${(customisation.scale / 100) * customisation.fontshadowscale}px ${customisation.fontshadowcolor}) `.repeat(3) : "none"],
                ["--logo",getcustomicon("logo")],
                ["--decoration",getcustomicon("decoration")],
                ["--notifycarddecoration",getcustomicon("decoration") || getcustomicon("logo")],
                ["--decorationdisplaytype","block"],
                ["--gs",customisation.usepercent ? (percent.isplat ? "100" : percent.value.toFixed(1)) : `${getpercent()}`],
                ["--unit",customisation.usepercent ? "%" : (customisation.preset === "epicgames" ? " XP" : (customisation.preset === "xbox360" || customisation.preset === "gfwl" ? "G" : ""))],
                ["--raritycolor",`${percent.value > percent.semirarity ? "#a05526" : (percent.value <= percent.semirarity && percent.value > percent.rarity ? "#828282" : "#b4904a")}`],
                ["--hiddenicon",`url('${customisation.hiddenicon || "../icon/lock.svg"}')`],
                ["--glow",customisation.glow ? `drop-shadow(${(customisation.glowx * (customisation.scale / 100)) / 10}px ${(customisation.glowy * (customisation.scale / 100)) / 10}px var(--glowsize) var(--glowcolor))` : "none"],
                ["--glowsize",`${(customisation.glowsize / 100) * 0.6}rem`],
                ["--glowcolor",customisation.glowrarity ? (percent.value > percent.semirarity ? customisation.glowcolorbronze : (percent.value <= percent.semirarity && percent.value > percent.rarity ? customisation.glowcolorsilver : customisation.glowcolorgold)) : customisation.glowcolor],
                ["--glowanim",customisation.glow && customisation.glowanim !== "off" ? `${customisation.glowanim} calc(var(--transition) * var(--glowspeed)) linear infinite` : "none"],
                ["--glowspeed",`${customisation.glowspeed}`],
                ["--blur",`${customisation.blur * (iswebview === "customiser" ? 1 : customisation.scale / 100) / 50}px`],
                ["--mask",customisation.mask ? `url('${customisation.maskimg}') center / cover no-repeat` : "none"],
                ["--outline",customisation.useoutline ? customisation.outline : "none"],
                ["--outlinecolor",customisation.outlinecolor],
                ["--outlinewidth",`${(customisation.outlinewidth / 25) * (customisation.scale / 100)}px`],
                ["--badgeposx",badgepos(customisation[`${ss}percentbadgepos`]).x],
                ["--badgeposy",badgepos(customisation[`${ss}percentbadgepos`]).y],
                ["--badgecolor",customisation[`${ss}percentbadgecolor`]],
                ["--badgefontcolor",customisation[`${ss}percentbadgefontcolor`]],
                ["--badgesize",`${(customisation[`${ss}percentbadgefontsize`] / 10) * (customisation.scale / 100)}px`],
                ["--badgeroundness",customisation[`${ss}percentbadgeroundness`] === 100 ? "50%" : `${(customisation[`${ss}percentbadgefontsize`] / 4) / (customisation[`${ss}percentbadgeroundness`] / 10)}px`],
                ["--badgeimg",customisation[`${ss}percentbadgeimg`] ? (`url('${customisation[`${ss}percentbadgeimg${percentimg}`]}')` || `url('../img/sanlogotrophy.svg')`) : "none"],
                ["--iconscale",`${customisation.iconscale / 100}`],
                ["--iconshadowcolor",`${customisation.iconshadowcolor}`],
                ["--iconanimcolor",`${customisation.iconanimcolor}`],
                ["--logoscale",`${customisation.logoscale / 100}`],
                ["--decorationscale",`${customisation.decorationscale / 100}`],
                ["--unlockmsgfontsize",`${(customisation.usecustomfontsizes ? customisation.unlockmsgfontsize : customisation.fontsize) / 100}`],
                ["--titlefontsize",`${(customisation.usecustomfontsizes ? customisation.titlefontsize : customisation.fontsize) / 100}`],
                ["--descfontsize",`${(customisation.usecustomfontsizes ? customisation.descfontsize : customisation.fontsize) / 100}`],
                ["--unlockmsgfontcolor",`${customisation.usecustomfontcolors ? customisation.unlockmsgfontcolor : customisation.fontcolor}`],
                ["--titlefontcolor",`${customisation.usecustomfontcolors ? customisation.titlefontcolor : customisation.fontcolor}`],
                ["--descfontcolor",`${customisation.usecustomfontcolors ? customisation.descfontcolor : customisation.fontcolor}`],
                ["--notifycardprogresslblfontcolor",`${customisation.usecustomfontcolors ? customisation.notifycardprogresslblfontcolor : customisation.fontcolor}`],
                ["--notifycardprogressnumfontcolor",`${customisation.usecustomfontcolors ? customisation.notifycardprogressnumfontcolor : customisation.fontcolor}`],
                ["--iconborder",customisation.showiconborder ? `url('${(!customisation.iconborderrarity ? customisation.iconborderimg : (percent.value > percent.semirarity ? customisation.iconborderimgbronze : (percent.value <= percent.semirarity && percent.value > percent.rarity ? customisation.iconborderimgsilver : customisation.iconborderimg)))}')` : ""],
                ["--iconborderpos",`${customisation.iconborderpos === "back" ? -1 : 99}`],
                ["--iconborderscale",`${customisation.iconborderscale / 100}`],
                ["--iconborderx",`${customisation.iconborderx}`],
                ["--iconbordery",`${customisation.iconbordery}`],
                ["--textvspace",`${customisation.textvspace}`],
                ["--scrollrepeat",`${customisation.scrollrepeat}`]
            ])

            const xpwrapper = document.getElementById("xpwrapper")
            const gselems = xpwrapper ? [xpwrapper] : ((customisation.preset === "xboxone" || customisation.preset === "xbox360" || customisation.preset === "gfwl") ? ["title","desc"].map(id => document.getElementById(id)) : [null])

            gselems.every(elem => elem !== null) && gselems.forEach(elem => ["gs","unit"].forEach(prop => elem!.setAttribute(prop,properties.get(`--${prop}`)!)))

            const colors = [
                "primarycolor",
                "secondarycolor",
                "tertiarycolor",
                "fontcolor"
            ]

            colors.forEach(color => properties.set(`--${color}`,(customisation as any)[color]))

            const attrs = [
                "bgstyle",
                "bgonly",
                `${(iswebview === "sspreview" || iswebview === "ss") && !customisation.ovmatch ? "ov" : ""}pos`
            ]
    
            attrs.forEach(attr => (customisation as any)[attr] && document.body.setAttribute(typeof (customisation as any)[attr] === "boolean" ? attr : (customisation as any)[attr],""))

            properties.forEach((value,key) => document.documentElement.style.setProperty(key,value))
    
            document.documentElement.style.setProperty("--bodyopacity","1")
    
            if (!imgerrors.length) return resolve(preloadimgs)
    
            const errobj = {
                validimgs: preloadimgs.filter(img => imgerrors.includes(img.id)),
                msg: `${imgerrors.map(id => id === "bgstyle" ? "Game Art" : "Game Icon").join(" and ")} image not found for ${appid}`
            }
    
            return reject(errobj)
        })
    },
    isoverflowing: (elem: HTMLElement): boolean => {
        const clone = elem.cloneNode(true) as HTMLElement

        Object.assign(clone.style,{
            position: "absolute",
            visibility: "hidden",
            pointerEvents: "none",
            width: `${elem.clientWidth}px`,
            height: "auto",
            maxHeight: "none",
            overflow: "visible",
            whiteSpace: "normal",
            textOverflow: "clip",
            display: "block",
            WebkitLineClamp: "unset",
            WebkitBoxOrient: "initial"
        })

        elem.parentElement!.appendChild(clone)

        const range = document.createRange()
        range.selectNodeContents(clone)

        const rects = Array.from(range.getClientRects())
        const lines = new Set(rects.map(rect => Math.round(rect.top)))

        clone.remove()

        return lines.size > 1
    },
    waitforlayout: async (elem: HTMLElement): Promise<void> => {
        await document.fonts.ready

        const nextframe = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const getelemsize = () => {
            const { width, height } = elem.getBoundingClientRect()
            return `${width}x${height}`
        }

        let previous = getelemsize()
        let frames = 0

        while (frames < 2) {
            await nextframe()
            const current = getelemsize()

            frames = current === previous ? frames + 1 : 0
            previous = current
        }
    },
    addscroller: async (elem: HTMLElement) => {
        let scroller = elem.querySelector(".scroller") as HTMLElement | null

        if (!scroller) {
            await document.fonts.ready
            await notifyhelper.waitforlayout(elem)
            
            if (!notifyhelper.isoverflowing(elem)) return

            const html = elem.innerHTML
            elem.innerHTML = ""
            scroller = document.createElement("span")
            scroller.className = "scroller"
            scroller.innerHTML = html
            
            for (const attr of ["gs","unit"]) {
                elem.hasAttribute(attr) && scroller.setAttribute(attr,elem.getAttribute(attr)!)
            }
            
            elem.appendChild(scroller)
        }

        await document.fonts.ready
        await notifyhelper.waitforlayout(elem)

        const scrolldistance = Math.max(0,scroller.scrollWidth - elem.clientWidth)

        if (!scrolldistance) {
            elem.innerHTML = scroller.innerHTML
            return
        }

        scroller.style.setProperty("--scrolldistance",`${scrolldistance}px`)

        const scrollh = scroller.getAnimations().find(a => (a as CSSAnimation).animationName === "scrollh")
        
        if (!scrollh || (scrollh.effect!.getComputedTiming().duration as number) <= 0) {
            elem.innerHTML = scroller.innerHTML
            return
        }

        await notifyhelper.syncscroller(scroller)
    },
    syncscroller: async (scroller: HTMLElement) => {
        const anims = scroller.getAnimations() as CSSAnimation[]
        if (!anims.length) return

        await Promise.all(anims.map(anim => anim.ready))

        const animset = new Set<CSSAnimation>(anims)
        
        const start = (document.getAnimations() as CSSAnimation[]).filter(anim => !animset.has(anim)).map(anim => anim.startTime as number | null).filter(starttime => starttime !== null)
        if (!start.length) return

        const origin = Math.min(...start)

        for (const anim of anims) {
            anim.startTime = origin
        }
    },
    setplaybackstate: (pause: boolean) => {
        if (!pause) {
            paused.forEach(anim => anim.play())
            return paused.clear()
        }

        for (const anim of document.getAnimations()) {
            if (!(anim instanceof CSSAnimation) || anim.playState !== "running") continue
            anim.pause()
            paused.add(anim)
        }
    },
    setnotifycard: (data: NonNullable<typeof carddata>,shortcut: string) => {
        const notifycard = document.getElementById("notifycard")!
        notifycard.innerHTML = fs.readFileSync(path.join(__dirname,"card.html"),"utf-8")

        // `textContent` (not `innerHTML`) so achievement text can never be parsed as markup
        notifycard.querySelector("#notifycard_title")!.textContent = data.title
        notifycard.querySelector("#notifycard_desc")!.textContent = data.desc
        notifycard.querySelector("#notifycard_progresslbl")!.textContent = data.notifycardprogresslbl
        notifycard.querySelector("#notifycard_progressnum")!.textContent = data.notifycardprogressnum

        ;(notifycard.querySelector("#notifycard_achicon") as HTMLElement).style.setProperty("--icon",notifyhelper.cssurl(data.icon))
        ;(notifycard.querySelector("#notifycard_gameicon") as HTMLElement).style.setProperty("--icon",notifyhelper.cssurl(data.gameicon))

        const shortcutbtn = notifycard.querySelector("#notifycard_shortcutbtn")!

        if (data.keyimgs) {
            data.keyimgs.filter(img => !!img).forEach((src,i) => {
                i && shortcutbtn.append(document.createTextNode(" + "))

                const img = document.createElement("img")
                img.className = "notifycard_shortcutimg"
                // img.onerror = () => img.remove()
                img.src = pathToFileURL(src).href
                shortcutbtn.append(img)
            })

            return
        }
        
        const shortcutkeys = shortcut.split("+").map(key => `<span class="notifycard_shortcutkey">${key}</span>`).join(" + ")
        shortcutbtn.insertAdjacentHTML("beforeend",shortcutkeys)
    }
}

try {
    document.body.addEventListener("animationend",({ animationName }) => animationName === "animend" && ipcRenderer.send(`animend_${notifyid}`,notifyid))
    
    ipcRenderer.on("notify",async (event,obj: Info,id: number) => {
        const { info: { type, appid, steam3id, apiname, unlockmsg, title, desc, icon, percent, hidden, notifycardprogresslbl, notifycardprogressnum }, customisation, iswebview, steampath, hqicon, temp, ssalldetails, screenshots, gamearticon, gameartlibhero, gameartlogo, notifylinemode, notifyoverflow, ra, notifycard, notifycardclick } = obj
        notifyid = id // Store globally to access in "notifyfinished" IPC event
    
        try {
            document.body.setAttribute(type,"")
            type === "set" && document.body.setAttribute("plat","")
            document.body.toggleAttribute("noiconanim",!!!customisation.iconanim)

            let hovering = false

            if (notifycard && !iswebview) {
                carddata = {
                    title,
                    desc,
                    notifycardprogresslbl,
                    notifycardprogressnum,
                    icon,
                    gameicon: (!ra && !appid) ? "../img/gameicon.png" : ((await notifyhelper.convertICO(gamearticon,temp)) || gamearticon),
                    keyimgs: customisation.notifycardcustomkeys ? [1,2,3].slice(0,parseInt(customisation.notifycardcombolen)).map(num => customisation[`notifycardkeyimg${num}`] as string) : null,
                }

                const pos = !customisation.usecustompos ? customisation.pos : undefined
                document.body.setAttribute("animdir",pos?.startsWith("bottom") ? "up" : "down")
                
                if (notifycardclick) {
                    // Prevent the entire notification card area from swallowing game clicks
                    document.onmousemove = ({ target }) => {
                        const hover = !!(target as Element).closest("#outerwrapper,#notifycard")
                        if (hover !== hovering) ipcRenderer.send("notifyhover",hovering = hover)
                    }
    
                    // Click the notification to open the card, then click the button to close it
                    document.body.onclick = ({ target }) => {
                        const selector = document.body.hasAttribute("paused") ? "#notifycard_shortcutbtn" : "#outerwrapper"
                        ;(target as Element).closest(selector) && ipcRenderer.send("pausenotify")
                    }
                }
            }
    
            const ssdisplay = screenshots === "overlay" && customisation.ssdisplay
            document.body.toggleAttribute("ssdisplay",ssdisplay)
            document.body.toggleAttribute("notify1line",notifylinemode === "single")
            document.body.toggleAttribute("nodecorationshadow",!customisation.decorationshadow)
    
            if (iswebview === "customiser") {
                document.documentElement.style.scale = `0.${ssdisplay ? "" : 7}5`
                // Fixes issue on "PS Classic" preset where preview is not centered in the Customiser
                customisation.preset === "ps4" && document.body.style.setProperty("--placement","center")
            }
    
            if (iswebview !== "customiser" && ssdisplay) {
                const sspath = path.join(temp,`${id}.png`).replace(/\\/g,"/")
                fs.existsSync(sspath) && document.documentElement.style.setProperty("--ssimg",`url('${sspath}')`)   
            }
    
            const fastanimmap = new Map<string,number>([
                ["xqjan",8],
                ["xboxone",8]
            ])
    
            fastanimmap.forEach((value,key) => {
                if (customisation.preset !== key) return
                document.body.toggleAttribute("fastanim",customisation.displaytime < value)
            })
            
            const inserthtml = await new Promise<string>((resolve,reject) => {
                try {
                    resolve(fs.readFileSync(path.join(__dirname,"presets",customisation.preset,"index.html")).toString())
                } catch (err) {
                    reject(`Error inserting HTML for "${customisation.preset}" preset: ${err}`)
                }
            })
            .catch(err => { throw new Error(err) })
    
            document.body.insertAdjacentHTML("beforeend",inserthtml)
            
            const meta = document.querySelector("body > meta")
            if (!meta) throw new Error(`Error inserting HTML for "${customisation.preset}" preset: No <meta> tag found in body`)
    
            const dims = {
                width: parseInt(meta.getAttribute("width") as string),
                height: parseInt(meta.getAttribute("height") as string),
                offset: meta.getAttribute("offset") ? parseInt(meta.getAttribute("offset") as string) : 20
            }
            
            document.documentElement.style.setProperty("--notifywidth",`${dims.width * (iswebview !== "customiser" ? customisation.scale / 100 : 1)}px`)
            document.documentElement.style.setProperty("--notifyheight",`${dims.height * (iswebview !== "customiser" ? customisation.scale / 100 : 1)}px`)
            
            const res = await new Promise<Res>(resolve => {
                document.head.appendChild(notifyhelper.appendcss(customisation.preset))
    
                const achicons = document.querySelectorAll("#achicon")!
                achicons.forEach(achicon => (achicon as HTMLImageElement)!.src = icon)
    
                const ss = !!iswebview?.startsWith("ss") && !customisation.elemsmatch && iswebview.startsWith("ss") ? "ss" : ""

                const percentvalue = percent.isplat ? 0 : Math.max(parseFloat(percent.value.toFixed(1)),0.1)
                const percentimg = percentvalue <= percent.rarity ? "gold" : ((percentvalue <= percent.semirarity && percentvalue > percent.rarity) ? "silver" : "bronze")
    
                customisation[`${ss}percentbadge`] && document.querySelectorAll(".wrapper#achiconwrapper")!.forEach(icon => icon.insertAdjacentHTML("beforeend",`<span id="badge" ${customisation[`${ss}percentbadgeimg`] ? "badgeimg" : ""}>${customisation[`${ss}percentbadgeimg`] ? "" : (percent.isplat ? "100%" : `${percentvalue}%`)}</span>`))
    
                const str = {
                    unlockmsg,
                    title,
                    desc
                }
    
                const elemtype = `${ss}elems`
                const elems = customisation[elemtype] as ("unlockmsg" | "title" | "desc")[]
                const ssnodetails = elemtype === "sselems" && !(ssalldetails as string[]).includes(customisation.preset)
    
                if (elems) {
                    const filter = elems.filter(elem => elem !== null)
                    document.body.toggleAttribute("alldetails",filter.length === 3)
    
                    const offset = hiddenelems.includes(customisation.preset) && !document.body.hasAttribute("alldetails") ? 1 : 0
    
                    const addelem = (type: "hiddenicon" | "decoration",pos: number) => {
                        if (!customisation[`${ss}${type}pos`] || customisation[`${ss}${type}pos`] + (ssnodetails ? 1 : 0) !== pos) return ""
                        
                        switch (type) {
                            case "hiddenicon": return customisation.showhiddenicon && hidden ? `<span id="hiddenicon"></span>` : ""
                            case "decoration": return customisation[`${ss}decorationpos`] ? `<span id="decoration"></span>` : ""
                            default: return ""
                        }
                    }
    
                    new Map<string,number[]>([
                        ["unlockmsg",[1,0]],
                        ["title",[2 - offset,ssnodetails ? 0 : 1 - offset]],
                        ["desc",[3 - offset,ssnodetails ? 1 : 2 - offset]]
                    ])
                    .forEach((value,key) => {
                        const elem = document.getElementById(key)!
                        const desc = key === "unlockmsg" && ssnodetails ? "" : str[filter[value[1]]] || ""
                        const decoration = addelem("decoration",value[0])
                        const hiddenicon = addelem("hiddenicon",value[0])

                        elem.innerHTML = `${decoration}${hiddenicon}${desc}`
                        
                        // Once `innerHTML` has been added, see if it has any `textContent`. If not, remove the element's `innerHTML`
                        // Not ideal, but "hiddenicon"/"decoration" elements aren't added until the text is, so checking for `textContent` beforehand added won't work
                        !elem.textContent?.trim() && (elem.innerHTML = "")
                    })
    
                    document.documentElement.style.setProperty("--decorationindex",(customisation[`${ss}decorationpos`]).toString())
                    
                    const scrollmode = notifylinemode === "single" && notifyoverflow === "scroll"
                    document.body.toggleAttribute("scrollmode",scrollmode)

                    scrollmode && requestAnimationFrame(async () => {
                        for (const elem of Array.from(document.querySelectorAll("#unlockmsg,#title,#desc")) as HTMLElement[]) {
                            if (!elem.textContent || ss) continue

                            const container = elem.closest("#achcont") as HTMLElement // `default` has two `#achcont` instances, so find the closest one to the current elem

                            switch (customisation.preset) {
                                case "default":
                                    container.addEventListener("animationend",async ({ animationName, target }) => target === container && animationName === "expand" && await notifyhelper.addscroller(elem)) // Start scrolling when elem's container has fully expanded
                                    break
                                default:
                                    elem.addEventListener("animationstart",async ({ animationName }) => (animationName === "fadein" || animationName === "slideup") && await notifyhelper.addscroller(elem)) // Start scrolling when elem's text animation starts
                                    await notifyhelper.waitforlayout(elem)
                                    notifyhelper.isoverflowing(elem) && await notifyhelper.addscroller(elem)
                                    break
                            }
                        }
                    })
                }
                
                if (!steampath) throw new Error(`Steam installation path not found!`)
    
                notifyhelper.setcustomisations(customisation,percent,iswebview,appid,steampath,steam3id,hqicon,temp,percentimg,gamearticon,gameartlibhero,gameartlogo,icon,ra)
                .then(preloadimgs => {
                    preloadimgs && preloadimgs.forEach(img => imgs.push(img))
                    resolve({
                        msg: `Achievement data for "${apiname}" loaded successfully`,
                        dims: dims
                    } as Res)
                })
                .catch((err: { validimgs: HTMLImageElement[] | null, msg: string }) => {
                    err.validimgs && err.validimgs.forEach(img => imgs.push(img))
                    resolve({
                        msg: `Achievement data for "${apiname}" loaded with errors: ${err.msg}`,
                        dims: dims
                    } as Res)
                })
                .finally(() => !customisation[`${ss}decorationpos`] && customisation.preset !== "epicgames" && ["","displaytype"].forEach(prop => document.documentElement.style.setProperty(`--decoration${prop}`,"none")))
            })
    
            notifyhelper.checkreadystate("ready",obj,imgs,res)
        } catch (err) {
            const res = {
                msg: `Error loading achievement data for ${apiname}: ${err}`,
                dims: {
                    width: 0,
                    height: 0,
                    offset: 20
                }
            }
    
            notifyhelper.checkreadystate("failed",obj,imgs,res)
        }
    })
    
    ipcRenderer.once("ss",() => document.body.setAttribute("ss",""))

    // ipcRenderer.on("playback",(event,pause: boolean,shortcut: string) => {
    //     notifyhelper.setplaybackstate(pause)

    //     for (const attr of ["paused","notifycard"] as const) {
    //         document.body.toggleAttribute(attr,pause)
    //     }

    //     const html = fs.readFileSync(path.join(__dirname,"card.html"),"utf-8")
    //     document.getElementById("notifycard")!.insertAdjacentHTML("beforeend",html)
        
    //     const shortcutkeys = shortcut.split("+").map(key => `<span class="notifycard_shortcutkey">${key}</span>`).join(" + ")

    //     const shortcutbtn = document.getElementById("notifycard_shortcutbtn") as HTMLButtonElement
    //     shortcutbtn.insertAdjacentHTML("beforeend",shortcutkeys)
    // })

    ipcRenderer.on("playback",(event,pause: boolean,shortcut?: string) => {
        notifyhelper.setplaybackstate(pause)
        const showcard = pause && !!shortcut && !!carddata

        document.body.toggleAttribute("paused",pause)
        document.body.toggleAttribute("notifycard",showcard)

        showcard && notifyhelper.setnotifycard(carddata!,shortcut!)
    })
    
    ipcRenderer.on("notifyfinished",(event,id: number,isextwin?: boolean,preset?: string) => {
        try {
            if (isextwin) return ipcRenderer.send("notifyclosed",id,isextwin,preset)
        
            document.body.addEventListener("transitionend",(event: TransitionEvent) => event.propertyName === "opacity" && ipcRenderer.send("notifyfinished",id))
            document.documentElement.style.setProperty("--bodyopacity","0")
        } catch (err) {
            ipcRenderer.send("notifyfailed",err as Error,id)
        }
    })
} catch (err) {
    ipcRenderer.send("notifyfailed",err as Error,notifyid)
}