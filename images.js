import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

Gio._promisify(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish');

export function showPixbuf(actor, pixbuf) {
    const {width, height} = pixbuf;
    const content = actor.content instanceof St.ImageContent
        ? actor.content : St.ImageContent.new_with_preferred_size(width, height);
    content.set_bytes(global.stage.context.get_backend().get_cogl_context(),
        pixbuf.read_pixel_bytes(),
        pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        width, height, pixbuf.get_rowstride());
    actor.content = content;
}

export async function loadThumbnail(path, width, height, cancellable) {
    const stream = Gio.File.new_for_path(path).read(null);
    return GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, width, height, true, cancellable);
}

export function pixbufFromBytes(bytes) {
    return GdkPixbuf.Pixbuf.new_from_stream(Gio.MemoryInputStream.new_from_bytes(bytes), null);
}

/** Plays a GIF in an actor and returns the function that stops it. */
export function playGif(actor, bytes) {
    const anim = GdkPixbuf.PixbufAnimation.new_from_stream(
        Gio.MemoryInputStream.new_from_bytes(bytes), null);
    if (anim.is_static_image())
        return () => {};
    const iter = anim.get_iter(null);
    let id = 0;
    const tick = () => {
        iter.advance(null);
        showPixbuf(actor, iter.get_pixbuf());
        const delay = iter.get_delay_time();
        id = delay < 0 ? 0 : GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, Math.max(delay, 30), tick);
        return GLib.SOURCE_REMOVE;
    };
    tick();
    return () => {
        if (id)
            GLib.source_remove(id);
        id = 0;
    };
}
