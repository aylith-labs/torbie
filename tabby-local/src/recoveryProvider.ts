import { Injectable, Injector } from '@angular/core'
import { ConfigService, TabRecoveryProvider, NewTabParameters, RecoveryToken, ProfilesService } from 'tabby-core'
import { leadsToRemotePath } from 'tabby-terminal'

import { TerminalTabComponent } from './components/terminalTab.component'

/** @hidden */
@Injectable()
export class RecoveryProvider extends TabRecoveryProvider<TerminalTabComponent> {
    constructor (private injector: Injector) { super() }

    async applicableTo (recoveryToken: RecoveryToken): Promise<boolean> {
        return recoveryToken.type === 'app:local-tab'
    }

    async recover (recoveryToken: RecoveryToken): Promise<NewTabParameters<TerminalTabComponent>> {
        return {
            type: TerminalTabComponent,
            inputs: {
                profile: this.injector.get(ProfilesService).getConfigProxyForProfile(await this.checkedProfile(recoveryToken)),
                savedState: recoveryToken.savedState,
            },
        }
    }

    /**
     * The saved profile, without a directory that a program may have printed.
     *
     * Versions before `cwdChecked` saved any printed directory, and opening one
     * on another machine connects to it. Every tab saved since then has the mark,
     * so this happens once. The profile's own directory takes its place.
     */
    private async checkedProfile (recoveryToken: RecoveryToken): Promise<any> {
        const profile = recoveryToken.profile
        if (recoveryToken.cwdChecked || !await leadsToRemotePath(profile?.options?.cwd ?? '')) {
            return profile
        }
        const { cwd: _dropped, ...options } = profile.options
        const own = (this.injector.get(ConfigService).store.profiles ?? []).find(x => x.id && x.id === profile.id)?.options?.cwd
        return { ...profile, options: own ? { ...options, cwd: own } : options }
    }
}
