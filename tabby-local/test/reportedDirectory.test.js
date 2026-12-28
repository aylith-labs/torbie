// A directory that a program printed is not opened on another machine, by a new tab or by
// a restored one.
//
//   node tabby-local/test/reportedDirectory.test.js

const fs = require('fs')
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

const accessed = []
const stubs = {
    '@angular/core': new Proxy({}, { get: () => () => target => target }),
    'mz/fs': { access: async p => { if (!p) { throw new Error('nothing') } accessed.push(p) } },
    'tabby-core': anything(),
    'tabby-terminal': new Proxy({}, { get: (_t, k) => k === '__esModule' ? true
        : src('tabby-terminal/src/remotePath.ts')[k] ?? class Stub {} }),
    './environment': {},
    './api': anything(),
    '../api': anything(),
    'rxjs': anything(),
    './components/terminalTab.component': anything(),
}
const originalResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
    return stubs[request] ? request : originalResolve.call(this, request, ...rest)
}
const originalLoad = Module._load
Module._load = function (request, ...rest) {
    return stubs[request] ?? originalLoad.call(this, request, ...rest)
}

const { Session } = src('tabby-local/src/session.ts')
const { RecoveryProvider } = src('tabby-local/src/recoveryProvider.ts')
const { TerminalTabComponent } = src('tabby-local/src/components/terminalTab.component.ts')

async function main () {
    const directory = async fields => {
        accessed.length = 0
        return Session.prototype.getWorkingDirectory.call(Object.assign(Object.create(Session.prototype), { pty: null, hostApp: {}, guessedCWD: null }, fields))
    }
    const share = '//torbie-test.invalid/share/x'
    const guess = '\\\\torbie-test.invalid\\share'

    check('a local report is used', await directory({ reportedCWD: REPO }), REPO)
    check('a Linux one too', await directory({ reportedCWD: '/home/me' }), '/home/me')
    check('one on a server is not', await directory({ reportedCWD: share }), null)
    check('the real directory is used instead', await directory({ reportedCWD: share, guessedCWD: REPO }), REPO)
    check('a guess on a server is not used', await directory({ guessedCWD: guess }), null)
    check('nor looked at', accessed, [])

    // Whoever prints decides when, so a value is only as good as the check it went through.
    const session = Object.assign(Object.create(Session.prototype), { pty: null, hostApp: {}, startingCWD: null, guessedCWD: null })
    session.reportedCWD = REPO
    let answer = session.getWorkingDirectory()
    session.reportedCWD = share
    check('one printed during the check is not returned instead', await answer, REPO)
    session.reportedCWD = undefined
    session.guessedCWD = REPO
    answer = session.getWorkingDirectory()
    await null
    session.guessedCWD = guess
    check('nor a guess', await answer, REPO)
    let remote = false
    const flip = setInterval(() => { session.reportedCWD = (remote = !remote) ? share : REPO }, 1)
    let wrong = 0
    for (let i = 0; i < 200; i++) {
        await new Promise(resolve => setTimeout(resolve, Math.random() * 2))
        wrong += await session.getWorkingDirectory() === share ? 1 : 0
    }
    clearInterval(flip)
    check('and none slips through while a program keeps switching', wrong, 0)

    const provider = new RecoveryProvider()
    const recovered = async (token, profiles = []) => {
        provider.injector = { get: () => ({ getConfigProxyForProfile: p => p, store: { profiles } }) }
        return (await provider.recover({ type: 'app:local-tab', ...token })).inputs.profile
    }
    const saved = cwd => ({ profile: { id: 'one', name: 'Shell', options: { command: 'cmd', cwd } } })
    check('a tab saved by an older version loses a directory on a server', await recovered(saved(guess)),
        { id: 'one', name: 'Shell', options: { command: 'cmd' } })
    check('and goes to the one its profile has', (await recovered(saved(guess), [{ id: 'one', options: { cwd: REPO } }])).options.cwd, REPO)
    check('a local one is kept', (await recovered(saved(REPO))).options.cwd, REPO)
    check('so is none', await recovered({ profile: { options: {} } }), { options: {} })
    check('and one that was saved after the check', (await recovered({ ...saved(guess), cwdChecked: true })).options.cwd, guess)
    const token = await TerminalTabComponent.prototype.getRecoveryToken.call({ session: null, profile: { options: { cwd: guess } } })
    check('every tab is saved with the mark', [token.cwdChecked, token.profile.options.cwd], [true, guess])

    if (process.platform === 'win32') {
        check('the share the pane was started on is', await directory({ reportedCWD: share, startingCWD: guess }), share)
    }

    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(failed ? 1 : 0)
}

main().catch(e => {
    console.error(e)
    process.exit(1)
})
