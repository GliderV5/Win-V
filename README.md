# Win-V

GNOME Shell extension that brings clipboard history, emojis and GIFs together in one panel, opened next to the text cursor.

- **Clipboard**: text, images and files, with search, pinning and direct pasting (terminals included)
- **Emojis**: search in English or French, recent emojis, right-click for variants
- **GIFs**: GIPHY search; click pastes the file, Shift+click pastes the link

Requires GNOME 50, and `gettext` to build. Available in English and French.

## Installation

```sh
git clone https://github.com/GliderV5/Win-V.git
cd Win-V
./pack.sh
gnome-extensions install --force winv@gliderv5.github.io.shell-extension.zip
```

Log out and back in, then:

```sh
gnome-extensions enable winv@gliderv5.github.io
gnome-extensions prefs winv@gliderv5.github.io
```

## Shortcut

No shortcut is set by default: choose one in the preferences. To use Super+V, first remove it from the notification list, which stays on Super+M:

```sh
gsettings set org.gnome.shell.keybindings toggle-message-tray "['<Super>m']"
```

In the panel: arrow keys to move, Enter to paste, Delete to remove an item, Ctrl+Page Up/Down to switch tabs, Escape to close.

## Privacy

- The history never leaves your computer. Only pinned items are kept after logout, in `~/.local/share/winv`.
- Content flagged as a password by its application (`x-kde-passwordManagerHint`) is ignored. Passwords copied from applications that do not flag them are recorded.
- The GIF tab contacts GIPHY with your own [API key](https://developers.giphy.com/dashboard/). Nothing is sent until you open that tab with a key set.

## Credits

Developed with the help of Claude Code. Emoji names come from [emojibase](https://github.com/milesj/emojibase) (MIT, see `data/LICENSE-emojibase`).

## License

GPL-2.0-or-later
