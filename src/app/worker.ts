import { ipcRenderer } from "electron"
import fs from "fs"
import path from "path"
import { sanhelper } from "./sanhelper"
import { log } from "./log"
import { steam } from "./steam"
import { sanconfig } from "./config"
import { sanachievement } from "./achievement"
import { utils } from "./utils"
import { sannotify } from "./notify"

declare global {
    interface Window {
        client: any
        cachedata: any,
        localised: Map<string,LocalisedObj>,
        runninggametimers: any
    }
}

const blacklist = new Map<number,string>([
    [1182480,"EASteamLauncher"]
])

const logged = {
    exclusion: false,
    activeuser: false,
    binfile: false,
    blacklist: false
}

log.init("WORKER")
sanhelper.errorhandler(log)

log.write("INFO",sanhelper.initlogger(path.join(sanhelper.appdata,"logs"),"sanhelperworker.log",true))

window.localised = new Map<string,LocalisedObj>()

const statsobj: StatsObj = {
    appid: 0,
    gamename: null
}

const workerinfo: WorkerInfo = {
    appid: 0,
    gamename: null,
    steam3id: undefined,
    achnum: undefined,
    allunlocked: undefined,
    ra: false
}

ipcRenderer.on("appid",() => ipcRenderer.send("appid",workerinfo))

// `init` is only sent via "stats" IPC event when `statwin` spawns
ipcRenderer.on("stats",(event,init?: boolean) => ipcRenderer.send("stats",statsobj,init))

// Send to `listeners.ts` on spawn, in case `statwin` spawned between worker respawns and did not receive "stats" IPC event
ipcRenderer.send("stats",statsobj)

ipcRenderer.on("gametimer",() => ipcRenderer.send("gametimer",workerinfo))

const startidle = () => {
    try {
        log.write("INFO","Idle loop started")
        ipcRenderer.send("workeractive",false)

        const timer = setInterval(() => {
            const { pollrate, noiconcache, exclusions, inclusionlist } = sanconfig.get().store
            const { appid, gamename } = sanhelper.gameinfo as AppInfo
            
            if (!appid) {
                for (const key of Object.keys(logged) as (keyof typeof logged)[]) {
                    logged[key] = false
                }
                
                return
            }

            if (blacklist.has(appid)) {
                if (!logged.blacklist) {
                    const appname = blacklist.get(appid)
                    log.write("INFO",`AppID ${appid}${appname ? ` (${appname})` : ""} is blacklisted`)
                    logged.blacklist = true
                }

                return
            }
            
            const match = inclusionlist ? !exclusions.includes(appid) : exclusions.includes(appid)
    
            if (match) {
                if (!logged.exclusion) {
                    log.write("INFO",`AppID ${appid} ${inclusionlist ? "not in In" : "in Ex"}clusion List`)
                    logged.exclusion = true
                }

                return
            }
            
            const allusers = steam.getallusers(sanhelper.steampath)
            const user = steam.getcurrentuser(allusers,sanhelper.activesteamuser)
            
            if (!user) {
                if (!logged.activeuser) {
                    log.write("WARN","No active Steam user found")
                    logged.activeuser = true
                }

                return
            }
            
            clearInterval(timer)
            
            log.write("INFO",`AppID ${appid} detected - initialising...`)
            
            const appinfo: AppInfo = {
                appid,
                gamename,
                pollrate: typeof pollrate !== "number" ? 250 : (pollrate < 50 ? 50 : pollrate),
                noiconcache: noiconcache
            }
            
            ;(async () => await startsan(user,appinfo))()
        },1000)
    } catch (err) {
        log.write("WARN",(err as Error).message)
    }
}

const startsan = async (user: SteamUser,appinfo: AppInfo) => {
    try {
        window.localised.clear()
    
        const { steam3id, steam64id, personaname } = user
        const { appid, gamename, pollrate, noiconcache } = appinfo

        // Handles game exits/AppID changes if `UserGameStats_<steam3id>_<appid>.bin` cannot be found and triggers early return
        if (sanhelper.gameinfo.appid !== appid) {
            log.write("INFO",utils.game.createinfo({
                gamename: gamename ?? "???",
                appid,
                pollrate: pollrate ?? 250
            },"exited"))
            
            ipcRenderer.send("validateworker")
            return
        }
        
        const statsdir = path.join(sanhelper.steampath,"appcache","stats")
        const binfiles = {
            userstats: path.join(statsdir,`UserGameStats_${steam3id}_${appid}.bin`),
            schema: path.join(statsdir,`UserGameStatsSchema_${appid}.bin`)
        }

        for (const binfile of Object.values(binfiles)) {
            if (!fs.existsSync(binfile)) {
                if (!logged.binfile) {
                    log.write("INFO",`"${binfile}" not found - retrying...`)
                    logged.binfile = true

                    ipcRenderer.send("nostats",{ appid, gamename, achnum: 0 } as WorkerInfo) // If no stats file for the current AppID exists, set `sanlogo_inactive` icon in `listeners.ts`
                }
                
                setTimeout(() => startsan(user,appinfo),1000)
                return
            }
        }

        const mtime = {
            previous: fs.statSync(binfiles.userstats).mtimeMs,
            current: -1
        }
        
        const [userstats,schema] = [binfiles.userstats,binfiles.schema].map(binfile => steam.getbinarydata(binfile))
        log.write("INFO",`Achievement data for ${personaname} (${steam3id}) parsed successfully`)

        let cache = await sanachievement.cachedata(appid,userstats,schema)
        window.cachedata = cache

        log.write("INFO",utils.game.createinfo({
            gamename: gamename ?? "???",
            appid,
            pollrate: pollrate ?? 250
        },"started"))

        // ipcRenderer.on("addtosteam",(event,imgpath: string,width: number,height: number) => {
        //     try {
        //         client.screenshots.addScreenshotToLibrary(imgpath,width,height)
        //         log.write("INFO",`"${imgpath}" added to Steam successfully`)
        //     } catch (err) {
        //         log.write("WARN",`Unable to add media to Steam: ${(err as Error).message}`)
        //     }
        // })

        Object.assign(workerinfo,{
            appid: appid,
            steam3id: steam3id,
            achnum: cache.length,
            gamename: gamename
        })
        
        ipcRenderer.emit("appid",null,workerinfo)
        ipcRenderer.on("steam3id",(event,skipss?: boolean) => ipcRenderer.send("steam3id",steam3id,skipss))
        ipcRenderer.send("workeractive",true)

        const updatestats = async (stats: StatsObj | null) => {
            if (!stats) return

            Object.assign(statsobj,stats)
            ipcRenderer.send("stats",statsobj,true)
        }
        
        ;(async () => await updatestats(await utils.stats.update(workerinfo,cache)))()
        ipcRenderer.on("steamlang",async () => await updatestats(await utils.stats.update(workerinfo,cache)))
        
        workerinfo.allunlocked = cache.every(ach => ach.unlocked)
        ipcRenderer.emit("gametimer")

        let processing = false

        const gameloop = async () => {
            const current = sanhelper.gameinfo.appid

            if (current !== appid) {
                log.write("INFO",utils.game.createinfo({
                    gamename: gamename ?? "???",
                    appid,
                    pollrate: pollrate ?? 250,
                    switched: current || undefined
                },current ? "switched" : "exited"))

                clearInterval(timer)

                Object.assign(workerinfo,{
                    appid: 0,
                    gamename: null,
                    steam3id: undefined,
                    achnum: undefined,
                    allunlocked: undefined
                })

                Object.assign(statsobj,{
                    appid: 0,
                    gamename: null
                })

                ipcRenderer.send("stats",statsobj)
                ipcRenderer.send("workeractive",false)
                ipcRenderer.emit("appid",null,workerinfo)
                ipcRenderer.emit("gametimer")
                ipcRenderer.send("validateworker")
                
                return
            }

            try {
                mtime.current = fs.statSync(binfiles.userstats).mtimeMs
            } catch {
                return
            }

            if (mtime.current === mtime.previous) return

            if (!cache.length) {
                log.write("WARN",`AppID ${appid} has no achievements`)
                return
            }
            
            if (processing) return
            processing = true

            let live: Achievement[]

            try {
                const [userstats,schema] = [binfiles.userstats,binfiles.schema].map(binfile => steam.getbinarydata(binfile))
                live = await sanachievement.cachedata(appid,userstats,schema)
            } catch (err) {
                log.write("WARN",`Unable to read achievement data: ${(err as Error).message}`) // Likely mid-write: mtime.previous is not updated, so the next tick retries
                return
            } finally {
                processing = false
            }

            mtime.previous = mtime.current

            const unlocked = sanachievement.checkunlockstatus(cache,live)
            if (!unlocked.length) return

            cache = live
            window.cachedata = live
            
            const config = sanconfig.get()
            const { rarity, semirarity, trophymode, lang } = config.store

            const liveunlocked = live.filter(achievement => achievement.unlocked).length
            let numunlocked = liveunlocked - unlocked.filter(a => a.unlocked).length
            
            for (const achievement of unlocked) {
                achievement.unlocked && numunlocked++

                try {
                    const unlocktime = Date.now()
                    achievement.unlocktimestamp = achievement.unlocked ? unlocktime : -1
                    
                    const valid = achievement.percent >= 0 // -1: Percentages unavailable
                    const type = valid && achievement.percent <= rarity ? "rare" : (trophymode && valid && achievement.percent <= semirarity && achievement.percent > rarity ? "semi" : "main")

                    // Screenshot Only starts here, before localisation and icon fetches.
                    const notifyid = sannotify.earlycapture(appid,{
                        type,
                        gamename: gamename ?? "???",
                        steam3id,
                        apiname: achievement.apiname,
                        name: achievement.name,
                        desc: achievement.desc,
                        unlocked: achievement.unlocked,
                        hidden: achievement.hidden,
                        percent: achievement.percent,
                        unlocktime: new Date(unlocktime).toISOString()
                    })

                    const localised = await utils.localised.obj(steam3id,achievement)

                    const notify = sannotify.show(appid,{
                        ...(notifyid !== undefined ? { id: notifyid } : {}),
                        type,
                        gamename: gamename ?? "???",
                        steam3id,
                        apiname: achievement.apiname,
                        name: localised.name ?? achievement.name,
                        desc: localised.desc ?? achievement.desc,
                        unlocked: achievement.unlocked,
                        hidden: achievement.hidden,
                        percent: achievement.percent,
                        icon: (noiconcache ? await sanachievement.geticon(appid,achievement.icon) : achievement.icon) ?? sanhelper.setfilepath("img","sanlogosquare.svg"),
                        achnum: {
                            unlocked: numunlocked,
                            total: live.length
                        }
                    })

                    sanhelper.devmode && console.log(notify)
                    log.write("INFO",`Unlocked "${notify.type}" achievement: "${notify.apiname}"`)

                    ;(async () => {
                        statsobj.achievements = !config.get("steamlang") ? live : await Promise.all(
                            live.map(async achievement => {
                                const achievementcopy = { ...achievement }
                                const localised = window.localised.get(achievementcopy.apiname) || await utils.localised.obj(steam3id,achievementcopy)
        
                                for (const key of Object.keys(localised)) {
                                    achievementcopy[key as "name" | "desc"] = localised[key as "name" | "desc"] || achievementcopy[key as "name" | "desc"]
                                }

                                return achievementcopy
                            })
                        )
                    })()
                } catch (err) {
                    log.write("ERROR",`Unable to show notification for "${achievement.apiname}": ${(err as Error).message}`) // Catch achievement/notification errors here to prevent skipping subsequent "set"/"plat" notifications, or restarting the Worker upon failure
                }
            }
            
            const allunlocked = live.every(achievement => achievement.unlocked)
            workerinfo.allunlocked = allunlocked
            ipcRenderer.emit("gametimer")

            if (config.get("setplat") && !allunlocked) {
                for (const groupid of sanachievement.getcompletedsets(live,unlocked)) {
                    const setname = sanachievement.getsetname(schema,appid,groupid,lang)
                    
                    const setplatnotify = sannotify.show(appid,{
                        type: "set",
                        gamename: gamename ?? "???",
                        steam3id,
                        apiname: `PLAT_SET_${groupid}`,
                        name: setname,
                        setname,
                        achnum: {
                            unlocked: numunlocked,
                            total: live.length
                        }
                    })

                    sanhelper.devmode && console.log(setplatnotify)
                    log.write("INFO",`Completed achievement set: "${setplatnotify.setname}"`)
                }
            }

            if (allunlocked) {
                const platnotify = sannotify.show(appid,{
                    type: "plat",
                    gamename: gamename ?? "???",
                    steam3id,
                    apiname: "PLAT_NOTIFICATION",
                    name: "100%",
                    achnum: {
                        unlocked: live.length,
                        total: live.length
                    }
                })

                sanhelper.devmode && console.log(platnotify)
                log.write("INFO",`Completed game: "${platnotify.gamename ?? "???"}"`)

            }
        }

        const timer = setInterval(gameloop,pollrate ?? 250)
    } catch (err) {
        log.write("ERROR",`Error tracking achievement data: ${(err as Error).message}`)
        log.write("WARN","Restarting Worker process in 5 seconds...")
        setTimeout(() => ipcRenderer.send("validateworker"),5000)
    }
}

startidle()