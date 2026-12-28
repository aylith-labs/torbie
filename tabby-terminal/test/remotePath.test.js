// A path that a program printed never reaches another machine by being looked at.
//
//   node tabby-terminal/test/remotePath.test.js
//
// `leadsToRemotePath` is checked three ways: the text cases of Lintel, whose policy
// it uses; a made-up disk with links, which works on every system; and, on Windows,
// real links in a temporary folder. The real ones that lead to a server name one that
// does not exist, and the reader is watched, so nothing here connects to anything.

const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')

const REPO = path.resolve(__dirname, '../..')

let passed = 0
let failed = 0
function check (name, actual, expected) {
    const a = JSON.stringify(actual)
    const e = JSON.stringify(expected)
    if (a === e) {
        passed++
    } else {
        failed++
        console.log(`FAIL ${name}\n  expected ${e}\n  actual   ${a}`)
    }
}

const ts = require(path.join(REPO, 'node_modules/typescript'))
Module._extensions['.ts'] = function (module, filename) {
    module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
    }).outputText, filename)
}
const { leadsToRemotePath, mayOpenReportedDirectory } = require(path.join(REPO, 'tabby-terminal/src/remotePath.ts'))
const { isRemoteUncPath } = require(path.join(REPO, 'tabby-terminal/src/pathResolution.ts'))

/** A disk: what is at each path. A string is a link and where it leads. */
function disk (entries) {
    const at = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), v]))
    const asked = []
    const get = p => {
        asked.push(p)
        const found = at.get(p.replace(/\\$/, '').toLowerCase())
        if (found === undefined) throw Object.assign(new Error(`no ${p}`), { code: 'ENOENT' })
        if (found instanceof Error) throw found
        return found
    }
    return {
        asked,
        lstat: async p => { const found = get(p); return { isSymbolicLink: () => typeof found === 'string' } },
        readlink: async p => get(p),
    }
}
const denied = Object.assign(new Error('denied'), { code: 'EACCES' })

async function main () {
    console.log('── both copies of the shared policy ──')
    // Lintel's sync writes the one in tabby-links. The packages cannot import each other's sources.
    check('tabby-terminal has the same pathResolution.ts as tabby-links',
        fs.readFileSync(path.join(REPO, 'tabby-terminal/src/pathResolution.ts'), 'utf8')
            === fs.readFileSync(path.join(REPO, 'tabby-links/src/pathResolution.ts'), 'utf8'), true)

    console.log('── the shared text cases ──')
    const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'remotePathCases.json'), 'utf8'))
    for (const c of cases) {
        check(`policy: ${c.uncPath}`, isRemoteUncPath(c.uncPath, c.localNames), c.remote)
        if (c.remote && !c.localNames) {
            const d = disk({})
            check(`refused: ${c.uncPath}`, await leadsToRemotePath(c.uncPath, true, d), true)
            check(`and not looked at: ${c.uncPath}`, d.asked, [])
        }
    }

    console.log('── links on the way ──')
    const plain = {}
    const entries = {
        'C:\\repo': plain, 'C:\\repo\\docs': plain, 'C:\\repo\\docs\\a.md': plain, 'C:\\repo\\sub': plain,
        'C:\\repo\\evil': '\\\\server\\share',
        'C:\\repo\\evil.md': '\\\\server\\share\\a.md',
        'C:\\repo\\slash': '\\\\wsl.localhost/evil\\share',
        'C:\\repo\\kernel': '\\??\\UNC\\server\\share',
        'C:\\repo\\device': '\\\\.\\pipe\\x',
        'C:\\repo\\mup': '\\Device\\Mup\\server\\share',
        'C:\\repo\\dos': '\\DosDevices\\UNC\\server\\share',
        'C:\\repo\\global': '\\GLOBAL??\\UNC\\server\\share',
        'C:\\repo\\devices': '\\repo\\docs',
        'C:\\repo\\parent': 'C:\\repo\\..\\x',
        'C:\\repo\\near': 'C:\\repo\\docs\\',
        'C:\\repo\\wsl': '\\\\wsl.localhost\\Ubuntu\\home',
        'C:\\repo\\here': '\\\\localhost\\C$\\repo\\docs',
        'C:\\repo\\sub\\up': '..\\evil',
        'C:\\repo\\sub\\upslash': '../evil',
        'C:\\repo\\sub\\top': '\\repo\\evil',
        'C:\\repo\\sub\\double': '//server/share',
        'C:\\repo\\sub\\fine': '..\\docs',
        'C:\\repo\\sub\\drive': 'D:x',
        'C:\\repo\\chain': 'C:\\repo\\sub\\up',
        'C:\\repo\\round': 'C:\\repo\\round',
        'C:\\repo\\locked': denied,
        'C:\\repo\\dot.': plain, 'C:\\repo\\dot': '\\\\server\\share',
        'C:\\repo\\docs\\dot.': plain,
        '\\\\localhost\\C$\\repo': plain, '\\\\localhost\\C$\\repo\\docs': plain, '\\\\localhost\\C$\\repo\\evil': '\\\\server\\share',
    }
    for (const [text, expected] of [
        ['C:\\repo\\docs\\a.md', false],
        ['C:/repo/docs/a.md', false],
        ['C:\\repo\\docs\\missing.md', false],
        ['C:\\nothing\\evil\\a.md', false],
        ['C:\\', false],
        ['', false],
        ['C:\\repo\\evil', true],
        ['C:\\repo\\evil\\deep\\a.md', true],
        ['C:/repo/docs/../evil/a.md', true],
        ['\\\\?\\C:\\repo\\evil\\a.md', true],
        ['\\\\?\\C:\\repo\\docs\\a.md', false],
        ['c:\\REPO\\Evil\\a.md', true],
        ['C:\\repo\\evil.md', true],
        ['C:\\repo\\evil:$I30\\a.md', true],
        ['C:\\repo\\evil::$INDEX_ALLOCATION\\a.md', true],
        ['C:\\repo\\docs:$I30\\a.md', false],
        ['C:\\repo\\docs\\a.md:stream', false],
        ['C:\\repo\\slash\\a.md', true],
        ['C:\\repo\\kernel\\a.md', true],
        ['C:\\repo\\device', true],
        ['C:\\repo\\mup\\a.md', true],
        ['C:\\repo\\dos\\a.md', true],
        ['C:\\repo\\global\\a.md', true],
        ['C:\\repo\\devices\\a.md', false],
        ['C:\\repo\\parent\\a.md', true],
        ['C:\\repo\\near\\a.md', false],
        ['C:\\repo\\near\\..\\evil\\a.md', true],
        ['C:\\repo\\wsl\\me\\a.md', false],
        ['C:\\repo\\here\\a.md', false],
        ['\\\\localhost\\C$\\repo\\docs', false],
        ['\\\\localhost\\C$\\repo\\evil\\a.md', true],
        ['C:\\repo\\sub\\up\\a.md', true],
        ['C:\\repo\\sub\\upslash\\a.md', true],
        ['C:\\repo\\sub\\top\\a.md', true],
        ['C:\\repo\\sub\\double\\a.md', true],
        ['C:\\repo\\sub\\fine\\a.md', false],
        ['C:\\repo\\sub\\drive', true],
        ['C:\\repo\\chain\\a.md', true],
        ['C:\\repo\\round', true],
        ['C:\\repo\\locked\\a.md', true],
        // Windows opens "dot." as "dot", which is the link.
        ['C:\\repo\\dot.\\a.md', true],
        ['C:\\repo\\near\\dot.', true],
        // Nothing has this name, and nothing here opens it as another one.
        ['C:\\repo\\docs.\\a.md', false],
        ['\\\\wsl.localhost\\Ubuntu\\home\\me\\ends with a dot.', false],
        ['//wsl$/Ubuntu/etc/hosts', false],
    ]) {
        check(`${text || '(nothing)'}`, await leadsToRemotePath(text, true, disk(entries)), expected)
    }
    const d = disk(entries)
    await leadsToRemotePath('C:\\repo\\evil\\deep\\a.md', true, d)
    check('nothing behind the link was looked at', d.asked, ['C:\\repo', 'C:\\repo\\evil', 'C:\\repo\\evil'])
    const w = disk(entries)
    await leadsToRemotePath('\\\\wsl.localhost\\Ubuntu\\home', true, w)
    check('a distribution is not asked', w.asked, [])
    check('elsewhere a path is what it says', await leadsToRemotePath('/repo/evil', false, disk({})), false)

    console.log('── directories a program reported ──')
    for (const [name, directory, start, expected] of [
        ['a local one', 'C:\\repo\\docs', 'C:\\repo', true],
        // It is resolved against the current drive, which only Windows has.
        ...process.platform === 'win32' ? [['one of a Linux shell', '/home/me/project', null, true]] : [],
        ['on a server', '\\\\server\\share\\x', 'C:\\repo', false],
        ['on a server, with no start', '//server/share/x', null, false],
        ['on the share the pane was started on', '\\\\server\\share\\x', '\\\\Server\\Share', true],
        ['the same with slashes', '//server/share/x', '\\\\server\\share\\y', true],
        ['on another share of that server', '\\\\server\\other\\x', '\\\\server\\share', false],
        ['out of the share', '\\\\server\\share\\..\\other', '\\\\server\\share', false],
        ['through a link', 'C:\\repo\\evil\\x', 'C:\\repo', false],
        ['through the link the pane was started on', 'C:\\repo\\evil\\x', 'C:\\repo\\evil\\', true],
        ['through another link', 'C:\\repo\\evil.md', 'C:\\repo\\evil', false],
        ['disguised', '//?/C:/../UNC/server/share', '\\\\server\\share', false],
    ]) {
        check(name, await mayOpenReportedDirectory(directory, start, true, disk(entries)), expected)
    }

    check('one of a Linux shell, on Linux', await mayOpenReportedDirectory('/home/me/project', null, false, disk({})), true)

    if (process.platform === 'win32') {
        console.log('── real links ──')
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'torbie-remote-'))
        const server = '\\\\torbie-test-no-such-server.invalid\\share'
        const leads = async p => {
            const asked = []
            const watched = f => p => { asked.push(p); return fs.promises[f](p) }
            const answer = await leadsToRemotePath(p, true, { lstat: watched('lstat'), readlink: watched('readlink') })
            check(`only local names were read for ${path.relative(folder, p)}`, asked.filter(p => !/^[a-z]:\\/i.test(p)), [])
            return answer
        }
        try {
            fs.mkdirSync(path.join(folder, 'docs'))
            fs.writeFileSync(path.join(folder, 'docs', 'a.md'), 'text')
            fs.symlinkSync(path.join(folder, 'docs'), path.join(folder, 'junction'), 'junction')
            check('a file', await leads(path.join(folder, 'docs', 'a.md')), false)
            check('through a junction', await leads(path.join(folder, 'junction', 'a.md')), false)
            check('a system folder', await leads('C:\\Windows\\System32\\drivers\\etc\\hosts'), false)
            let made = true
            try {
                fs.symlinkSync(server, path.join(folder, 'link'), 'dir')
                fs.symlinkSync('..\\link', path.join(folder, 'docs', 'up'), 'dir')
            } catch (error) {
                made = false
                console.log(`skipped: symbolic links cannot be made here (${error.code})`)
            }
            if (made) {
                const started = Date.now()
                check('a link to a server', await leads(path.join(folder, 'link', 'a.md')), true)
                check('the same by another name of the folder', await leads(path.join(folder, 'link') + ':$I30\\a.md'), true)
                check('through a junction and a link', await leads(path.join(folder, 'junction', 'up', 'a.md')), true)
                check('answered at once', Date.now() - started < 500, true)
            }
        } finally {
            for (const link of ['junction', 'link', 'docs\\up']) {
                try { fs.unlinkSync(path.join(folder, link)) } catch { }
            }
            fs.rmSync(folder, { recursive: true, force: true })
        }
    }

    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
}

main().catch(e => {
    console.error(e)
    process.exit(1)
})
