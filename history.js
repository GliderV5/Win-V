import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const MAX_TEXT = 500_000;
const MAX_IMAGE = 20 * 1024 * 1024;
// Set by password managers on the secrets they copy.
const SECRET_HINT = 'x-kde-passwordManagerHint';
const FILES_MARK = 'x-special/gnome-copied-files';

function readJson(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
        if (!e.matches?.(GLib.FileError, GLib.FileError.NOENT))
            console.error(`winv: reading ${path}: ${e}`);
        return [];
    }
}

function writePrivate(path, data) {
    GLib.file_set_contents_full(path, data, GLib.FileSetContentsFlags.CONSISTENT, 0o600);
}

/**
 * Only pinned items outlive the session: the rest is stored in
 * XDG_RUNTIME_DIR, which is in memory and wiped at logout.
 */
export class History {
    constructor(settings) {
        this._settings = settings;
        this._clip = St.Clipboard.get_default();
        this._sessionDir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'winv']);
        this._pinnedDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'winv']);
        for (const dir of [this._sessionDir, this._pinnedDir])
            GLib.mkdir_with_parents(dir, 0o700);

        this.items = [
            ...readJson(this._jsonPath(true)),
            ...readJson(this._jsonPath(false)),
        ].filter(i => i.type !== 'image' || GLib.file_test(this.imagePath(i), GLib.FileTest.EXISTS));

        this._serial = 0;
        this._muted = false;
        this._saveId = 0;
        this._selection = global.display.get_selection();
        this._ownerId = this._selection.connect('owner-changed', (_s, type, source) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD) {
                this._serial++;
                if (source && !this._muted)
                    this._capture(this._serial);
            }
        });
    }

    destroy() {
        this._selection.disconnect(this._ownerId);
        this._serial = -1;
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
            this._save();
        }
    }

    _jsonPath(pinned) {
        return GLib.build_filenamev(pinned
            ? [this._pinnedDir, 'pinned.json'] : [this._sessionDir, 'history.json']);
    }

    imagePath(item) {
        return GLib.build_filenamev([item.pinned ? this._pinnedDir : this._sessionDir, `${item.id}.img`]);
    }

    _capture(serial) {
        const mimes = this._clip.get_mimetypes(CLIPBOARD);
        if (mimes.includes(SECRET_HINT))
            return;
        // Reading is asynchronous: a more recent copy cancels this one.
        const fresh = () => serial === this._serial;

        if (mimes.includes(FILES_MARK) && mimes.includes('text/uri-list')) {
            this._clip.get_content(CLIPBOARD, 'text/uri-list', (_c, bytes) => {
                if (fresh() && bytes?.get_size())
                    this._addText('files', new TextDecoder().decode(bytes.toArray()).trim());
            });
        } else if (mimes.some(m => m.startsWith('text/plain') || m === 'UTF8_STRING' || m === 'STRING')) {
            this._clip.get_text(CLIPBOARD, (_c, text) => {
                if (fresh() && text?.trim() && text.length <= MAX_TEXT)
                    this._addText('text', text);
            });
        } else {
            const mime = ['image/png', 'image/jpeg', 'image/webp'].find(m => mimes.includes(m));
            if (!mime)
                return;
            this._clip.get_content(CLIPBOARD, mime, (_c, bytes) => {
                const size = bytes?.get_size() ?? 0;
                if (!fresh() || size === 0 || size > MAX_IMAGE)
                    return;
                const id = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
                const known = this.items.find(i => i.id === id);
                const item = known ?? {id, type: 'image', mime, pinned: false};
                if (!known)
                    writePrivate(this.imagePath(item), bytes.toArray());
                this._promote(item);
            });
        }
    }

    _addText(type, text) {
        const id = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, `${type}:${text}`, -1);
        this._promote(this.items.find(i => i.id === id) ?? {id, type, text, pinned: false});
    }

    // Moves the item to the top and drops what exceeds the maximum size.
    _promote(item) {
        this.items = [item, ...this.items.filter(i => i !== item)];
        const max = this._settings.get_int('history-size');
        let count = 0;
        for (const old of this.items.filter(i => !i.pinned && ++count > max))
            this._drop(old);
        this._queueSave();
    }

    _drop(item) {
        this.items = this.items.filter(i => i !== item);
        if (item.type === 'image')
            GLib.unlink(this.imagePath(item));
    }

    remove(item) {
        this._drop(item);
        this._queueSave();
    }

    clear() {
        for (const item of this.items.filter(i => !i.pinned))
            this._drop(item);
        this._queueSave();
    }

    togglePin(item) {
        const from = this.imagePath(item);
        item.pinned = !item.pinned;
        if (item.type === 'image') {
            Gio.File.new_for_path(from).move(Gio.File.new_for_path(this.imagePath(item)),
                Gio.FileCopyFlags.OVERWRITE, null, null);
        }
        this._queueSave();
    }

    copy(item) {
        if (item.type === 'text') {
            this.setText(item.text);
        } else if (item.type === 'files') {
            this.setContent('text/uri-list', new TextEncoder().encode(`${item.text}\r\n`));
        } else {
            const [, bytes] = GLib.file_get_contents(this.imagePath(item));
            this.setContent(item.mime, bytes);
        }
        this._promote(item);
    }

    // Writes made by the panel, which must not create history entries.
    setText(text) {
        this._mute(() => this._clip.set_text(CLIPBOARD, text));
    }

    setContent(mime, bytes) {
        this._mute(() => this._clip.set_content(CLIPBOARD, mime, new GLib.Bytes(bytes)));
    }

    _mute(fn) {
        this._muted = true;
        try {
            fn();
        } finally {
            this._muted = false;
        }
    }

    _queueSave() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }

    _save() {
        try {
            for (const pinned of [true, false]) {
                writePrivate(this._jsonPath(pinned),
                    new TextEncoder().encode(JSON.stringify(this.items.filter(i => i.pinned === pinned))));
            }
        } catch (e) {
            console.error(`winv: saving: ${e}`);
        }
    }
}
