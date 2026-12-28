import { ChangeDetectorRef, Component, ElementRef, ViewChild } from '@angular/core'
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser'

import { revealLabel } from '../fileTypes'
import { LinkTooltipAction } from '../api'
import { PreviewHandlers, PreviewModel, emptyPreviewModel } from './linkPreviewView.component'

/**
 * Everything the card draws. Owned and updated by the decorator.
 *
 * The preview itself is `PreviewModel`, which the pane carries too — the card
 * adds only what a *hover* needs: the hint, the homograph warning, and which
 * buttons it offers.
 */
export interface CardModel extends PreviewModel {
    /** Where the link leads when that may be another machine, and the Open button asks first. */
    remotePath: string
    hint: string
    /**
     * The host's real ASCII form, when the link is not spelled the way it
     * resolves. Empty for every ordinary link.
     */
    punycode: string
    showOpen: boolean
    showCopyLink: boolean
    showCopyPath: boolean
    showReveal: boolean
    showInPane: boolean
    /** The integration has a page of its own for this link (manifest `embed`). */
    showEmbed: boolean
    /** That page is showing in place of the preview. */
    embedOpen: boolean
    actions: LinkTooltipAction[]
    /**
     * "Matched by <rule>", "No rule matched", or "Detected by the <X>
     * integration". Empty when the attribution line is switched off.
     */
    attribution: string
    /**
     * Where the rule lives in `linkTooltip.rules`, so the line can open it, or
     * -1 when there is nothing to open — no rule matched, or the rule is a
     * synthetic one built from an integration's `detectPatterns`, which is in
     * no array and has no editor to open.
     */
    attributionRuleIndex: number
    /** Checked against the index before opening, since rules can be edited meanwhile. */
    attributionRuleName: string
    /**
     * Whether the button row and the attribution line sit above the body rather
     * than below it. Resolved by the decorator *after* it knows which way the
     * card flipped, since the placement setting names an edge relative to the
     * link rather than to the card.
     */
    actionsFirst: boolean
    attributionFirst: boolean
}

export interface CardHandlers extends PreviewHandlers {
    open: () => void
    copyLink: () => void
    copyPath: () => void
    reveal: () => void
    /** Put this same preview in a pane, where there is room to read it. */
    showInPane: () => void
    /** Show the integration's own page in the card, or go back to the preview. */
    toggleEmbed: () => void
    custom: (action: LinkTooltipAction) => void
    pointerEnter: () => void
    pointerLeave: () => void
    /** Open the matched rule on the Link Tooltip settings page. */
    openRule: () => void
}

export function emptyModel (): CardModel {
    return {
        ...emptyPreviewModel(),
        remotePath: '',
        hint: '',
        punycode: '',
        showOpen: false,
        showCopyLink: false,
        showCopyPath: false,
        showReveal: false,
        showInPane: false,
        showEmbed: false,
        embedOpen: false,
        actions: [],
        attribution: '',
        attributionRuleIndex: -1,
        attributionRuleName: '',
        actionsFirst: false,
        attributionFirst: false,
    }
}

/**
 * The link hover card.
 *
 * Created imperatively by `LinkTooltipDecorator` and mounted inside
 * `.xterm-screen`, so it has no `@Input()`s in the usual sense — the decorator
 * writes `model` and calls `refresh()`.
 *
 * What the card *is* has not changed: a hover affordance, sized to the pane it
 * floats over. Everything below the link line is `link-preview-view`, which the
 * preview pane renders too.
 */
@Component({
    standalone: false,
    selector: 'link-hover-card',
    templateUrl: './linkHoverCard.component.pug',
    styleUrls: ['./linkHoverCard.component.scss'],
})
export class LinkHoverCardComponent {
    readonly revealLabel = revealLabel(process.platform)
    model: CardModel = emptyModel()
    handlers: CardHandlers | null = null

    @ViewChild('root') root?: ElementRef<HTMLElement>

    private embedUrl = ''
    private embedSafeUrl: SafeResourceUrl | null = null

    constructor (
        private changeDetector: ChangeDetectorRef,
        private sanitizer: DomSanitizer,
    ) { }

    /**
     * The frame's src, trusted once per URL. A fresh SafeResourceUrl on every
     * change-detection pass would read as a new value and reload the page.
     * Only http(s) is accepted: the URL comes from a manifest, and a
     * javascript: or file: URL has no business in a frame inside the renderer.
     */
    get embedSrc (): SafeResourceUrl | null {
        const url = this.model.preview?.embed ?? ''
        if (url !== this.embedUrl) {
            this.embedUrl = url
            this.embedSafeUrl = /^https?:\/\//i.test(url) ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null
        }
        return this.embedSafeUrl
    }

    refresh (): void {
        // Everything that drives this component arrives from xterm's own DOM
        // listeners, which run outside Angular's zone, so a change-detection
        // pass has to be asked for explicitly. The preview's html frame is
        // written from the child's own `ngAfterViewChecked`, which this pass
        // runs.
        this.changeDetector.detectChanges()
    }

    get hasActions (): boolean {
        return this.model.showOpen || this.model.showCopyLink
            || this.model.showCopyPath || this.model.showReveal
            || this.model.showInPane
            || this.model.showEmbed
            || !!this.model.actions.length
    }

    trackAction (index: number, action: LinkTooltipAction): string {
        return `${index}:${action.name}`
    }
}
