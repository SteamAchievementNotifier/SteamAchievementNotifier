const path = require("path")
const fs = require("fs")
const { execSync } = require("child_process")
const AdmZip = require("adm-zip")

const root = "SteamAchievementNotifier" // Decky expects a single top-level folder named after the plugin
const files = [
    "plugin.json",
    "package.json",
    "main.py",
    "README.md",
    "LICENSE-TitilliumWeb.txt"
] // Files to be copied into the resulting ZIP

// Builds the Decky plugin and returns the ZIP, so `electron-builder` uploads it alongside the AppImage and also creates it locally in `_release` (via `npm run linux`) for testing
exports.default = async buildResult => {
    if (!buildResult.artifactPaths.some(file => file.endsWith(".AppImage"))) return [] // Linux only

    const deckydir = path.join(__dirname,"decky")
    const { version } = JSON.parse(fs.readFileSync(path.join(deckydir,"package.json"),"utf8"))

    console.log(`[afterAllArtifactBuild] Building Decky plugin V${version}...`)
    
    execSync("npm ci",{ cwd: deckydir, stdio: "inherit" }) // Always use exact locked dep versions in `package-lock.json`
    execSync("npm run build",{ cwd: deckydir, stdio: "inherit" })

    const zip = new AdmZip()

    for (const file of files) {
        zip.addLocalFile(path.join(deckydir,file),root)
    }
    
    zip.addLocalFolder(path.join(deckydir,"dist"),`${root}/dist`,name => !name.endsWith(".map"))

    const out = path.join(buildResult.outDir,`${root}_DeckyPlugin_V${version}.zip`) // Uses plugin version rather than app version
    zip.writeZip(out)
    
    console.log(`[afterAllArtifactBuild] Created "${out}" successfully`)

    return [out]
}