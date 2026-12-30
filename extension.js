import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {History} from './history.js';
import {Paster} from './paste.js';
import {Panel, clearEmojis} from './panel.js';
import {cleanGifCache, clearSearchCache} from './gifs.js';

export default class WinVExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._history = new History(this._settings);
        this._paster = new Paster(this._settings, this._history);
        this._panel = null;
        this._caret = null;
        cleanGifCache();

        // Text cursor position, to open the panel next to it.
        Main.inputMethod.connectObject('cursor-location-changed',
            (_im, rect) => (this._caret = rect), this);

        Main.wm.addKeybinding('toggle-panel', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this.toggle());
    }

    // Also called when the screen locks: the history is read again on unlock.
    disable() {
        Main.wm.removeKeybinding('toggle-panel');
        Main.inputMethod.disconnectObject(this);
        this._panel?.destroy();
        this._panel = null;
        this._paster.destroy();
        this._paster = null;
        this._history.destroy();
        this._history = null;
        this._settings = null;
        this._caret = null;
        clearEmojis();
        clearSearchCache();
    }

    toggle() {
        if (this._panel) {
            this._panel.close();
            return;
        }
        // Another menu is already open.
        if (Main.actionMode === Shell.ActionMode.POPUP)
            return;

        const panel = new Panel({
            settings: this._settings,
            history: this._history,
            paster: this._paster,
            dir: this.path,
            caret: Main.inputMethod.currentFocus ? this._caret : null,
        });
        panel.connect('closed', () => {
            if (this._panel === panel)
                this._panel = null;
        });
        if (panel.open())
            this._panel = panel;
    }
}
