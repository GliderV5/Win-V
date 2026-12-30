import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class WinVPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const general = new Adw.PreferencesGroup();
        page.add(general);
        general.add(this._shortcutRow(window, settings));

        const paste = new Adw.SwitchRow({
            title: _('Paste automatically'),
            subtitle: _('Insert the selected item in the active window'),
        });
        settings.bind('auto-paste', paste, 'active', Gio.SettingsBindFlags.DEFAULT);
        general.add(paste);

        const size = Adw.SpinRow.new_with_range(5, 200, 5);
        size.title = _('History size');
        size.subtitle = _('Pinned items are not counted');
        settings.bind('history-size', size, 'value', Gio.SettingsBindFlags.DEFAULT);
        general.add(size);

        const gifs = new Adw.PreferencesGroup({
            title: _('GIFs'),
            description: _('Create a free API key on developers.giphy.com'),
        });
        page.add(gifs);
        const key = new Adw.PasswordEntryRow({title: _('GIPHY API key')});
        settings.bind('giphy-key', key, 'text', Gio.SettingsBindFlags.DEFAULT);
        gifs.add(key);
    }

    _shortcutRow(window, settings) {
        const row = new Adw.ActionRow({
            title: _('Keyboard shortcut'),
            subtitle: _('Super+V is used by the notification list unless you change it in Settings'),
            activatable: true,
        });
        const label = new Gtk.ShortcutLabel({
            disabled_text: _('Not set'), valign: Gtk.Align.CENTER,
        });
        const sync = () => (label.accelerator = settings.get_strv('toggle-panel')[0] ?? '');
        settings.connect('changed::toggle-panel', sync);
        sync();
        row.add_suffix(label);
        row.connect('activated', () => this._captureShortcut(window, settings));
        return row;
    }

    _captureShortcut(window, settings) {
        const dialog = new Adw.AlertDialog({
            heading: _('Press the new shortcut'),
            body: _('Escape to cancel, Backspace to remove the shortcut'),
        });
        dialog.add_response('cancel', _('Cancel'));

        const controller = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        controller.connect('key-pressed', (_c, keyval, _code, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask();
            if (!mask && keyval === Gdk.KEY_Escape) {
                dialog.close();
            } else if (!mask && keyval === Gdk.KEY_BackSpace) {
                settings.set_strv('toggle-panel', []);
                dialog.close();
            } else if ((mask & ~Gdk.ModifierType.SHIFT_MASK) && Gtk.accelerator_valid(keyval, mask)) {
                settings.set_strv('toggle-panel',
                    [Gtk.accelerator_name(Gdk.keyval_to_lower(keyval), mask)]);
                dialog.close();
            }
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);

        // Lets the dialog receive shortcuts that GNOME Shell already uses.
        const surface = window.get_surface();
        surface.inhibit_system_shortcuts(null);
        dialog.connect('closed', () => surface.restore_system_shortcuts());
        dialog.present(window);
    }
}
