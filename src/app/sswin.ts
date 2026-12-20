import { ipcRenderer } from "electron"

const notifyid = process.argv.find(arg => arg.startsWith("--notifyid="))!.split("=")[1]
const sstype = process.argv.find(arg => arg.startsWith("--sstype="))!.split("=")[1] as "ss" | "ssonly"

const checkimgload = (img: HTMLImageElement): boolean => {
    if (!img.complete) return false
    console.log(`"${img.id}" loaded`)
    return true
}

const checkreadystate = (img: HTMLImageElement,channel: string): NodeJS.Timeout | void => {
    if (document.readyState !== "complete") return setTimeout(() => checkreadystate(img,channel),1000)
    if (!checkimgload(img)) return setTimeout(() => checkreadystate(img,channel),1000)

    ipcRenderer.send(channel)
}

const setnotifypos = (customisation: Customisation) => {
    const { ovmatch, pos, ovpos } = customisation

    const positions = {
        topleft: { x: "start", y: "start" },
        topcenter: { x: "center", y: "start" },
        topright: { x: "end", y: "start" },
        bottomleft: { x: "start", y: "end" },
        bottomcenter: { x: "center", y: "end" },
        bottomright: { x: "end", y: "end" },
    } as Positions

    const { x, y } = ovmatch ? positions[pos] as { x: "start" | "center" | "end", y: "start" | "center" | "end" } : positions[ovpos] as { x: "start" | "center" | "end", y: "start" | "center" | "end" }

    return new Map([
        ["--x",x],
        ["--y",y]
    ])
}

ipcRenderer.once(`src_${notifyid}`,(event,path: string) => {
    try {
        const img = document.getElementById("ss")! as HTMLImageElement
        process.argv.includes("--gamescopeui") && Object.assign(img.style,{ objectFit: "contain", backgroundColor: "black" }) // gamescope captures at the game's resolution, which may not match the screen's aspect ratio
        img.src = path

        checkreadystate(img,`src_${notifyid}`)
    } catch (err) {
        ipcRenderer.send(`src_${notifyid}`,err as Error)
    }
})

ipcRenderer.once(`${sstype}winready_${notifyid}`,async (event,obj?: { info: Info, dims: { width: number, height: number, offset: number, scalefactor: number } }) => {
    const webview = document.querySelector("webview")! as Electron.WebviewTag
    
    // No `obj` is sent when `sstype === "ssonly"`, so the `webview` element is not needed
    if (!obj) {
        webview && webview.remove()
        document.documentElement.style.setProperty("--opacity","1")
        return
    }
    
    const { customisation, iswebview, info: { type }, customfiles } = obj.info

    webview.src = customfiles || "../../notify/base.html"
    !iswebview || iswebview === "ss" && (document.querySelector(".menubtn#close") as HTMLButtonElement)!.remove()

    const downscale = new Map<string,number>([
        ["xqjan",0.85]
    ])

    for (const [key,value] of downscale) {
        customisation.preset === key && (webview.style.scale = value.toString())
    }

    const { width, height, offset } = obj.dims
    const scale = customisation.scale / 100
    const bordersize = 50
    const glowsize = Math.round(bordersize * scale)

    const setwebviewpos = (margin: string,offsetobj: { x: number, y: number }) => {
        const postype = !customisation.ovmatch ? "ovpos" : "pos"
        
        const setoffset = (axis: number,plusdir: "top" | "left") => {
            const wvoffset = !offset || (plusdir === "left" && customisation[postype].endsWith("center")) ? 0 : (glowsize / 2) * (customisation[postype].includes(plusdir) ? -1 : 1)
            return (axis * (customisation[postype].includes(plusdir) ? 1 : -1)) + wvoffset
        }

        webview.style.setProperty("--margin",margin)
        webview.style.setProperty("--offset",`${setoffset(offsetobj.x,"left")}px ${setoffset(offsetobj.y,"top")}px`)
    
        for (const [key,value] of setnotifypos(customisation)) {
            document.documentElement.style.setProperty(key,value)
        }
    }

    // Updates the placement of the "ss" notification when changed without closing
    const offsets = ["ovx","ovy"] as const
    const ovs = ["ovpos","ovmatch"] as const
    const config = (await (import("./config"))).sanconfig.get(true)

    for (const offset of offsets) {
        config.onDidChange(`customisation.${type}.${offset}`,(value: any) => setwebviewpos(margin,offset === "ovx" ? { x: value, y: customisation.ovy } : { x: customisation.ovx, y: value }))
    }

    for (const ov of ovs) {
        config.onDidChange(`customisation.${type}.${ov}`,(value: any) => {
            ov === "ovpos" ? customisation[ov] = value as "topleft" | "topcenter" | "topright" | "bottomleft" | "bottomcenter" | "bottomright" : customisation[ov] = value as boolean
            setwebviewpos(margin,{ x: customisation.ovx, y: customisation.ovy })
        })
    }

    // `width` is increased to accomodate `glowsize` @ 100%. Otherwise, the glow effect gets cut off at the sides
    webview.shadowRoot!.querySelector("iframe")!.style.width = `${(Math.round(width * scale) + glowsize) * 1.075}px`
    webview.shadowRoot!.querySelector("iframe")!.style.height = `${Math.round(height * scale) + glowsize}px`

    document.documentElement.style.setProperty("--opacity","1")
    webview.style.setProperty("--width",`${Math.round(width * scale) + glowsize}px`)
    webview.style.setProperty("--height",`${Math.round(height * scale) + glowsize}px`)

    // Electron automatically converts this value between OS scale/resolution settings, so no conversion is required
    // e.g. Windows scaling @ 150% would make 25 = 37 (37.5 rounded down) automatically
    // Using `margin` to place the notification is sufficient between different OS scaling/resolution settings
    const margin = `${!offset ? 0 : 25}px`

    setwebviewpos(margin,{ x: customisation.ovx, y: customisation.ovy })

    obj.info.skipaudio = true

    // Sends the "sscapture_${notify.id}" (triggered via `base.ts` > `checkreadystate()` > `ipcRenderer.sendToHost()`) IPC event to Main
    webview.addEventListener("ipc-message",event => setTimeout(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) // Using double-requestAnimationFrame waits for the second frame to render, ensuring the first has already been composited/submitted before continuing with capture
        ipcRenderer.send(event.channel)
    },2000))

    webview.addEventListener("dom-ready",() => {
        // Send "ss" event to webview - on receipt of this event, the webview adds the "ss" tag so animation can be disabled via CSS
        webview.send("ss")
        webview.send("notify",obj.info)
    })
})

window.addEventListener("DOMContentLoaded",() => ipcRenderer.send(`${sstype}winready_${notifyid}`))