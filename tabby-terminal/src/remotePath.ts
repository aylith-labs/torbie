import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { fileHostKind, isRemoteUncPath } from './pathResolution'

/**
 * What a path is read with. Neither call follows a link at the end of the path
 * it is given, so asking about one part at a time never leaves this machine.
 */
export interface LinkReader {
    lstat: (p: string) => Promise<{ isSymbolicLink: () => boolean }>
    readlink: (p: string) => Promise<string>
}

/** Windows gives up after 63 links. */
const MAX_LINKS = 64

/** `C:\` or `\\server\share\`, the part of a path that cannot be a link. */
const ROOT = /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+(?:\\|$))/i

/** The dots and spaces at the end of a name that most of Windows drops. */
const UNCLEAR_END = /[. ]$/

/** This machine's own names. The short one Windows also answers to is cut at 15 letters. */
export function localHostNames (): string[] {
    const name = os.hostname()
    return [name, name.slice(0, 15)]
}

/**
 * Whether opening this path could connect to another machine.
 *
 * On Windows that sends the user's name and a hash of the password, so nothing
 * a program merely printed may be opened, or even checked for existence, before
 * this says no. `isRemoteUncPath` judges text. This also judges what the text
 * resolves to, and every link on the way there: one part at a time, without
 * following any, because a link in a downloaded folder can lead to a server
 * while the path that names it looks local. What cannot be judged counts as remote.
 *
 * The same rules as `LeadsToRemotePath` in Mullion. A distribution's share
 * is the end of the way: it follows its own links and knows no servers.
 */
export async function leadsToRemotePath (
    input: string,
    onWindows = process.platform === 'win32',
    reader: LinkReader = { lstat: p => fs.promises.lstat(p), readlink: p => fs.promises.readlink(p) },
): Promise<boolean> {
    if (!input) {
        return false
    }
    try {
        const names = localHostNames()
        if (isRemoteUncPath(input, names)) {
            return true
        }
        if (!onWindows) {
            return false
        }
        let text = path.win32.resolve(input)
        if (isRemoteUncPath(text, names)) {
            return true
        }
        if (input.startsWith('\\\\?\\')) {
            // Behind this prefix every name is read as written. One that means
            // something else once it is resolved could be read as one file here
            // and opened as another.
            if (text !== input) {
                return true
            }
            text = text.replace(/^\\\\\?\\(unc\\)?/i, (_, unc) => unc ? '\\\\' : '')
        }

        for (let followed = 0; followed < MAX_LINKS; followed++) {
            const server = /^\\\\([^\\]+)/.exec(text)
            if (server && fileHostKind(server[1], names) === 'wsl') {
                return false
            }
            const root = ROOT.exec(text)?.[0]
            if (!root) {
                return true
            }
            const parts = text.slice(root.length).split('\\').filter(Boolean)
            const next = await followFirstLink(root.replace(/\\*$/, '\\'), parts, followed === 0, names, reader)
            if (typeof next === 'boolean') {
                return next
            }
            text = next
        }
        return true
    } catch {
        return true
    }
}

/** The path behind the first link among the parts, or the answer when there is none. */
async function followFirstLink (root: string, parts: string[], asPrinted: boolean, names: string[], reader: LinkReader): Promise<string | boolean> {
    for (let i = 0; i < parts.length; i++) {
        // `docs:$I30` and `docs::$INDEX_ALLOCATION` are other names for the folder
        // `docs`, and lead where it leads. Asked about as they are, they do not exist.
        const name = parts[i].split(':')[0]
        if (!name) {
            continue
        }
        const here = root + [...parts.slice(0, i), name].join('\\')
        let isLink: boolean
        try {
            isLink = (await reader.lstat(here)).isSymbolicLink()
        } catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
                return false
            }
            throw error
        }
        // Node looks for a name with its last dot, and most of Windows without it.
        // Where both can be meant, what is judged here is not what gets opened.
        if (asPrinted && UNCLEAR_END.test(name)) {
            return true
        }
        if (!isLink) {
            continue
        }

        const target = await reader.readlink(here)
        const rest = parts.slice(i + 1)
        if (asPrinted && rest.some(part => UNCLEAR_END.test(part.split(':')[0]))) {
            return true
        }
        // The kernel's own names, such as \Device\Mup\server. A link can hold them, and
        // Node returns them as they are, looking like folders at the top of the disk.
        if (/^\\(?:device|dosdevices|global\?\?)(?:\\|$)/i.test(target)) {
            return true
        }
        if (/^(?:[a-z]:\\|\\)/i.test(target) && !/^\\[^\\?]/.test(target) && target !== '\\') {
            // On the network "/" is a letter of the server's name, so what looks
            // like "wsl.localhost" may be the start of another one.
            if (target.includes('/') || isRemoteUncPath(target, names) || /(?:^|\\)\.\.?(?:\\|$)/.test(target)) {
                return true
            }
            return [target.replace(/\\+$/, ''), ...rest].join('\\') + (rest.length ? '' : '\\')
        }

        // Relative: from where the link is, or from the top of its disk. A disk has
        // no names with a "/" in them, so reading it as "\" can only refuse more.
        const relative = target.replace(/\//g, '\\')
        if (relative.startsWith('\\\\') || /^[a-z]:/i.test(relative)) {
            return true
        }
        const folder = relative.startsWith('\\') ? [] : parts.slice(0, i)
        for (const part of relative.split('\\')) {
            if (part === '..') {
                folder.pop()
            } else if (part && part !== '.') {
                folder.push(part)
            }
        }
        return root + [...folder, ...rest].join('\\')
    }
    return false
}

/** `\\server\share` of a plain UNC path in lower case, or ''. */
function shareOf (p: string): string {
    const match = /^[\\/]{2}([^\\/?.][^\\/]*)[\\/]([^\\/]+)/.exec(p)
    return match ? `\\\\${match[1]}\\${match[2]}`.toLowerCase() : ''
}

/**
 * Whether a directory that a program printed may be opened, which a new tab, a
 * restored window or a relative link would do with it.
 *
 * A share the user started the pane on is one they chose, so moving around in
 * it is no news to that server. The same goes for a local folder that leads to one.
 */
export async function mayOpenReportedDirectory (
    directory: string,
    startingDirectory: string | null | undefined,
    onWindows = process.platform === 'win32',
    reader?: LinkReader,
): Promise<boolean> {
    if (!await leadsToRemotePath(directory, onWindows, reader)) {
        return true
    }
    if (!startingDirectory || !onWindows) {
        return false
    }
    const names = localHostNames()
    const isRemote = (p: string) => isRemoteUncPath(p, names) || isRemoteUncPath(path.win32.resolve(p), names)
    if (isRemote(directory)) {
        const share = shareOf(directory)
        return !!share && share === shareOf(startingDirectory) && !/(?:^|[\\/])\.\.[. ]*(?:[\\/]|$)/.test(directory)
    }
    if (isRemote(startingDirectory) || !await leadsToRemotePath(startingDirectory, onWindows, reader)) {
        return false
    }
    const start = path.win32.resolve(startingDirectory).replace(/\\+$/, '').toLowerCase()
    const full = path.win32.resolve(directory).toLowerCase()
    return full === start || full.startsWith(start + '\\')
}
