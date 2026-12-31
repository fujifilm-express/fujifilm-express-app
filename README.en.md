<img src="assets/app-icon/logo.svg" width="380" alt="">

# Fujifilm Express

[Español](README.md)

An app for Windows, Linux and macOS, for photographers who shoot with a Fujifilm X-T4. It reads the recipe of every photo, organizes the collection and helps you pick, without ever changing the originals. It complements Lightroom and Capture One: the quick way for light work.

This is an independent project, not affiliated with Fujifilm.

## Install

Download `fujifilm-express-<version>-windows-x64-setup.exe` from the [latest release](https://github.com/fujifilm-express/fujifilm-express-app/releases/latest) and run it. It doesn't ask for administrator rights and installs over the previous version. There is also a portable `.zip`.

The app tells you about new versions and updates itself when you ask it to. When it opens it asks GitHub, sending only its name and version; you can turn this off in the version button, top right. The portable copy tells you, but you download it by hand.

The executable has no Windows signature: if Windows warns about an “unknown publisher”, choose **More info → Run anyway**.

**Linux:** the `.deb` (Debian 12, Ubuntu 22.04 or later), the `.rpm` (Fedora) or the `.tar.gz`, for `x64` and `arm64`. **macOS (in testing):** the `.dmg`, for Apple silicon and Intel, from macOS 13 with Safari 17 or later. It isn't signed by Apple: the first time, go to **Settings → Privacy & Security → Open Anyway**. On both, the camera by cable is also in testing. With the `.tar.gz`, first copy `lib/udev/rules.d/70-fujifilm-express.rules` to `/etc/udev/rules.d` and plug the camera in again.

The app is in English and Spanish. It follows the system language, and you can change it in the version button; on the phone, in **Filters**.

Your library (stars, albums, tags, recipes and edits) lives in `%LOCALAPPDATA%\Fujifilm Express` (Windows), `~/.local/share/fujifilm-express` (Linux) or `~/Library/Application Support/Fujifilm Express` (macOS). Uninstalling doesn't delete it. The app backs it up once a day; photos are not part of these backups.

## What it does

- **Library:** albums, tags, calendar, search, ratings from the keyboard, bursts grouped together and compared side by side at 100%.
- **Recipes:** groups photos by their in-camera settings. Create recipes by hand or paste them from a website; versions of the same recipe stay together.
- **Editing:** light, color, curve, crop, perspective, healing, saved styles, and layers with brush, gradients, and automatic subject and sky selection, where you can add or subtract areas. It works on the JPEG inside the RAF and always exports a separate copy.
- **Camera:** imports by cable or from a card, verifying every copy; plans C1–C7 and reads or writes them over USB; and develops a RAF in the camera itself with another film simulation, recipe, exposure, white balance or tone. Writing C1–C7 is only enabled for the X-T4 with firmware 2.12.
- **Layouts:** carousels and stories of up to 20 pages, with templates, collages across pages and text.
- **Phone:** browse, rate and make posts from your phone's browser on your own Wi-Fi. Whatever you export on the computer shows up there, ready to save and post. It's off by default and each phone is paired with a code. The connection is not encrypted: trusted networks only.

The [Spanish README](README.md) goes into more detail and covers development.

## Credits

This program is based in part on the work of the Independent JPEG Group. Fonts, models and their licenses are listed in the [Spanish README](README.md) and in `assets/models`.
