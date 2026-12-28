// Shared from Lintel paths/. Run conformance/sync-paths.mjs to update.
/** Lintel path policy. Hosts supply registered distributions and home directories, and perform I/O. */
export type PathKind = 'windows' | 'unc' | 'posix' | 'home' | 'none'
export interface PathCandidate { path: string; distro: string | null }
/** Home directories the host knows, by distribution. The key '' is the host's own home: the Windows profile directory on Windows, the local POSIX home elsewhere. */
export type PathHomes = Readonly<Record<string, string>>
export function pathKind (text: string): PathKind {
    if (/^[a-z]:[\\/]/i.test(text)) return 'windows'
    if (text.startsWith('\\\\') || text.startsWith('//')) return 'unc'
    if (text.startsWith('~/')) return 'home'
    return text.startsWith('/') ? 'posix' : 'none'
}
function findHome (homes: PathHomes, distro: string): string | null {
    const home = homes[distro]
    if (!home) return null
    return home.length > 1 ? home.replace(/[\\/]+$/, '') || home[0] : home
}
export function pathCandidates (text: string, onWindows: boolean, sourceDistro: string | null, distros: readonly string[] = [], homes: PathHomes = {}): PathCandidate[] {
    const kind = pathKind(text)
    if (kind === 'none') return []
    if (kind === 'home') {
        // "~" means the home of whoever printed it, which the host has to know.
        // Never probe other distributions for it, and never guess a home.
        const rest = text.slice(1)
        if (!onWindows || !sourceDistro) {
            const home = findHome(homes, '')
            return home ? [{ path: home + (onWindows ? rest.replace(/\//g, '\\') : rest), distro: null }] : []
        }
        const home = findHome(homes, sourceDistro)
        if (!home || pathKind(home) !== 'posix') return []
        return pathCandidates(home === '/' ? rest : home + rest, true, sourceDistro)
    }
    if (!onWindows || kind === 'windows' || kind === 'unc') return [{ path: text, distro: null }]
    const mount = /^\/mnt\/([a-zA-Z])(?:\/|$)/.exec(text)
    if (mount) return [{ path: mount[1].toUpperCase() + ':\\' + text.slice(mount[0].length).replace(/\//g, '\\'), distro: null }]
    // The producing distribution is authoritative. Never open a same-named file
    // from another distribution just because the source file was removed.
    const names = sourceDistro ? [sourceDistro] : [...new Set(distros.filter(Boolean))]
    return names.map(distro => ({ path: '\\\\wsl.localhost\\' + distro + text.replace(/\//g, '\\'), distro }))
}
export function selectPathCandidate (candidates: readonly PathCandidate[], exists: readonly boolean[]): PathCandidate | null {
    const found = candidates.filter((_, index) => exists[index])
    return found.length === 1 ? found[0] : null
}
/** Whose file a file:// host, or a UNC path's server, names. The host supplies its own machine names; '' and localhost are always local. */
export type FileHostKind = 'local' | 'wsl' | 'remote'
export function fileHostKind (host: string, localNames: readonly string[] = []): FileHostKind {
    const name = host.toLowerCase()
    if (!name || ['localhost', '127.0.0.1', '::1'].includes(name) || localNames.some(local => local.toLowerCase() === name)) return 'local'
    return name === 'wsl$' || name === 'wsl.localhost' ? 'wsl' : 'remote'
}
/**
 * A \\server\... or //server/... path on another machine, the \\.\ device namespace included. Never touched without a click.
 * Windows resolves ".." before it opens a path, so //?/C:/../UNC/server/share is a file on "server": a ".." that can leave
 * the drive or the server counts as remote. This only sees the text. A host on Windows also asks it about the resolved path,
 * since a relative one may be in a working directory on another machine.
 */
export function isRemoteUncPath (path: string, localNames: readonly string[] = []): boolean {
    if (path.includes('\0')) return true // what opens it stops there
    if (/^[\\/]\?\?[\\/]/.test(path)) return true // \??\ is the kernel's spelling of \\?\, and is opened as it is
    if (!/^[\\/]{2}/.test(path)) return false
    // After exactly \\?\ a "/" is a letter like any other, so "localhost/x" is one name there.
    if (path.startsWith('\\\\?\\') && path.includes('/')) return true
    let rest = path.slice(2)
    // Also with the dots and spaces after it that some layers of Windows drop. A share cannot be
    // left, so after \\server\share a ".." stays on that server.
    const parts = rest.split(/[\\/]/).filter(Boolean)
    const parent = parts.findIndex(part => /^\.\.[. ]*$/.test(part))
    if (parent >= 0 && (parent < 2 || /^[?.]/.test(rest))) return true
    if (/^\?[\\/]/.test(rest)) {
        rest = rest.slice(2)
        if (/^[a-z]:/i.test(rest)) return false
        if (!/^unc[\\/]/i.test(rest)) return true
        rest = rest.slice(4)
    }
    const server = rest.split(/[\\/]/, 1)[0]
    if (!server || server === '.' || fileHostKind(server, localNames) === 'remote') return true
    // \\localhost\pipe\x is \\.\pipe\x: a program that listens, not a file.
    return /^[\\/]+(pipe|mailslot)[. ]*([\\/]|$)/i.test(rest.slice(server.length))
}
