import { ButtonItem, PanelSection, PanelSectionRow, ToggleField, Field, staticClasses } from "@decky/ui"
import { callable, definePlugin, openFilePicker, toaster } from "@decky/api"
import { CSSProperties, useEffect, useRef, useState } from "react"
import { FaTrophy } from "react-icons/fa"
import { santextlogo } from "./logo"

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
    version: string | null,
    tracking: Tracking | null,
    autostart: boolean,
    home: string
}
type Result = { ok: boolean, message: string }
type Action = "start" | "stop" | "test" | "choose"

const getStatus = callable<[], Status>("get_status")
const setAutostart = callable<[value: boolean], boolean>("set_autostart")
const start = callable<[], Result>("start")
const stop = callable<[], Result>("stop")
const testNotification = callable<[], Result>("test_notification")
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

const colors = {
    muted: "#8b929a",
    running: "#59bf40",
    starting: "#e0a526",
    stopped: "#5c636b",
    problem: "#c04040",
    bar: "#1a9fff",
    track: "#23262e"
}

const styles: Record<string, CSSProperties> = {
    small: { fontSize: "12px", color: colors.muted, lineHeight: "16px", wordBreak: "break-word" },
    status: { display: "flex", alignItems: "center", gap: "8px", fontWeight: "bold" },
    dot: { width: "10px", height: "10px", borderRadius: "50%", flexShrink: 0 },
    gamename: { fontSize: "16px", fontWeight: "bold", margin: "0 0 2px", lineHeight: "20px" },
    track: { height: "6px", borderRadius: "3px", background: colors.track, overflow: "hidden", margin: "6px 0 4px" },
    progress: { height: "100%", background: colors.bar, transition: "width 0.3s ease" },
    progressinfo: { display: "flex", justifyContent: "space-between", fontSize: "12px", color: colors.muted },
    // The logo's dark blue text needs a light backing to be readable on the Quick Access Menu's dark background
    banner: { background: "#f4f6fb", borderRadius: "6px", padding: "8px 10px", margin: "8px 0 4px" },
    logo: { width: "100%", height: "auto", display: "block" }
}

// Shorten `/home/<user>/...` to `~/...` so the path fits in the panel
const tidyPath = (path: string) => path.replace(/^\/home\/[^/]+/, "~")

// No usable AppImage, so SAN can't be started until one is chosen
const needsAppimage = (status: Status) => !status.running && !status.appimage

const StatusRow = ({ status }: { status: Status }) => {
    const [label, color] =
        status.running && !status.ready ? ["Starting...", colors.starting] :
        status.running ? ["Running", colors.running] :
        needsAppimage(status) ? ["Stopped", colors.problem] :
        ["Stopped", colors.stopped]

    const notes = [
        needsAppimage(status) && (status.configured_missing ? "The chosen AppImage no longer exists - choose it again" : "No AppImage chosen yet"),
        !status.running && !status.gamemode && "Waiting for Steam to start in Game Mode...",
        status.external && "Started outside the plugin - stop and start it here to see the tracked game"
    ].filter(Boolean)

    return (
        <PanelSectionRow>
            <Field
                label={
                    <div style={styles.status}>
                        <div style={{ ...styles.dot, background: color }} />
                        {label}
                    </div>
                }
                bottomSeparator="none"
            >
                {status.version && <span style={{ color: colors.muted }}>v{status.version}</span>}
            </Field>
            {notes.length > 0 && (
                <div style={{ ...styles.small, marginTop: "-6px", paddingBottom: "8px" }}>
                    {notes.map(note => <div key={note as string}>{note}</div>)}
                </div>
            )}
        </PanelSectionRow>
    )
}

const TrackingCard = ({ tracking, external }: { tracking: Tracking | null, external: boolean }) => {
    if (external) return <div style={styles.small}>Game tracking info is only available when SAN is started from this panel</div>
    if (!tracking) return <div style={styles.small}>Waiting for a game to launch...</div>

    const { appid, gamename, ra, unlocked, total, loading, nostats } = tracking
    const percent = total ? Math.round((unlocked / total) * 100) : 0

    return (
        <div>
            <div style={styles.gamename}>{gamename || `AppID ${appid}`}</div>
            {ra && <div style={styles.small}>RetroAchievements</div>}
            {loading ? (
                <div style={styles.small}>Loading achievements...</div>
            ) : nostats ? (
                <div style={styles.small}>No achievement data found for this game</div>
            ) : total ? (
                <>
                    <div style={styles.track}>
                        <div style={{ ...styles.progress, width: `${percent}%` }} />
                    </div>
                    <div style={styles.progressinfo}>
                        <span>{unlocked} / {total} achievements</span>
                        <span>{percent}%</span>
                    </div>
                </>
            ) : (
                <div style={styles.small}>This game has no achievements</div>
            )}
        </div>
    )
}

const Content = () => {
    const [status, setStatus] = useState<Status | null>(null)
    const [action, setAction] = useState<Action | null>(null) // The action in progress, shown on its button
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

    if (!status) return <PanelSection><PanelSectionRow><div style={styles.small}>Loading...</div></PanelSectionRow></PanelSection>

    const busy = action !== null
    const choose = () => run("choose", () => chooseAppimage(status))

    return (
        <>
            <PanelSection>
                <PanelSectionRow>
                    <div style={styles.banner}>
                        <img src={santextlogo} alt="Steam Achievement Notifier" style={styles.logo} />
                    </div>
                </PanelSectionRow>
            </PanelSection>
            <PanelSection title="Status">
                <StatusRow status={status} />
            </PanelSection>
            {status.running && status.ready && (
                <PanelSection title="Now Tracking">
                    <PanelSectionRow>
                        <TrackingCard tracking={status.tracking} external={status.external} />
                    </PanelSectionRow>
                </PanelSection>
            )}
            <PanelSection title="Controls">
                <PanelSectionRow>
                    {needsAppimage(status) ? (
                        <ButtonItem layout="below" disabled={busy} onClick={choose}>
                            {action === "choose" ? "Choosing..." : "Choose AppImage..."}
                        </ButtonItem>
                    ) : (
                        <ButtonItem
                            layout="below"
                            disabled={busy || (!status.running && !status.gamemode)}
                            onClick={() => status.running ? run("stop", stop) : run("start", start)}
                        >
                            {action === "start" ? "Starting..." : action === "stop" ? "Stopping..." : status.running ? "Stop" : "Start"}
                        </ButtonItem>
                    )}
                </PanelSectionRow>
                <PanelSectionRow>
                    <ButtonItem layout="below" disabled={busy || !status.running || !status.ready} onClick={() => run("test", testNotification)}>
                        {action === "test" ? "Sending..." : "Show Test Notification"}
                    </ButtonItem>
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
                    <ButtonItem
                        layout="below"
                        disabled={busy}
                        description={!status.configured ? "No AppImage chosen" : status.configured_missing ? `${tidyPath(status.configured)} no longer exists` : tidyPath(status.configured)}
                        onClick={choose}
                    >
                        {action === "choose" ? "Applying..." : "Choose AppImage..."}
                    </ButtonItem>
                </PanelSectionRow>
            </PanelSection>
        </>
    )
}

export default definePlugin(() => ({
    name: "Steam Achievement Notifier",
    titleView: <div className={staticClasses.Title} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>SAN</div>,
    content: <Content />,
    icon: <FaTrophy />
}))
