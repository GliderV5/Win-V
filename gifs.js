import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'winv']);
const MAX_AGE = 7 * 24 * 3600;

// Searches are kept for a while to spare the quota (100 requests per hour).
const searchCache = new Map();

export function clearSearchCache() {
    searchCache.clear();
}

export class HttpError extends Error {
    constructor(status) {
        super(`HTTP ${status}`);
        this.status = status;
    }
}

export class Giphy {
    constructor(key) {
        this._key = key;
        this._session = new Soup.Session({timeout: 15});
        this.cancellable = new Gio.Cancellable();
    }

    destroy() {
        this.cancellable.cancel();
        this._session.abort();
    }

    async fetch(url) {
        const message = Soup.Message.new('GET', url);
        const bytes = await this._session.send_and_read_async(
            message, GLib.PRIORITY_DEFAULT, this.cancellable);
        if (message.status_code !== 200)
            throw new HttpError(message.status_code);
        return bytes;
    }

    async search(query) {
        const cached = searchCache.get(query);
        if (cached && Date.now() - cached.time < 30 * 60 * 1000)
            return cached.gifs;

        const params = {api_key: this._key, limit: '24', rating: 'pg-13'};
        if (query)
            Object.assign(params, {q: query, lang: GLib.get_language_names()[0].slice(0, 2)});
        const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
        const bytes = await this.fetch(
            `https://api.giphy.com/v1/gifs/${query ? 'search' : 'trending'}?${qs}`);

        const {data} = JSON.parse(new TextDecoder().decode(bytes.toArray()));
        const gifs = data.filter(g => g.images?.fixed_width_still?.url).map(g => ({
            id: g.id,
            title: g.title || 'GIF',
            link: g.images.original.url,
            still: g.images.fixed_width_still.url,
            preview: g.images.fixed_width.url,
            file: g.images.downsized?.url || g.images.original.url,
            ratio: Number(g.images.fixed_width.height) / Number(g.images.fixed_width.width) || 1,
        }));
        searchCache.set(query, {time: Date.now(), gifs});
        return gifs;
    }

    async download(gif) {
        const path = GLib.build_filenamev([CACHE_DIR, `${gif.id.replace(/\W/g, '')}.gif`]);
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) {
            const bytes = await this.fetch(gif.file);
            GLib.mkdir_with_parents(CACHE_DIR, 0o700);
            GLib.file_set_contents(path, bytes.toArray());
        }
        return path;
    }
}

export function cleanGifCache() {
    const dir = Gio.File.new_for_path(CACHE_DIR);
    if (!dir.query_exists(null))
        return;
    const limit = Date.now() / 1000 - MAX_AGE;
    for (const info of dir.enumerate_children('standard::name,time::modified', 0, null)) {
        if (info.get_attribute_uint64('time::modified') < limit)
            dir.get_child(info.get_name()).delete(null);
    }
}
