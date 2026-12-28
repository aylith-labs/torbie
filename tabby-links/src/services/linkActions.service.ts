import { Injectable } from '@angular/core'
import { CommandService, ConfigService, NotificationsService, PlatformService, TranslateService } from 'tabby-core'
import { BaseTerminalTabComponent, leadsToRemotePath } from 'tabby-terminal'

import { LinkTooltipAction } from '../api'
import { pathKind } from '../pathResolution'
import { safeSchemeList } from '../safeSchemes'
import { schemeOf } from './linkRules.service'

@Injectable({ providedIn: 'root' })
export class LinkActionsService {
    constructor (
        private platform: PlatformService,
        private config: ConfigService,
        private commands: CommandService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    /** The built-in safe schemes plus the ones the user listed on the Link Tooltip page. */
    safeSchemes (): string[] {
        return safeSchemeList(this.config.store.linkTooltip?.safeSchemes)
    }

    isSafeScheme (uri: string): boolean {
        return this.safeSchemes().includes(schemeOf(uri))
    }

    async open (uri: string, filePath: string): Promise<void> {
        try {
            if (filePath) {
                // Not `openExternal('file://' + p)`: on Windows that yields
                // `file://C:\foo\bar`, which is not a valid URI and silently
                // does nothing. `openPath` takes a real path.
                this.platform.openPath(filePath)
                return
            }
            if (['windows', 'unc'].includes(pathKind(uri)) && await leadsToRemotePath(uri)) {
                await this.openRemote(uri)
                return
            }
            await this.platform.openExternal(uri)
        } catch (err) {
            this.notifications.error(`${err}`)
        }
    }

    /**
     * Open a file on another machine, once the user has said so. Connecting
     * tells that machine who they are, so this is asked before anything looks.
     */
    async openRemote (remotePath: string): Promise<void> {
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message: this.translate.instant('This may be on another computer. Open it?'),
            detail: remotePath,
            buttons: [this.translate.instant('Open'), this.translate.instant('Cancel')],
            defaultId: 1,
            cancelId: 1,
        })
        if (result.response === 0) {
            this.platform.openPath(remotePath)
        }
    }

    copy (text: string): void {
        this.platform.setClipboard({ text })
        this.notifications.notice(this.translate.instant('Copied'))
    }

    reveal (filePath: string): void {
        this.platform.showItemInFolder(filePath)
    }

    /**
     * A custom tooltip button. `%u` is replaced with the hovered URI, matching
     * the substitution the Windows Terminal fork applies to its own actions —
     * an action with no `%u` in it simply runs unmodified.
     */
    async runCustom (action: LinkTooltipAction, uri: string, tab: BaseTerminalTabComponent<any> | null): Promise<void> {
        const value = action.value.split('%u').join(uri)
        try {
            switch (action.type) {
                case 'openUrl':
                    await this.platform.openExternal(value)
                    break
                case 'sendInput':
                    tab?.sendInput(value)
                    break
                case 'command':
                    await this.commands.run(value, { tab: tab ?? undefined } as any)
                    break
                default:
                    this.notifications.error(`Unknown link action type "${action.type}"`)
            }
        } catch (err) {
            this.notifications.error(`${err}`)
        }
    }
}
