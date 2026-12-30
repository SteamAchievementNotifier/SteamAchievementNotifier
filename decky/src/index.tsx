import { DialogButton, Focusable, NavEntryPositionPreferences, PanelSection, PanelSectionRow, ToggleField, staticClasses } from "@decky/ui"
import { callable, definePlugin, openFilePicker, toaster } from "@decky/api"
import { CSSProperties, ReactNode, useEffect, useRef, useState } from "react"
import { FaBell, FaFolderOpen, FaGamepad, FaPlay, FaStop } from "react-icons/fa"
import { santextlogo, sanlogo, santrophy } from "./logo"
import { titilliumweb } from "./font"

type Tracking = {
    appid: number,
    gamename: string | null,
    ra: boolean,
    unlocked: number,
    total: number,
    loading?: boolean, // Game detected, but its achievement stats haven't loaded yet
    nostats?: boolean // Game detected, but no achievement stats file exists for it
}
type Status = {
    running: boolean,
    ready: boolean, // Running, and finished starting up
    external: boolean, // Running, but not started by the plugin, so the tracked game is unavailable
    gamemode: boolean,
    appimage: string | null,
    configured: string,
    configured_missing: boolean, // The chosen AppImage no longer exists
    version: string | null, // SAN's version, from the AppImage's name
    plugin_version: string | null,
    tracking: Tracking | null,
    autostart: boolean,
    home: string,
    trophymode: boolean,
    setplat: boolean
}
type Result = { ok: boolean, message: string }
type Action = "start" | "stop" | "test" | "choose"
type NotifyType = "main" | "semi" | "rare" | "set" | "plat"

const getStatus = callable<[], Status>("get_status")
const setAutostart = callable<[value: boolean], boolean>("set_autostart")
const start = callable<[], Result>("start")
const stop = callable<[], Result>("stop")
const testNotification = callable<[type: NotifyType], Result>("test_notification")
const setAppimage = callable<[path: string], Result>("set_appimage")

const toast = (body: string) => toaster.toast({ title: "Steam Achievement Notifier", body })
const notifyResult = (result: Result) => !result.ok && toast(result.message)
const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err)

const FILE_SELECTION_FILE = 0 // `FileSelectionType.FILE` - a type-only `const enum` in `@decky/api`, so it can't be imported at runtime

// Resolves to `null` if the picker is closed without choosing a file
const pickFile = async (startPath: string): Promise<string | null> => {
    try {
        return (await openFilePicker(FILE_SELECTION_FILE, startPath, true, true)).realpath
    } catch (err) {
        console.log("[SAN] File picker closed:", err)
        return null
    }
}

const chooseAppimage = async (status: Status): Promise<Result> => {
    const current = status.configured || status.appimage
    const path = await pickFile(current ? current.replace(/\/[^/]*$/, "") : status.home)
    if (!path) return { ok: true, message: "Cancelled" }

    const result = await setAppimage(path)
    result.ok && toast(result.message)
    return result
}

// SAN's design language (see `dist/app/global.css`): `--primary` blue, `--primarygradient`, `--elembr` corners and the Titillium Web font
const san = {
    primary: "#2f5bb5",
    gradient: "radial-gradient(circle, #2f5bb5, color-mix(in srgb, #2f5bb5, black 35%))",
    radius: "0.15rem",
    font: "\"SAN Titillium Web\", \"Motiva Sans\", sans-serif",
    muted: "#a3badb", // SAN's `--lightblue`
    nogame: "#ff2a4d", // SAN's "No Game Detected" red
    running: "#59bf40",
    starting: "#e0a526",
    stopped: "#8b929a",
    problem: "#ff2a4d"
}

// Scoped to `.san-*` classes, so nothing outside the panel is affected. `.gpfocus` is the class Steam adds to the element focused with a controller
const css = `
@font-face { font-family: "SAN Titillium Web"; src: url("${titilliumweb}") format("truetype"); }
.san-panel, .san-panel * { font-family: ${san.font}; }
.san-bar {
    position: relative; display: grid; grid-template-columns: 1.6em minmax(0, 1fr) 1.6em; align-items: center;
    width: 100%; min-height: 42px; padding: 6px 12px; box-sizing: border-box;
    background: ${san.gradient}; border-radius: ${san.radius}; color: #fff; text-align: center;
    font-size: 15px; line-height: 20px;
}
.san-bar > .san-icon { grid-column: 1; justify-self: start; display: flex; font-size: 17px; }
.san-bar > .san-label { grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.san-bar > .san-end { grid-column: 3; justify-self: end; font-size: 12px; color: ${san.muted}; white-space: nowrap; }
.san-btn.san-bar { min-width: 0; border: none; text-transform: uppercase; letter-spacing: 0.02em; transition: filter 0.2s, box-shadow 0.2s; }
.san-btn.san-bar.gpfocus, .san-btn.san-bar:hover { filter: brightness(1.18); box-shadow: 0 0 0 2px #fff, 0 0 10px rgba(255, 255, 255, 0.35) !important; }
.san-btn.san-bar[disabled], .san-btn.san-bar.Disabled { opacity: 0.45; filter: none; box-shadow: none !important; }
.san-tab { position: relative; }
.san-tab.gpfocus { z-index: 1; filter: brightness(1.18); box-shadow: 0 0 0 2px #fff, 0 0 10px rgba(255, 255, 255, 0.35) !important; }
.san-tab.gpfocus[aria-pressed="true"] { box-shadow: inset 0 0 0 2px ${san.primary}, 0 0 0 2px #fff, 0 0 10px rgba(255, 255, 255, 0.35) !important; }
.san-btn.san-secondary { background: rgba(255, 255, 255, 0.08); }
.san-note { font-size: 12px; line-height: 16px; color: ${san.muted}; word-break: break-word; margin-top: 6px; }
.san-track { height: 6px; border-radius: 3px; background: rgba(0, 0, 0, 0.35); overflow: hidden; margin: 8px 0 4px; }
.san-progress { height: 100%; background: #fff; transition: width 0.3s ease; }
.san-progressinfo { display: flex; justify-content: space-between; font-size: 12px; color: ${san.muted}; }
`

const styles: Record<string, CSSProperties> = {
    logo: { width: "100%", height: "auto", display: "block", margin: "6px 0 2px" },
    pluginversion: { fontSize: "11px", lineHeight: "14px", color: san.muted, textAlign: "right", letterSpacing: "0.03em" },
    dot: { width: "10px", height: "10px", borderRadius: "50%", flexShrink: 0, justifySelf: "start" }
}

// Shorten `/home/<user>/...` to `~/...` so the path fits in the panel
const tidyPath = (path: string) => path.replace(/^\/home\/[^/]+/, "~")

// No usable AppImage, so SAN can't be started until one is chosen
const needsAppimage = (status: Status) => !status.running && !status.appimage

// Applied inline, as Steam's own `DialogButton` styles (background, layout, focused/disabled colours) otherwise take priority over the `.san-bar` class
const barbutton = (secondary?: boolean): CSSProperties => ({
    display: "grid",
    gridTemplateColumns: "1.6em minmax(0, 1fr) 1.6em", // `minmax(0, ...)` lets long labels shrink and ellipsise instead of overflowing the bar
    alignItems: "center",
    width: "100%",
    minWidth: 0,
    minHeight: "42px",
    margin: "4px 0", // Steam's own button spacing is lost along with its styles
    padding: "6px 12px",
    boxSizing: "border-box",
    border: "none",
    borderRadius: san.radius,
    background: secondary ? "rgba(255, 255, 255, 0.08)" : san.gradient,
    color: "#fff",
    textAlign: "center",
    fontFamily: san.font,
    fontSize: "15px",
    lineHeight: "20px"
})

// A SAN-style gradient bar button, built on `DialogButton` so it works with controller navigation
const SANButton = ({ icon, label, onClick, disabled, secondary }: { icon: ReactNode, label: string, onClick: () => void, disabled?: boolean, secondary?: boolean }) => (
    <DialogButton className={`san-bar san-btn${secondary ? " san-secondary" : ""}`} style={barbutton(secondary)} disabled={disabled} onClick={onClick}>
        <span className="san-icon">{icon}</span>
        <span className="san-label">{label}</span>
    </DialogButton>
)

const StatusBar = ({ status }: { status: Status }) => {
    const [label, color] =
        status.running && !status.ready ? ["Starting...", san.starting] :
        status.running ? ["Running", san.running] :
        needsAppimage(status) ? ["Stopped", san.problem] :
        ["Stopped", san.stopped]

    const notes = [
        needsAppimage(status) && (status.configured_missing ? "The chosen AppImage no longer exists - choose it again" : "No AppImage chosen yet"),
        !status.running && !status.gamemode && "Waiting for Steam to start in Game Mode...",
        status.external && "Started outside the plugin - stop and start it here to see the tracked game"
    ].filter(Boolean)

    return (
        <div>
            <div className="san-bar">
                <div style={{ ...styles.dot, background: color }} />
                <span className="san-label">{label.toUpperCase()}</span>
                {status.version && <span className="san-end">V{status.version}</span>}
            </div>
            {notes.map(note => <div className="san-note" key={note as string}>{note}</div>)}
        </div>
    )
}

const GameBar = ({ tracking, external }: { tracking: Tracking | null, external: boolean }) => {
    if (external) {
        return (
            <div>
                <div className="san-bar"><span className="san-icon"><FaGamepad /></span><span className="san-label">Game Info Unavailable</span></div>
                <div className="san-note">Game tracking info is only available when SAN is started from this panel</div>
            </div>
        )
    }

    // Matches SAN's main window, which shows "No Game Detected" in red until a game is tracked
    if (!tracking) {
        return <div className="san-bar"><span className="san-icon"><FaGamepad /></span><span className="san-label" style={{ color: san.nogame }}>No Game Detected</span></div>
    }

    const { appid, gamename, ra, unlocked, total, loading, nostats } = tracking
    const percent = total ? Math.round((unlocked / total) * 100) : 0

    return (
        <div>
            <div className="san-bar">
                <span className="san-icon"><FaGamepad /></span>
                <span className="san-label">{gamename || `AppID ${appid}`}</span>
                {ra && <span className="san-end">RA</span>}
            </div>
            {loading ? (
                <div className="san-note">Loading achievements...</div>
            ) : nostats ? (
                <div className="san-note">No achievement data found for this game</div>
            ) : total ? (
                <>
                    <div className="san-track">
                        <div className="san-progress" style={{ width: `${percent}%` }} />
                    </div>
                    <div className="san-progressinfo">
                        <span>{unlocked} / {total} achievements</span>
                        <span>{percent}%</span>
                    </div>
                </>
            ) : (
                <div className="san-note">This game has no achievements</div>
            )}
        </div>
    )
}

const settypetabstyle = (selected: boolean,start: boolean,end: boolean): CSSProperties => ({
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
    minHeight: "2.5em",
    margin: 0,
    padding: "0.5em 0",
    border: "none",
    borderRadius: `${start ? san.radius : 0} ${end ? san.radius : 0} ${end ? san.radius : 0} ${start ? san.radius : 0}`,
    background: selected ? "#fff" : san.gradient,
    opacity: 1,
    transition: "background 0.2s"
})

const SANTabs = ({ tabs, selected, onSelect }: { tabs: { id: NotifyType, src: string }[], selected: NotifyType, onSelect: (id: NotifyType) => void }) => (
    <Focusable flow-children="horizontal" navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD} style={{ display: "grid", gridTemplateColumns: `repeat(${tabs.length},1fr)`, width: "100%", margin: "0.5em 0" }}>
        {tabs.map(({ id, src },i) => (
            <DialogButton key={id} className="san-tab" aria-pressed={selected === id} preferredFocus={selected === id} onGamepadFocus={() => onSelect(id)} onClick={() => onSelect(id)} style={settypetabstyle(selected === id,i === 0,i === tabs.length - 1)}>
                <img src={src} style={{ width: "1.5em", height: "1.5em", objectFit: "contain" }} />
            </DialogButton>
        ))}
    </Focusable>
)

const Content = () => {
    const [status, setStatus] = useState<Status | null>(null)
    const [action, setAction] = useState<Action | null>(null) // The action in progress, shown on its button
    const [selectedType, setSelectedType] = useState<NotifyType>("main")
    const latest = useRef(0) // Only the newest request's response is applied, so a slow response can't overwrite a newer status

    const refresh = async () => {
        const request = ++latest.current
        try {
            const result = await getStatus()
            request === latest.current && setStatus(result)
        } catch (err) {
            console.error("[SAN] Unable to get status:", err)
        }
    }

    useEffect(() => {
        // Polls with a delay after each response (rather than a fixed interval), so slow responses never pile up
        let timer: ReturnType<typeof setTimeout> | undefined
        let active = true
        const poll = async () => {
            await refresh()
            if (active) timer = setTimeout(poll, 2000)
        }

        poll()
        return () => {
            active = false
            clearTimeout(timer)
        }
    }, [])

    const run = async (name: Action, fn: () => Promise<Result>) => {
        setAction(name)
        try {
            notifyResult(await fn())
        } catch (err) {
            toast(`Something went wrong: ${errorMessage(err)}`)
        } finally {
            await refresh()
            setAction(null)
        }
    }

    const header = (
        <>
            <style>{css}</style>
            <PanelSection>
                <PanelSectionRow>
                    <img src={santextlogo} alt="Steam Achievement Notifier" style={styles.logo} />
                    {status?.plugin_version && <div style={styles.pluginversion}>Decky plugin v{status.plugin_version}</div>}
                </PanelSectionRow>
            </PanelSection>
        </>
    )

    if (!status) return <div className="san-panel">{header}<PanelSection><PanelSectionRow><div className="san-note">Loading...</div></PanelSectionRow></PanelSection></div>

    const busy = action !== null
    const choose = () => run("choose", () => chooseAppimage(status))
    
    const { trophymode, setplat } = status
    
    const tabs: { id: NotifyType, src: string }[] = [
        { id: "main", src: santrophy[trophymode ? "bronze" : "main"] },
        ...(trophymode ? [{ id: "semi" as const, src: santrophy.semi }] : []),
        { id: "rare", src: santrophy.rare },
        ...(setplat ? [{ id: "set" as const, src: santrophy.set }] : []),
        { id: "plat", src: santrophy.plat }
    ]
    
    const type = tabs.some(tab => tab.id === selectedType) ? selectedType : "main" // Falls back if the selected tab disappears

    return (
        <div className="san-panel">
            {header}
            <PanelSection title="Status">
                <PanelSectionRow>
                    <StatusBar status={status} />
                </PanelSectionRow>
            </PanelSection>
            {status.running && status.ready && (
                <PanelSection title="Now Tracking">
                    <PanelSectionRow>
                        <GameBar tracking={status.tracking} external={status.external} />
                    </PanelSectionRow>
                </PanelSection>
            )}
            <PanelSection title="Controls">
                <PanelSectionRow>
                    {needsAppimage(status) ? (
                        <SANButton icon={<FaFolderOpen />} label={action === "choose" ? "Choosing..." : "Choose AppImage..."} disabled={busy} onClick={choose} />
                    ) : (
                        <SANButton
                            icon={status.running ? <FaStop /> : <FaPlay />}
                            label={action === "start" ? "Starting..." : action === "stop" ? "Stopping..." : status.running ? "Stop" : "Start"}
                            disabled={busy || (!status.running && !status.gamemode)}
                            onClick={() => status.running ? run("stop", stop) : run("start", start)}
                        />
                    )}
                </PanelSectionRow>
                <PanelSectionRow>
                    <SANTabs tabs={tabs} selected={type} onSelect={setSelectedType} />
                </PanelSectionRow>
                <PanelSectionRow>
                    <SANButton
                        icon={<FaBell />}
                        label={action === "test" ? "Sending..." : "Show Test Notification"}
                        disabled={busy || !status.running || !status.ready}
                        onClick={() => run("test",() => testNotification(type))}
                    />
                </PanelSectionRow>
            </PanelSection>
            <PanelSection title="Settings">
                <PanelSectionRow>
                    <ToggleField
                        label="Start Automatically"
                        description="Launch SAN when Game Mode starts"
                        checked={status.autostart}
                        onChange={async value => {
                            try {
                                await setAutostart(value)
                            } catch (err) {
                                toast(`Unable to save setting: ${errorMessage(err)}`)
                            }
                            await refresh()
                        }}
                    />
                </PanelSectionRow>
                <PanelSectionRow>
                    <SANButton icon={<FaFolderOpen />} label={action === "choose" ? "Applying..." : "Choose AppImage..."} disabled={busy} onClick={choose} secondary />
                    <div className="san-note">
                        {!status.configured ? "No AppImage chosen" : status.configured_missing ? `${tidyPath(status.configured)} no longer exists` : tidyPath(status.configured)}
                    </div>
                </PanelSectionRow>
            </PanelSection>
        </div>
    )
}

export default definePlugin(() => ({
    name: "Steam Achievement Notifier",
    // Left empty: Decky's title row (with its back button) can't be removed, and the SAN logo at the top of the panel acts as the header instead
    titleView: <div className={staticClasses.Title} />,
    content: <Content />,
        icon: (
        <div style={{ width: "2em", height: "2em", display: "flex" }}>
            <img src={sanlogo} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
        </div>
    )
}))
