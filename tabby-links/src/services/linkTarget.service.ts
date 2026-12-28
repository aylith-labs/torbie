import { PathHomes, fileHostKind, pathCandidates, pathKind, selectPathCandidate } from '../pathResolution'
import { WslHomes } from '../wslHomes'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { Injectable } from '@angular/core'
import { HostAppService, Platform } from 'tabby-core'
import { BaseTerminalTabComponent, leadsToRemotePath } from 'tabby-terminal'

/** What a hovered match resolves to, once paths and WSL have been sorted out. */
export interface ResolvedTarget {
    /** The URI to open / copy, or '' when there is nothing to open yet. */
    link: string
    /** An absolute filesystem path, or '' when this is not a file. */
    filePath: string
    /** A second line for the card, shown only when it says something new. */
    display: string
    /** The path, when it is or may lead to another machine. Nothing has looked at it yet. */
    remotePath?: string
}

function parseUrl (text: string): URL | null {
    try {
        return new URL(text)
    } catch {
        return null
    }
}

/**
 * The ASCII form of a URI's host, when it is not what the link appears to say.
 *
 * `аpple.com` with a Cyrillic а is a different domain from `apple.com` and
 * looks identical in a terminal font. `new URL()` normalises the host to
 * punycode, so a `xn--` prefix that the written form does not have is exactly
 * the case worth naming — that is the whole homograph attack. Returns '' when
 * there is nothing surprising, which is almost always.
 *
 * The Windows Terminal fork does this by comparing `AbsoluteCanonicalUri`
 * against `AbsoluteUri` (`TermControl.cpp:3839-3867`).
 */
export function punycodeHost (text: string): string {
    const url = parseUrl(text)
    if (!url?.hostname.includes('xn--')) {
        return ''
    }
    // The authority as actually written, so an author who typed the punycode
    // themselves is not warned about their own spelling.
    const written = /^[^:]+:\/\/(?:[^@/]*@)?([^/?#]+)/.exec(text)?.[1] ?? ''
    const bare = written.replace(/:\d+$/, '').toLowerCase()
    if (!bare || bare === url.hostname) {
        return ''
    }
    return url.hostname
}

/**
 * A URI with its fragment removed.
 *
 * Everything from the first `#` is the fragment (RFC 3986 §3.5) and no
 * filesystem can act on one: `file:///home/me/routes.yaml#L6-L7`, which is what
 * Claude Code emits for `routes.yaml:6-7`, names a file that does not exist. A
 * `#` that genuinely belongs to a name has to arrive as `%23`, so a literal one
 * is always the delimiter — which is why this runs *before* percent-decoding
 * and never after.
 */
export function stripFragment (uri: string): string {
    const hash = uri.indexOf('#')
    return hash === -1 ? uri : uri.substring(0, hash)
}

/** Percent-decoding that cannot take the link down with it. */
function percentDecode (text: string): string {
    try {
        return decodeURIComponent(text)
    } catch {
        // A stray `%` is not a reason to lose the whole hover.
        return text
    }
}

function backslashes (posix: string): string {
    return posix.replace(/\//g, '\\')
}

/**
 * Whether a string is worth asking the filesystem about at all.
 *
 * A relative path deliberately is not: text rules match things like an issue
 * key, and `fs.access('ACME-8209')` is answered against the *app's* working
 * directory, where it could plausibly exist and would then be offered as this
 * link's file.
 */
function isRooted (p: string): boolean {
    return /^(?:[a-zA-Z]:[\\/]|[\\/])/.test(p)
}

/** The machine and the path a `file://` address names, or null for anything else. */
function splitFileUri (input: string): { authority: string, path: string } | null {
    if (!/^file:\/\//i.test(input)) {
        return null
    }
    const body = stripFragment(input).substring('file://'.length)
    const slash = body.indexOf('/')
    return {
        authority: percentDecode(slash === -1 ? body : body.substring(0, slash)),
        path: percentDecode(slash === -1 ? '/' : body.substring(slash)),
    }
}

/**
 * `\\server\…` for a `file://server/…` address of another machine, or ''. What is no
 * plain name, such as the "C:" of a mistyped `file://C:/x`, stays an address.
 */
export function remoteFileUriPath (input: string, localNames: readonly string[] = []): string {
    const uri = splitFileUri(input)
    return uri && /^[\w.-]+$/.test(uri.authority) && fileHostKind(uri.authority, localNames) === 'remote' ? `\\\\${uri.authority}${backslashes(uri.path)}` : ''
}

/**
 * The filesystem path a matched link points at, before anyone asks whether it
 * exists. `''` when the match is not a path at all.
 *
 * `distro` is the answer from `LinkTargetService.distroHost` — a name, `''` for
 * a WSL tab whose distro could not be named, or null for a tab that is not WSL.
 * Nothing here touches the filesystem or the registry, so the whole translation
 * is testable on its own; this is a port of the Windows Terminal fork's
 * `Utils::ResolveFileUriTarget`, minus the parts that only exist because
 * `PathCreateFromUrlW` mis-decodes UTF-8 escapes a byte at a time.
 *
 * `homes` is what `~/` expands against (Lintel rule 6): key '' for the host's
 * own home, a distro's name for that distro's. With no home for whoever
 * printed the path, a `~/` path resolves to nothing rather than to a guess.
 */
export function filesystemPath (input: string, distro: string | null, onWindows: boolean, homes: PathHomes = {}, localNames: readonly string[] = []): string {
    let candidate = input

    const uri = splitFileUri(candidate)
    if (uri) {
        const authority = uri.authority
        candidate = uri.path

        // `file://server/share/x` is a UNC path — and that is the form editors
        // already emit for WSL, `file://wsl.localhost/Ubuntu/…`, which names its
        // own distro and so needs no guessing. `localhost` is the empty
        // authority spelled out (RFC 8089).
        if (authority && authority.toLowerCase() !== 'localhost') {
            // Lintel rule 7: another machine's file is no local path. As
            // `\\server\…` a hover would open an SMB connection to it.
            if (fileHostKind(authority, localNames) === 'remote') return ''
            return onWindows ? `\\\\${authority}${backslashes(candidate)}` : candidate
        }
        // `file:///c:/x` — drop the empty authority's slash on Windows.
        if (/^\/[a-zA-Z]:/.test(candidate)) {
            candidate = candidate.substring(1)
            return onWindows ? backslashes(candidate) : candidate
        }
    }

    const candidates = pathCandidates(candidate, onWindows, distro, [], homes)
    return candidates[0]?.path ?? (isRooted(candidate) ? candidate : '')
}

/**
 * How long a hover waits for a WSL home it has never read before. Past this the
 * `~/` path is unresolved for that hover, and the read finishes into the cache
 * for the next one.
 */
const WSL_HOME_WAIT_MS = 1000

@Injectable({ providedIn: 'root' })
export class LinkTargetService {
    /** Shared with nothing else; per distro, successes only. */
    readonly wslHomes = new WslHomes()

    constructor (private hostApp: HostAppService) { }

    /**
     * The homes `~/` may expand against for a path printed in this tab —
     * `distro` as `distroHost` answers it.
     *
     * Not WSL: the host's own home (`os.homedir()`, the Windows profile
     * directory on Windows). A named WSL distro: that distro's home, once it
     * has been read — never the Windows one in its place. A WSL tab whose
     * distro could not be named: nothing, since the home of an unknown
     * distribution is not something to guess.
     */
    async homesFor (distro: string | null, text: string): Promise<PathHomes> {
        if (distro === null) {
            return { '': os.homedir() }
        }
        if (!distro || pathKind(text) !== 'home') {
            return {}
        }
        const home = await this.wslHomes.within(distro, WSL_HOME_WAIT_MS)
        return home ? { [distro]: home } : {}
    }

    /**
     * The distro a tab is running, or null when it is not a WSL tab.
     *
     * Mirrors `WSLDirectoryPickerService.getDistro` rather than importing it:
     * that service lives in `tabby-local`, which is not loaded on every
     * platform, and this is ten lines of string handling. WSL shells are stored
     * as `wsl.exe` with `['-d', <distro>]`; the default distro has no `-d`.
     */
    wslDistro (tab: BaseTerminalTabComponent<any> | null): string | null {
        const options: any = tab?.profile?.options
        const executable = String(options?.command ?? '')
            .trim()
            .replace(/^"+|"+$/g, '')
            .split(/[\\/]/)
            .pop()
            ?.toLowerCase()
        if (executable !== 'wsl.exe') {
            return null
        }
        const args: string[] = options?.args ?? []
        const flag = args.findIndex(a => a === '-d' || a === '--distribution')
        return flag !== -1 && args[flag + 1] ? args[flag + 1] : ''
    }

    /**
     * The distro whose share a POSIX path in this tab belongs to: its name, ''
     * when the tab is WSL but the distro could not be named, or null when the
     * tab is not WSL at all.
     */
    distroHost (tab: BaseTerminalTabComponent<any> | null): string | null {
        const distro = this.wslDistro(tab)
        if (distro === null) {
            return null
        }
        return distro === '' ? this.defaultDistroHost() : distro
    }

    /**
     * Turn a matched string into something the card's buttons can act on.
     *
     * `convert` comes from the matching `LinkHandler`, which is what untildifies
     * and resolves a relative path against the tab's working directory.
     *
     * The handler's own `verify` is deliberately not consulted. It is
     * `fs.access` on the string as written (`tabby-linkifier/src/handlers.ts`),
     * which for `/home/you/notes.md` asks Windows about `C:\home\you\notes.md`
     * — so every WSL path failed the test that gated the translation that would
     * have made it real. Existence is asked once, here, of the path we would
     * actually open.
     */
    async resolve (
        text: string,
        converted: string,
        tab: BaseTerminalTabComponent<any> | null,
    ): Promise<ResolvedTarget> {
        const onWindows = this.hostApp.platform === Platform.Windows
        // A bare path is literal; URI decoding belongs only to file:// inputs.
        // `~/` is a path too, and expands here against the home of whoever
        // printed it — not the handler's `untildify`, which always means the
        // Windows user.
        const input = pathKind(text) !== 'none' ? text : (converted || text)
        const distro = this.distroHost(tab)
        const homes = await this.homesFor(distro, input)
        const localNames = [os.hostname()]
        const candidatePath = filesystemPath(input, distro, onWindows, homes, localNames)
        const candidates = pathCandidates(candidatePath, onWindows, distro,
            onWindows && pathKind(candidatePath) === 'posix' ? this.registeredDistros() : [], homes)
        // A file on another machine is never probed: this runs on hover.
        const remote = await Promise.all(candidates.map(candidate => leadsToRemotePath(candidate.path, onWindows)))
        const remotePath = candidates.find((_, index) => remote[index])?.path
            ?? (onWindows ? remoteFileUriPath(input, localNames) : '')
        if (remotePath) {
            return { link: text, filePath: '', display: 'This may be on another computer, so it is not previewed.', remotePath }
        }
        const presence = await Promise.all(candidates.map(candidate => this.exists(candidate.path)))
        const selected = selectPathCandidate(candidates, presence)
        if (!selected) {
            const ambiguous = presence.filter(Boolean).length > 1
            return { link: text, filePath: '', display: ambiguous ? 'Path exists in multiple WSL distributions; use a path naming the distribution.' : '' }
        }
        const candidate = selected.path
        return {
            link: text,
            filePath: candidate,
            // Only worth a line when it is not simply the text again.
            display: path.normalize(candidate) === path.normalize(text) ? '' : candidate,
        }
    }

    /**
     * The default WSL distro's name, which `\\wsl.localhost\` needs — there is
     * no "default" share to fall back on.
     *
     * Finding it costs a registry read, so it is done once and remembered. It
     * used to be skipped entirely, which meant the most ordinary WSL tab there
     * is — `wsl` with no `-d` — silently had no Copy path and no Show in
     * folder. The registry is read rather than `wsl.exe -l` because launching
     * WSL from a hover is exactly the kind of thing that stalls a UI thread,
     * and this is one synchronous key lookup.
     */
    private defaultDistro: string | null = null

    private defaultDistroHost (): string {
        const cached = this.defaultDistro
        if (cached !== null) {
            return cached
        }
        let name = ''
        try {
            const wnr = require('windows-native-registry')
            const base = 'Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
            const guid = wnr.getRegistryKey(wnr.HK.CU, base)?.DefaultDistribution?.value
            if (guid) {
                name = wnr.getRegistryKey(wnr.HK.CU, `${base}\\${guid}`)?.DistributionName?.value ?? ''
            }
        } catch {
            // No registry module, no WSL, or a shape we don't recognise. A
            // missing path is the same outcome as before, not an error.
        }
        this.defaultDistro = name
        return name
    }

    private registeredDistros (): string[] {
        try {
            const wnr = require('windows-native-registry')
            const base = 'Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
            return wnr.listRegistrySubkeys(wnr.HK.CU, base).slice(0, 32)
                .map(key => wnr.getRegistryKey(wnr.HK.CU, `${base}\\${key}`)?.DistributionName?.value)
                .filter(name => typeof name === 'string' && name.length > 0)
        } catch { return [] }
    }

    private async exists (p: string): Promise<boolean> {
        try {
            await fs.access(p)
            return true
        } catch {
            return false
        }
    }
}
