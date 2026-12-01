import { ipcRenderer } from "electron"
import fs from "fs"
import path from "path"
import { buildAuthorization, getGameInfoAndUserProgress, getGame } from "@retroachievements/api"
import { sanhelper } from "./sanhelper"
import { sanconfig } from "./config"
import { log } from "./log"
import { sanachievement } from "./achievement"
import { sannotify } from "./notify"
 
export const rasupported = [
    "retroarch",
    "dolphin",
    "pcsx2",
    "duckstation",
    "ppsspp",
    "flycast"
]
 
export const raelems = [...rasupported].flatMap(id => [id,`${id}path`])
export let emu: string | null = null
const logmap = new Map<string,string>()
 
export const getlogmap = () => {
    const config = sanconfig.get()
 
    for (const emu of rasupported) {
        const enabled = config.get("raemus").includes(emu)
        const installdir = (config.get(`${emu}path`) as string).replace(/\\/g,"/")
        if (installdir) enabled ? logmap.set(emu,installdir.replace(/\\/g,"/")) : logmap.delete(emu)
    }
 
    return logmap
}

const decryptkey = (apikey: string) => new Promise<string | Error>(resolve => {
    ipcRenderer.once("decryptrakey",(event,decrypted: string | Error) => resolve(decrypted))
    ipcRenderer.send("decryptrakey",apikey)
})

const getuserdata = async (username: string,apikey: string): Promise<(RAConnectionSuccess & { key: string }) | RAConnectionFailure> => {
    if (!username || !apikey) return { ok: false, reason: "credentials", msg: `Unable to locate "${!username ? "username" : "apikey"}" in config` }

    const decrypted = await decryptkey(apikey)
    if (decrypted instanceof Error) return { ok: false, reason: "decrypt", msg: decrypted.message }

    return { ok: true, key: decrypted }
}
 
const getauth = async (username: string,apikey: string,dialog?: boolean) => {
    const userdata = await getuserdata(username,apikey)
    if (userdata.ok) return buildAuthorization({ username, webApiKey: userdata.key })

    if (userdata.reason === "credentials") throw new Error(userdata.msg)

    log.write("ERROR",`Unable to decrypt "apikey" in config: ${userdata.msg}`)
    dialog && ipcRenderer.send("raconnection",userdata as RAConnection) // RA API errors in `raworker.ts` on game start are forwarded to `renderer.ts` to show dialog
    return null
}

export const checkraconnection = async (username: string,apikey: string): Promise<RAConnection> => {
    const userdata = await getuserdata(username,apikey)
    if (!userdata.ok) return userdata

    const res = await fetch(`https://retroachievements.org/API/API_GetUserProfile.php?${new URLSearchParams({ z: username, y: userdata.key, u: username })}`,{ signal: AbortSignal.timeout(10000) }).catch((err: Error) => err) // Fetch instead of using `getUserProfile`, as the RA lib just throws a generic `Error` with the status code in `err.message`
 
    if (res instanceof Error) return { ok: false, reason: "network", msg: res.message }
    if (res.ok) return { ok: true }
    if (res.status === 401 || res.status === 403) return { ok: false, reason: "auth", msg: `${res.status} ${res.statusText}` }
    if (res.status === 404) return { ok: false, reason: "user", msg: `${res.status} ${res.statusText}` }
 
    return { ok: false, reason: "server", msg: `${res.status} ${res.statusText}` }
}
 
// Custom action overrides for specific emulators that do not follow the standard default log file pattern
const customactions = new Map<string,RAActions>([
    ["duckstation",{ start: /Identified game: (\d+)/i, stop: null, achievement: null, mode: /Hardcore enabled/i }],
    ["ppsspp",{ start: null, stop: /(?:Unloading game (\d+)|Achievements shut down\.)/i, achievement: null }],
    ["flycast",{ start: /RA: game (\d+) loaded:/i, stop: /RA: game unloaded/i, achievement: /RA: Achievement .+ \((\d+)\) for game .+ unlocked/i }]
])
 
const actionmap = (emu: string) => {
    const defaultactions: RAActions = { start: null, stop: null, achievement: null }
    const { start, stop, achievement, mode } = customactions.get(emu) || defaultactions
    
    return new Map<"start" | "stop" | "achievement" | "mode",RegExp>([
        ["start",start || /Game (\d+) loaded, Hardcore (enabled|disabled)/i],
        ["stop",stop || /Unloading game (\d+)/i],
        ["achievement",achievement || /Awarding achievement (\d+)/i],
        ...(mode ? [["mode",mode]] as const : [])
    ])
}
 
let lastaction: LogAction | null = null
 
// Splits log file into "session chunks":
// - If no lines matching regex are found, don't do anything until a new "start" action is found
// - If the last found action is "stop", don't do anything and wait for the next "start" action to begin tracking newly-logged achievements
// - If the last found action is "start", start the next session from this point and assume the game is currently running
const getsessionchunk = (key: string,lines: string[]): string[] => {
    const [start,stop] = [...actionmap(key).values()]
 
    if (!start) return []
 
    let startindex: number | null = null
 
    // Using traditional `for` loop allows iterating lines in reverse order to begin parsing from start of log file
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]
    
        if (stop?.test(line)) return [line]
    
        if (start.test(line)) {
            startindex = i
            break
        }
    }
 
    if (!startindex) return []
    return lines.slice(startindex)
}
 
export const getlastactions = (key: string,file: string): LogAction[] => {
    const contents = getsessionchunk(key,fs.readFileSync(file).toString().split("\n")).reverse()    
    const actions = actionmap(key)
    const moderegex = actions.get("mode")
 
    const lastactions: LogAction[] = []
 
    for (const line of contents) {
        for (const [action,regex] of actions) {
            if (action === "mode") continue
            const match = line.match(regex)
            
            if (match) {
                let mode: "hard" | "soft" | undefined = undefined
 
                if (action === "start") {
                    if (moderegex) mode = (line.match(moderegex) ?? contents.find(line => moderegex.test(line))?.match(moderegex)) ? "hard" : "soft"
                    if (!mode) mode = match[2] === "enabled" ? "hard" : "soft"
                }
 
                const newaction = { key, file, action, value: match[1] ? parseInt(match[1]) : null, mode }
 
                if (!lastactions.length && action === "stop") {
                    lastaction = newaction
                    return [newaction]
                }
 
                if (action === "stop") continue
    
                if (!lastaction || lastaction.action !== newaction.action || lastaction.value !== newaction.value) {
                    // Prevents retriggering achievement notifications on launch
                    if (newaction.action === "achievement" && parseInt(localStorage.getItem("ralastachievement")!) === newaction.value) continue
    
                    lastaction = newaction
                    lastactions.push(newaction)
                }
            }
        }
    }
 
    return lastactions.filter(action => action.action !== "idle")
}
 
let gameid = 0
let ramode: "hard" | "soft" = "hard"
let nowtrackingshown = false
let hasshown = false
 
export let racached: RAAchievement[] = []
 
export const executeaction = async (lastaction: LogAction): Promise<[string | null,(string | null)[]]> => {
    const { key, action, value, mode } = lastaction
 
    try {
        switch (action) {
            case "start":
                if (!value) return ["ERROR",[key,`Unable to parse GameID in "start" action`]]
                if (!key) return ["ERROR",["<unknown>",`Unable to parse emulator name in "start" action`]]
 
                gameid = value
                
                emu = key
                ipcRenderer.send("emu",emu) // Update global `emu` variable in `listeners.ts`
                
                ramode = mode!
 
                // Prevents occasional bug where the "Now Tracking" notification is displayed again after unlocking simultaneous achievements
                if (nowtrackingshown) return ["INFO",[key,`[RA]: "start" action in "${emu || key}" re-triggered by GameID ${gameid || value} - skipping...`]]
                
                hasshown = false
 
                log.write("INFO",`GameID ${value} is running in ${mode!.replace(mode![0],mode![0].toUpperCase())}core Mode`)
                
                const config = sanconfig.get()
                
                racached = await cacheradata(gameid,config.get("rauser"),config.get("rakey"),config.get("nowtracking"),mode as "hard" | "soft")
                if (!racached.length) throw new Error(`Unable to load RetroAchievements data for GameID ${gameid} - check RA username/API key under Settings > RetroAchievements`)
                
                sanhelper.devmode && console.log(racached)
                nowtrackingshown = true
 
                ipcRenderer.send("ragame",action,{ emu, gamename: racached[0].gamename, gameid } as RAGame)
                
                return ["INFO",[key,`[RA]: "${emu || key}" started GameID ${gameid || value}`]]
            case "stop":
                const stopmsg: [string | null,(string | null)[]] = ["INFO",[key,`[RA]: "${emu || key}" stopped GameID ${gameid || value}`]]
                gameid = 0
                
                emu = null
                ipcRenderer.send("emu",null) // Reset global `emu` variable in `listeners.ts`
                
                ramode = "hard"
                racached.length = 0
                nowtrackingshown = false
                hasshown = false
 
                ipcRenderer.send("ragame",action)
                
                return stopmsg
            case "achievement":
                if (value) {
                    localStorage.setItem("ralastachievement",`${value}`) // Set the id of the last earned achievement in localStorage
 
                    const config = sanconfig.get()
                    const { info, platobj } = await ranotify(gameid,value,ramode)
 
                    const notify = sannotify.show(gameid,info,config.get("monitor"))
                    sanhelper.devmode && console.log(notify)
 
                    const platshown = raplatnotify(platobj)
                    platshown && log.write("INFO",`"plat" notification triggered for GameID ${gameid}`)
 
                    ipcRenderer.send("ragame",action,{ emu, gamename: notify.gamename, gameid } as RAGame)
                }
                
                return [value ? "INFO" : "ERROR",[key,`[RA]: ${!value ? "Unable to display achievement notification - " : ""}"${emu || key}" unlocked Achievement ${value} in GameID ${gameid || value}${!value ? `, but no AchievementID value was found in "achievement" action` : ""}`]]
            default:
                ipcRenderer.send("ragame",emu ? action : "wait",gameid ? { emu, gamename: racached[0].gamename, gameid } as RAGame : null)
                return ["CONSOLE",[key,`[RA]: ${!emu ? "No emulator actions detected" : `"${emu || key}" is idle${gameid ? ` for GameID ${gameid}` : ""}`}`]]
        }
    } catch (err) {
        return ["ERROR",[key,`[RA]: ${(err as Error).message}`]]
    }
}
 
const raurl = `https://media.retroachievements.org`
const geticon = async (gameid: number,type: "gameicon" | "gameartlibhero" | "achievement",label: string | number,url: string,format = "png") => (await sanachievement.downloadicon([url],path.join(sanhelper.temp,"RetroAchievements",`${gameid}`,`${type !== "achievement" ? type : label}.${format}`)) ?? sanhelper.setfilepath("img","sanlogosquare.svg")).replace(/\\/g,"/") // Cache RA icons to "temp/RetroAchievements/<GameID>" to prevent clashes with Steam AppID dirs
 
export const getgamenamefromgameid = async (gameid: number,username: string,apikey: string) => {
    if (!gameid) throw new Error(`No "gameid" provided`)
    const auth = await getauth(username,apikey)
    if (!auth) return undefined
 
    return (await getGame(auth,{ gameId: gameid }))?.title
}
 
const cacheradata = async (gameid: number,username: string,apikey: string,nowtracking: boolean,mode: "hard" | "soft"): Promise<RAAchievement[]> => {
    if (!gameid) throw new Error(`No "gameid" detected`)
    const auth = await getauth(username,apikey,true)
    if (!auth) return []
 
    const { imageBoxArt, imageIcon, title: gamename, achievements, numDistinctPlayersCasual, numDistinctPlayersHardcore } = await getGameInfoAndUserProgress(auth,{ username, gameId: gameid })
    const [iconurl,gameartlibherourl] = [imageIcon,imageBoxArt].map(asset => `${raurl}${asset}`)
 
    const gameicon = await geticon(gameid,"gameicon",gameid,iconurl)
    const gameartlibhero = await geticon(gameid,"gameartlibhero",gameid,gameartlibherourl)
 
    const raachievements = await Promise.all(Object.values(achievements).map(async achievement => {
        const icon = await geticon(gameid,"achievement",achievement.badgeName,`${raurl}/Badge/${achievement.badgeName}.png`).catch(err => {
            log.write("WARN",`Unable to cache RA icon: ${(err as Error).message}`);
            return ""
        })
 
        return {
            ...achievement,
            icon,
            gamename,
            gameicon,
            gameartlibhero,
            softcorepercent: parseFloat(((achievement.numAwarded / numDistinctPlayersCasual) * 100).toFixed(1)),
            hardcorepercent: parseFloat(((achievement.numAwardedHardcore / numDistinctPlayersHardcore) * 100).toFixed(1)),
            unlocked: !!achievement[`dateEarned${mode === "hard" ? "Hardcore" : ""}`]
        }
    }))
 
    nowtracking && ipcRenderer.send("showtrack",gamename,{ icon: gameicon, gameartlibhero })
    return raachievements
}
 
const ranotify = async (gameid: number,achid: number,mode: "hard" | "soft") => {
    const { rarity, semirarity, trophymode, rauser } = sanconfig.get().store
    const achievement = racached.find(achievement => achievement.id === achid)
    if (!achievement) throw new Error(`No matching achievement found for AchievementID ${achid} in GameID ${gameid}`)
 
    achievement.unlocked = true // Update the achievement's `unlocked` value in `racached`
 
    const percent = achievement[`${mode}corepercent`]
    const type = percent <= rarity ? "rare" : (trophymode && (percent <= semirarity && percent > rarity) ? "semi" : "main")
 
    const info: NotifyInfo = {
        ra: true,
        emu,
        type,
        apiname: achievement.badgeName,
        name: achievement.title,
        desc: achievement.description,
        icon: achievement.icon,
        gameicon: achievement.gameicon,
        gamename: achievement.gamename,
        libhero: achievement.gameartlibhero,
        steam3id: 0,
        percent,
        achnum: {
            unlocked: racached.filter(achievement => achievement.unlocked).length,
            total: racached.length
        }
    }
 
    const platobj: RAPlat = {
        achievement,
        username: rauser,
        numawarded: racached.filter(achievement => achievement.unlocked).length,
        numachievements: racached.length
    }
 
    return { info, platobj }
}
 
const raplatnotify = (platobj: RAPlat) => {
    const { achievement, username, numawarded, numachievements } = platobj
    log.write("INFO",`"${username}" has unlocked ${numawarded}/${numachievements} in ${achievement.gamename}${numawarded === numachievements ? " - triggering 100% notification..." : ""}`)
 
    if (numawarded < numachievements) return false
    if (hasshown) return false
 
    const platnotify = sannotify.show(gameid,{
        ra: true,
        emu,
        type: "plat",
        apiname: "PLAT_NOTIFICATION",
        name: "100%",
        gamename: achievement.gamename,
        libhero: achievement.gameartlibhero,
        gameicon: achievement.gameicon,
        steam3id: 0,
        achnum: {
            unlocked: numachievements,
            total: numachievements
        }
    },sanconfig.get().get("monitor"))
 
    sanhelper.devmode && console.log(platnotify)
    
    hasshown = true
    
    return true
}
 
export const testraunlock = (achid: number) => {
    try {
        localStorage.setItem("ralastachievement","0")
        if (!emu || !gameid) throw new Error("No emulator active")
            
        const file = logmap.get(emu)
        if (!file) throw new Error(`"${emu}" not found in logmap`)
            
        const line = `Awarding achievement ${achid}:\n`
        fs.appendFileSync(file,line)
    } catch (err) {
        log.write("WARN",`[RA]: ${(err as Error).message}`)
    }
}