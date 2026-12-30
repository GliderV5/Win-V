import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Giphy} from './gifs.js';
import {loadThumbnail, pixbufFromBytes, playGif, showPixbuf} from './images.js';

const VERTICAL = Clutter.Orientation.VERTICAL;
const WIDTH = 380;
const HEIGHT = 460;
const MARGIN = 8;
const EMOJI_COLUMNS = 8;
const MAX_RESULTS = 96;
const RECENTS = -1;
const emojiGroups = () => [
    [RECENTS, '🕘', _('Recent')], [0, '😀', _('Smileys and emotion')], [1, '👋', _('People and body')],
    [3, '🐻', _('Animals and nature')], [4, '🍔', _('Food and drink')], [5, '🚗', _('Travel and places')],
    [6, '⚽', _('Activities')], [7, '💡', _('Objects')], [8, '💜', _('Symbols')], [9, '🏁', _('Flags')],
];

const TAB_KEYS = new Set([Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab]);
const DIRECTIONS = new Map([
    [Clutter.KEY_Up, St.DirectionType.UP], [Clutter.KEY_Down, St.DirectionType.DOWN],
    [Clutter.KEY_Left, St.DirectionType.LEFT], [Clutter.KEY_Right, St.DirectionType.RIGHT],
    [Clutter.KEY_Tab, St.DirectionType.TAB_FORWARD],
    [Clutter.KEY_ISO_Left_Tab, St.DirectionType.TAB_BACKWARD],
]);

const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/œ/g, 'oe').toLowerCase();

let emojiData = null;
function loadEmojis(dir) {
    if (!emojiData) {
        const lang = GLib.get_language_names().some(l => l.startsWith('fr')) ? 'fr' : 'en';
        const [, bytes] = GLib.file_get_contents(`${dir}/data/emojis-${lang}.json`);
        emojiData = JSON.parse(new TextDecoder().decode(bytes)).map(([emoji, label, tags, group, skins]) => ({
            emoji, label, group, skins, name: fold(label), words: ` ${fold(`${label} ${tags}`).replace(/[^\p{L}\p{N}]+/gu, ' ')}`,
        }));
    }
    return emojiData;
}

export function clearEmojis() {
    emojiData = null;
}

function iconButton(icon, name, onClick, styleClass = 'winv-icon-button') {
    const button = new St.Button({
        style_class: styleClass, can_focus: true, accessible_name: name,
        child: new St.Icon({icon_name: icon, icon_size: 16}),
    });
    button.connect('clicked', onClick);
    return button;
}

function message(text) {
    const label = new St.Label({style_class: 'winv-message', text, x_expand: true});
    label.clutter_text.set({line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE});
    return label;
}

/** Base of the tabs: a scrollable area filled by render(). */
class Page {
    constructor(panel) {
        this.panel = panel;
        this.actor = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_expand: true});
        this.content = new St.BoxLayout({orientation: VERTICAL, x_expand: true, style_class: 'winv-content'});
        this.scroll = new St.ScrollView({
            x_expand: true, y_expand: true, child: this.content,
            hscrollbar_policy: St.PolicyType.NEVER, overlay_scrollbars: true,
        });
    }

    // Keeps the item reached with the keyboard visible.
    track(button) {
        button.connect('key-focus-in', () => ensureActorVisibleInScrollView(this.scroll, button));
        return button;
    }

    destroy() {}
}

class ClipboardPage extends Page {
    hint = _('Search the history');

    constructor(panel) {
        super(panel);
        this._cancellable = new Gio.Cancellable();
        const bar = new St.BoxLayout({style_class: 'winv-bar'});
        bar.add_child(new St.Label({
            text: _('Clipboard'), style_class: 'winv-heading',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        }));
        const clear = new St.Button({label: _('Clear all'), style_class: 'winv-text-button', can_focus: true});
        clear.connect('clicked', () => {
            panel.history.clear();
            this._refresh();
        });
        bar.add_child(clear);
        this.actor.add_child(bar);
        this.actor.add_child(this.scroll);
    }

    destroy() {
        this._cancellable.cancel();
    }

    _refresh() {
        this.panel.focusEntry();
        this.render(this._query);
    }

    render(query) {
        this._query = query;
        this.content.destroy_all_children();
        const needle = fold(query);
        this._shown = this.panel.history.items
            .filter(i => !needle || (i.text && fold(i.text).includes(needle)))
            .sort((a, b) => Number(b.pinned) - Number(a.pinned));

        if (!this._shown.length) {
            this.content.add_child(message(needle
                ? _('No results.') : _('The history is empty. Copy some text, an image or files.')));
        }
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        for (const item of this._shown) {
            const row = this._row(item);
            this.content.add_child(row);
            // Without a minimum height, a long list shrinks its rows instead of scrolling.
            if (item.type !== 'image')
                row.min_height = row.get_preferred_height((WIDTH - 22) * scaleFactor)[1];
        }
    }

    activateFirst() {
        if (this._shown[0])
            this.panel.finish(p => p.pasteItem(this._shown[0]));
    }

    _row(item) {
        const row = new St.BoxLayout({style_class: 'winv-item', x_expand: true});
        const main = this.track(new St.Button({
            style_class: 'winv-item-main', can_focus: true, x_expand: true,
            child: item.type === 'image' ? this._image(item) : this._text(item),
        }));
        main.connect('clicked', () => this.panel.finish(p => p.pasteItem(item)));
        const remove = () => {
            this.panel.history.remove(item);
            this._refresh();
        };
        main.connect('key-press-event', (_a, event) => {
            const key = event.get_key_symbol();
            if (key === Clutter.KEY_Delete)
                remove();
            else if (key === Clutter.KEY_Right)
                pin.grab_key_focus();
            else
                return Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_STOP;
        });

        const pin = iconButton('view-pin-symbolic', item.pinned ? _('Unpin') : _('Pin'), () => {
            this.panel.history.togglePin(item);
            this._refresh();
        });
        if (item.pinned)
            pin.add_style_class_name('winv-pinned');

        const actions = new St.BoxLayout({orientation: VERTICAL, y_align: Clutter.ActorAlign.CENTER});
        actions.add_child(this.track(pin));
        actions.add_child(this.track(iconButton('user-trash-symbolic', _('Delete'), remove)));
        row.add_child(main);
        row.add_child(actions);
        return row;
    }

    _text(item) {
        let text = item.text;
        if (item.type === 'files') {
            text = text.split(/\r?\n/).map(u => {
                const name = GLib.uri_unescape_string(u.split('/').pop(), null);
                return `📄 ${name ?? u}`;
            }).join('\n');
        }
        const lines = text.slice(0, 600).split('\n').map(l => l.trim()).filter(l => l);
        const label = new St.Label({
            text: lines.slice(0, 3).join('\n') + (lines.length > 3 ? ' …' : ''),
            style_class: 'winv-item-text', x_expand: true, x_align: Clutter.ActorAlign.START,
        });
        label.clutter_text.set({
            line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.END,
        });
        return label;
    }

    _image(item) {
        const actor = new St.Widget({x_align: Clutter.ActorAlign.START, height: 90, width: 120});
        loadThumbnail(this.panel.history.imagePath(item), 560, 180, this._cancellable).then(pixbuf => {
            // Loaded at twice the size for HiDPI screens.
            actor.set_size(pixbuf.width / 2, pixbuf.height / 2);
            showPixbuf(actor, pixbuf);
        }).catch(e => {
            if (!this._cancellable.is_cancelled())
                console.error(`winv: thumbnail: ${e}`);
        });
        return actor;
    }
}

class EmojiPage extends Page {
    hint = _('Search emojis');

    constructor(panel) {
        super(panel);
        this._emojis = loadEmojis(panel.dir);
        this._idleId = 0;
        this._group = panel.settings.get_strv('recent-emojis').length ? RECENTS : 0;
        this._tabs = new Map();
        this._groups = emojiGroups();
        const bar = new St.BoxLayout({style_class: 'winv-bar'});
        for (const [group, icon, name] of this._groups) {
            const button = new St.Button({
                label: icon, style_class: 'winv-group', can_focus: true, x_expand: true, accessible_name: name,
            });
            button.connect('clicked', () => {
                this._group = group;
                panel.clearSearch();
                this.render('');
            });
            this._tabs.set(group, button);
            bar.add_child(button);
        }
        this.actor.add_child(bar);
        this.actor.add_child(this.scroll);
    }

    destroy() {
        this._stopIdle();
    }

    _stopIdle() {
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
    }

    render(query) {
        const words = fold(query).split(/\s+/).filter(w => w);
        for (const [group, button] of this._tabs) {
            if (!words.length && group === this._group)
                button.add_style_pseudo_class('checked');
            else
                button.remove_style_pseudo_class('checked');
        }

        if (words.length) {
            const recents = this.panel.settings.get_strv('recent-emojis');
            const rank = e => recents.includes(e.emoji) ? 0
                : e.name === words.join(' ') ? 1 : e.name.startsWith(words[0]) ? 2 : 3;
            this._fill(_('Results'), this._emojis
                .filter(e => words.every(w => e.words.includes(` ${w}`)))
                .sort((a, b) => rank(a) - rank(b)).slice(0, MAX_RESULTS));
        } else if (this._group === RECENTS) {
            const known = new Map(this._emojis.map(e => [e.emoji, e]));
            this._fill(_('Recent'), this.panel.settings.get_strv('recent-emojis')
                .map(e => known.get(e) ?? {emoji: e, label: e, skins: []}));
        } else {
            this._fill(this._groups.find(g => g[0] === this._group)[2],
                this._emojis.filter(e => e.group === this._group));
        }
    }

    _fill(title, list) {
        this._stopIdle();
        this._shown = list;
        this.content.destroy_all_children();
        this.scroll.vadjustment.value = 0;
        this.content.add_child(new St.Label({text: title, style_class: 'winv-heading'}));
        if (!list.length)
            this.content.add_child(message(_('No emoji.')));

        // Large categories are built in chunks so that the desktop does not freeze.
        let pos = 0;
        const addRows = count => {
            for (; count > 0 && pos < list.length; count--, pos += EMOJI_COLUMNS) {
                const row = new St.BoxLayout();
                for (const e of list.slice(pos, pos + EMOJI_COLUMNS))
                    row.add_child(this._button(e));
                this.content.add_child(row);
            }
            return pos < list.length;
        };
        if (addRows(10)) {
            this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (addRows(3))
                    return GLib.SOURCE_CONTINUE;
                this._idleId = 0;
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _button(e) {
        const button = this.track(new St.Button({
            label: e.emoji, style_class: 'winv-emoji', can_focus: true, accessible_name: e.label,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE,
        }));
        button.connect('clicked', (_b, mouseButton) => {
            if (mouseButton === 3) {
                if (e.skins?.length) {
                    this._fill(_('Variants: %s').format(e.label),
                        [e.emoji, ...e.skins].map(s => ({emoji: s, label: e.label, skins: []})));
                }
            } else {
                this._pick(e.emoji);
            }
        });
        return button;
    }

    activateFirst() {
        if (this._shown[0])
            this._pick(this._shown[0].emoji);
    }

    _pick(emoji) {
        const {settings} = this.panel;
        settings.set_strv('recent-emojis',
            [emoji, ...settings.get_strv('recent-emojis').filter(e => e !== emoji)].slice(0, 40));
        this.panel.finish(p => p.insertEmoji(emoji));
    }
}

class GifPage extends Page {
    hint = _('Search GIFs');

    constructor(panel) {
        super(panel);
        this.actor.add_child(this.scroll);
        this._serial = 0;
        this._searchId = 0;
        this._stops = new Set();
    }

    destroy() {
        this._serial = -1;
        this._reset();
        this._api?.destroy();
    }

    _reset() {
        if (this._searchId)
            GLib.source_remove(this._searchId);
        this._searchId = 0;
        this._stops.forEach(stop => stop());
        this._stops.clear();
        this._shown = [];
    }

    render(query) {
        const key = this.panel.settings.get_string('giphy-key');
        this._reset();
        const serial = ++this._serial;
        if (!key) {
            this._askKey();
            return;
        }
        this._api ??= new Giphy(key);
        this._searchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, query ? 500 : 0, () => {
            this._searchId = 0;
            this._load(query.trim(), serial);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _load(query, serial) {
        try {
            const gifs = await this._api.search(query);
            if (serial === this._serial)
                this._show(gifs);
        } catch (e) {
            if (serial !== this._serial)
                return;
            if (e.status === 401 || e.status === 403) {
                this._api.destroy();
                this._api = null;
                this._askKey(_('GIPHY refused this key.'));
            } else {
                this._setMessage(e.status === 429
                    ? _('GIPHY limit reached. Try again later.')
                    : _('GIPHY cannot be reached. Check your connection.'));
            }
        }
    }

    _setMessage(text) {
        this.content.destroy_all_children();
        this.content.add_child(message(text));
    }

    _askKey(error) {
        const steps = _('GIFs need a free GIPHY API key:\n1. Sign up on developers.giphy.com\n2. Create an app and choose “API”\n3. Paste the key here and press Enter');
        this._setMessage(error ? `${error}\n\n${steps}` : steps);
        const entry = new St.Entry({
            hint_text: _('GIPHY API key'), style_class: 'winv-search', can_focus: true, x_expand: true,
        });
        entry.clutter_text.connect('activate', () => {
            const key = entry.text.trim();
            if (!key)
                return;
            this.panel.settings.set_string('giphy-key', key);
            this.panel.focusEntry();
            this._setMessage(_('Loading…'));
            this.render('');
        });
        const link = new St.Button({
            label: _('Open developers.giphy.com'), style_class: 'winv-text-button', can_focus: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        link.connect('clicked', () => {
            this.panel.close();
            Gio.AppInfo.launch_default_for_uri('https://developers.giphy.com/dashboard/',
                global.create_app_launch_context(0, -1));
        });
        this.content.add_child(entry);
        this.content.add_child(link);
    }

    _show(gifs) {
        this._shown = gifs;
        if (!gifs.length) {
            this._setMessage(_('No GIF found.'));
            return;
        }
        this.content.destroy_all_children();
        this.scroll.vadjustment.value = 0;
        this.content.add_child(new St.Label({
            text: `Powered by GIPHY · ${_('Shift+click: paste the link')}`, style_class: 'winv-heading',
        }));
        const box = new St.BoxLayout({style_class: 'winv-gifs', x_expand: true});
        const columns = [0, 1].map(() => {
            const actor = new St.BoxLayout({orientation: VERTICAL, style_class: 'winv-gifs'});
            box.add_child(actor);
            return {actor, height: 0};
        });
        const width = 168;
        for (const gif of gifs) {
            const column = columns[0].height <= columns[1].height ? columns[0] : columns[1];
            const height = Math.round(width * gif.ratio);
            column.height += height;
            column.actor.add_child(this._button(gif, width, height));
        }
        this.content.add_child(box);
    }

    _button(gif, width, height) {
        const image = new St.Widget({width, height});
        const button = this.track(new St.Button({
            style_class: 'winv-gif', can_focus: true, child: image, accessible_name: gif.title,
        }));
        const serial = this._serial;
        const alive = () => serial === this._serial;
        const ignore = e => alive() && console.warn(`winv: GIF: ${e}`);

        this._api.fetch(gif.still).then(bytes => {
            if (alive())
                showPixbuf(image, pixbufFromBytes(bytes));
        }).catch(ignore);

        // Only animated on hover or keyboard focus, to stay light.
        let stop = null;
        let wanted = false;
        const update = async () => {
            wanted = button.hover || button.has_key_focus();
            if (!wanted) {
                if (stop) {
                    stop();
                    this._stops.delete(stop);
                    stop = null;
                }
                return;
            }
            try {
                gif.bytes ??= await this._api.fetch(gif.preview);
                if (alive() && wanted && !stop) {
                    stop = playGif(image, gif.bytes);
                    this._stops.add(stop);
                }
            } catch (e) {
                ignore(e);
            }
        };
        button.connect('notify::hover', update);
        button.connect('key-focus-in', update);
        button.connect('key-focus-out', update);
        button.connect('clicked', () => {
            const [, , mods] = global.get_pointer();
            this._pick(gif, (mods & Clutter.ModifierType.SHIFT_MASK) !== 0);
        });
        return button;
    }

    activateFirst() {
        if (this._shown[0])
            this._pick(this._shown[0], false);
    }

    async _pick(gif, asLink) {
        if (asLink) {
            this.panel.finish(p => p.pasteText(gif.link));
            return;
        }
        const serial = this._serial;
        try {
            const path = await this._api.download(gif);
            if (serial === this._serial)
                this.panel.finish(p => p.pasteFile(path));
        } catch (e) {
            if (serial === this._serial)
                this._setMessage(_('The GIF could not be downloaded.'));
        }
    }
}

const panelTabs = () => [
    ['edit-paste-symbolic', _('Clipboard'), ClipboardPage],
    ['face-smile-symbolic', _('Emojis'), EmojiPage],
    [null, _('GIFs'), GifPage],
];

export const Panel = GObject.registerClass({
    GTypeName: 'WinVPanel',
    Signals: {'closed': {}},
}, class Panel extends St.Widget {
    _init({settings, history, paster, dir, caret}) {
        super._init({reactive: true, width: global.stage.width, height: global.stage.height});
        Object.assign(this, {settings, history, dir});
        this._paster = paster;
        this._caret = caret;
        this._grab = null;
        this._page = null;

        this._box = new St.BoxLayout({
            orientation: VERTICAL, style_class: 'winv-panel', reactive: true,
        });
        this.add_child(this._box);

        const tabs = new St.BoxLayout({style_class: 'winv-tabs'});
        this._pages = panelTabs();
        this._tabs = this._pages.map(([icon, name], index) => {
            const button = new St.Button({
                style_class: 'winv-tab', can_focus: true, x_expand: true, accessible_name: name,
                child: icon ? new St.Icon({icon_name: icon, icon_size: 18})
                    : new St.Label({text: 'GIF', y_align: Clutter.ActorAlign.CENTER}),
            });
            button.connect('clicked', () => this.showTab(index));
            tabs.add_child(button);
            return button;
        });
        this._box.add_child(tabs);

        this._entry = new St.Entry({style_class: 'winv-search', can_focus: true, x_expand: true});
        this._entry.clutter_text.connect('text-changed', () => {
            if (!this._silent)
                this._page?.render(this._entry.text);
        });
        this._entry.clutter_text.connect('activate', () => this._page.activateFirst());
        this._box.add_child(this._entry);

        this._holder = new St.Bin({x_expand: true, y_expand: true});
        this._box.add_child(this._holder);
        this.connect('destroy', () => {
            this._releaseGrab();
            this._page?.destroy();
            this._page = null;
        });
    }

    open() {
        Main.layoutManager.addTopChrome(this);
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.is_revoked()) {
            this.close();
            return false;
        }
        this._place();
        this.showTab(0);
        this._box.opacity = 0;
        this._box.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        return true;
    }

    close() {
        if (!this._grab)
            return;
        this._releaseGrab();
        this.reactive = false;
        this.emit('closed');
        this._box.ease({
            opacity: 0, duration: 80, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this.destroy(),
        });
    }

    _releaseGrab() {
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
    }

    // Closes the panel, then lets the action run in the active window.
    finish(action) {
        const paster = this._paster;
        this.close();
        action(paster);
    }

    showTab(index) {
        this._index = index;
        this._tabs.forEach((tab, i) => {
            if (i === index)
                tab.add_style_pseudo_class('checked');
            else
                tab.remove_style_pseudo_class('checked');
        });
        this._page?.destroy();
        this._holder.child?.destroy();
        this._page = new this._pages[index][2](this);
        this._holder.child = this._page.actor;
        this._entry.hint_text = this._page.hint;
        this.clearSearch();
        this.focusEntry();
        this._page.render('');
    }

    clearSearch() {
        this._silent = true;
        this._entry.text = '';
        this._silent = false;
    }

    focusEntry() {
        this._entry.grab_key_focus();
    }

    // Below the text cursor when it is known, otherwise near the pointer.
    _place() {
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const [width, height] = [WIDTH * scaleFactor, HEIGHT * scaleFactor];
        let [x, y] = global.get_pointer();
        let top = y;

        const frame = global.display.focus_window?.get_frame_rect();
        const caret = this._caret;
        if (caret && frame && caret.origin.y > 0 &&
            caret.origin.x >= frame.x && caret.origin.x <= frame.x + frame.width &&
            caret.origin.y >= frame.y && caret.origin.y <= frame.y + frame.height) {
            x = caret.origin.x;
            top = caret.origin.y;
            y = top + caret.size.height;
        }

        const monitor = Main.layoutManager.monitors.find(m =>
            x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ??
            Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const clamp = (v, min, max) => Math.max(min, Math.min(v, max));

        y += MARGIN;
        if (y + height > area.y + area.height && top - MARGIN - height >= area.y)
            y = top - MARGIN - height;
        this._box.set_size(width, Math.min(height, area.height - 2 * MARGIN));
        this._box.set_position(
            Math.round(clamp(x, area.x + MARGIN, area.x + area.width - width - MARGIN)),
            Math.round(clamp(y, area.y + MARGIN, area.y + area.height - this._box.height - MARGIN)));
    }

    _pressedOutside(event) {
        if (global.stage.get_event_actor(event) !== this)
            return Clutter.EVENT_PROPAGATE;
        this.close();
        return Clutter.EVENT_STOP;
    }

    vfunc_button_press_event(event) {
        return this._pressedOutside(event);
    }

    vfunc_touch_event(event) {
        return event.type() === Clutter.EventType.TOUCH_BEGIN
            ? this._pressedOutside(event) : Clutter.EVENT_PROPAGATE;
    }

    vfunc_key_press_event(event) {
        const key = event.get_key_symbol();
        const ctrl = event.get_state() & Clutter.ModifierType.CONTROL_MASK;
        if (key === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if (ctrl && (key === Clutter.KEY_Page_Down || key === Clutter.KEY_Page_Up)) {
            const step = key === Clutter.KEY_Page_Down ? 1 : this._pages.length - 1;
            this.showTab((this._index + step) % this._pages.length);
            return Clutter.EVENT_STOP;
        }
        // GNOME Shell does not handle focus navigation during a modal grab.
        const direction = DIRECTIONS.get(key);
        if (direction !== undefined) {
            const focus = global.stage.get_key_focus();
            if (key === Clutter.KEY_Down && this._entry.contains(focus))
                this._page.content.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
            else
                this._box.navigate_focus(focus, direction, TAB_KEYS.has(key));
            return Clutter.EVENT_STOP;
        }
        return super.vfunc_key_press_event(event);
    }
});
