// Hovering or clicking a link to another machine touches nothing before the user agrees.
//
//   node tabby-links/test/remoteLinks.test.js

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
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
    }).outputText, filename)
}
const src = file => require(path.join(REPO, file))
const anything = () => new Proxy({}, { get: (_t, k) => k === '__esModule' ? true : class Stub {} })

// Everything that was looked at, whichever way the code spells it.
const touched = []
const real = {}
for (const name of ['access', 'stat', 'lstat', 'readlink', 'open']) {
    real[name] = fs.promises[name]
    fs.promises[name] = (p, ...rest) => {
        touched.push(String(p))
        if (/^[\\/]{2}/.test(String(p))) {
            return Promise.reject(Object.assign(new Error('a test must not connect'), { code: 'ENOENT' }))
        }
        return real[name].call(fs.promises, p, ...rest)
    }
}
const stubs = {
    '@angular/core': new Proxy({}, { get: () => () => target => target }),
    'ngx-toastr': anything(),
    'untildify': x => x,
    'tabby-core': new Proxy({}, { get: (_t, k) => k === '__esModule' ? true : k === 'Platform' ? { Windows: 'Windows' } : class Stub {} }),
    'tabby-terminal': new Proxy({}, { get: (_t, k) => k === '__esModule' ? true
        : k === 'leadsToRemotePath' ? src('tabby-terminal/src/remotePath.ts').leadsToRemotePath : class Stub {} }),
}
const originalResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
    return stubs[request] ? request : originalResolve.call(this, request, ...rest)
}
const originalLoad = Module._load
Module._load = function (request, ...rest) {
    return stubs[request] ?? originalLoad.call(this, request, ...rest)
}

const { LinkTargetService } = src('tabby-links/src/services/linkTarget.service.ts')
const { LinkActionsService } = src('tabby-links/src/services/linkActions.service.ts')
const { readLocalPreview } = src('tabby-links/src/filePreview.ts')
const { pictureSource } = src('tabby-links/src/safeSchemes.ts')
const { BaseFileHandler } = src('tabby-linkifier/src/handlers.ts')

const SHARE = '\\\\torbie-test.invalid\\share\\a.md'

async function main () {
    const platform = { calls: [], answer: 1 }
    for (const name of ['openPath', 'openExternal']) {
        platform[name] = p => { platform.calls.push([name, p]) }
    }
    platform.showMessageBox = async o => { platform.calls.push(['ask', o.detail]); return { response: platform.answer } }
    const actions = new LinkActionsService()
    Object.assign(actions, { platform, translate: { instant: s => s }, notifications: { error: e => platform.calls.push(['error', e]) } })
    const open = async (...args) => {
        platform.calls = []
        await actions.open(...args)
        return platform.calls
    }

    const targets = new LinkTargetService({ platform: 'Windows' })
    targets.registeredDistros = () => []
    const resolve = async text => {
        touched.length = 0
        const { filePath, remotePath } = await targets.resolve(text, text, null)
        return { filePath, remotePath }
    }

    check('a share resolves to nothing but a remote path', await resolve(SHARE), { filePath: '', remotePath: SHARE })
    check('and is not looked at', touched, [])
    check('a file: address of a server is the same path', await resolve('file://torbie-test.invalid/share/a.md'), { filePath: '', remotePath: SHARE })
    check('and is not looked at', touched, [])
    check('a mistyped one is not a server', (await resolve('file://C:/no/such/file')).remotePath, undefined)
    check('one of this machine is not remote', (await resolve('file://localhost/no/such/file')).remotePath, undefined)
    check('and is not looked at', touched, [])

    if (process.platform === 'win32') {
        check('a preview of it is refused', (await readLocalPreview(SHARE)).error, 'Network paths are not previewed.')
        check('and is not looked at', touched, [])

        check('the card asks first', await open(SHARE, ''), [['ask', SHARE]])
        platform.answer = 0
        check('and then opens it', await open(SHARE, ''), [['ask', SHARE], ['openPath', SHARE]])
        check('nothing is asked for a web page', await open('https://example.com/', ''), [['openExternal', 'https://example.com/']])

        const handler = new BaseFileHandler()
        check('a click goes on to the question', await handler.verify(SHARE), true)
        check('without looking', touched, [])

        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'torbie-links-'))
        const link = path.join(folder, 'link')
        try {
            const file = path.join(folder, 'a.md')
            fs.writeFileSync(file, 'text')
            check('a local file still resolves', await resolve(file), { filePath: file })
            check('and is previewed', (await readLocalPreview(file)).file?.text, 'text')
            check('and a missing one is refused as before', await handler.verify(file + 'x'), false)
            try {
                fs.symlinkSync(path.dirname(SHARE), link, 'dir')
            } catch (error) {
                console.log(`skipped: symbolic links cannot be made here (${error.code})`)
            }
            if (fs.readdirSync(folder).includes('link')) {
                const through = path.join(link, 'a.md')
                check('a link in a local folder that leads to a share', await resolve(through), { filePath: '', remotePath: through })
                check('is not followed', touched.filter(p => p.startsWith(link + path.sep)), [])
                check('nor previewed', (await readLocalPreview(through)).error, 'Network paths are not previewed.')
                check('nor looked behind on a click', [await handler.verify(through), touched.filter(p => p.startsWith(link + path.sep))], [true, []])
            }
        } finally {
            try { fs.unlinkSync(link) } catch { }
            fs.rmSync(folder, { recursive: true, force: true })
        }
    }

    check('pictures of an answer', [
        'https://example.com/a.png', 'data:image/png;base64,AA', 'file://torbie-test.invalid/a.png', '//torbie-test.invalid/a.png', SHARE, 'a.png', '',
    ].map(pictureSource), ['https://example.com/a.png', 'data:image/png;base64,AA', '', '', '', '', ''])

    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
}

main().catch(e => {
    console.error(e)
    process.exit(1)
})
