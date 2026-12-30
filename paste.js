import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TERMINALS = /term|ptyxis|kgx|org\.gnome\.console|kitty|alacritty|konsole|tilix|ghostty|foot/i;
// Time for the window to get the focus back once the panel is closed.
const FOCUS_DELAY = 150;

export class Paster {
    constructor(settings, history) {
        this._settings = settings;
        this._history = history;
        this._timeoutId = 0;
        this._device = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    }

    destroy() {
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = 0;
        this._device = null;
    }

    pasteItem(item) {
        this._history.copy(item);
        this._later(() => this._pressPaste());
    }

    pasteText(text) {
        this._history.setText(text);
        this._later(() => this._pressPaste());
    }

    pasteFile(path) {
        const uri = GLib.filename_to_uri(path, null);
        this._history.setContent('text/uri-list', new TextEncoder().encode(`${uri}\r\n`));
        this._later(() => this._pressPaste());
    }

    // Typed directly when the application allows it, leaving the clipboard alone.
    insertEmoji(emoji) {
        if (!this._settings.get_boolean('auto-paste')) {
            this._history.setText(emoji);
            return;
        }
        this._later(() => {
            if (Main.inputMethod.currentFocus) {
                Main.inputMethod.commit(emoji);
            } else {
                this._history.setText(emoji);
                this._pressPaste();
            }
        });
    }

    _later(fn) {
        if (!this._settings.get_boolean('auto-paste'))
            return;
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FOCUS_DELAY, () => {
            this._timeoutId = 0;
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _pressPaste() {
        const win = global.display.focus_window;
        if (!win)
            return;
        const keys = [Clutter.KEY_Control_L];
        if (TERMINALS.test(`${win.get_wm_class()} ${win.get_gtk_application_id()}`))
            keys.push(Clutter.KEY_Shift_L);
        keys.push(Clutter.KEY_v);

        const send = (key, state) =>
            this._device.notify_keyval(GLib.get_monotonic_time(), key, state);
        keys.forEach(k => send(k, Clutter.KeyState.PRESSED));
        keys.reverse().forEach(k => send(k, Clutter.KeyState.RELEASED));
    }
}
