# Back up an Android device

`scripts/android-backup.py` copies an Android phone or tablet over adb, checks the
copy, shows it, and puts it onto a device. It needs Python 3.8 or newer and adb.
It doesn't need Studio, root or an app on the device.

## Back up before a wipe

1. Turn on USB debugging, plug the device in, unlock it and tap **Allow**.
2. Run `adb devices` and note the serial.
3. Run:

   ```bash
   python3 android-backup.py backup my-tablet --serial <serial>
   ```

4. Read the last lines. Wipe only after **VERIFIED**. **NOT FULLY VERIFIED** lists
   what was missed or changed.

With more than one device connected it stops unless you name one, so it can't
back up or restore the wrong tablet.

## What is in it

| Included | Not included |
|---|---|
| photos, downloads, documents: everything on internal storage and the SD card that adb can see | logins and data inside apps |
| the apps you added (their APK files) | saved Wi-Fi passwords, the PIN, accounts |
| contacts, calendar, texts and calls, **to read only**, where the device lets adb see them | apps' own folders under `Android/`, on newer Android |
| Android's settings and the app list, **to read only** | empty folders |

Without root, Android gives nobody the data inside apps. For those, use the app's
own export or sync first.

The backup folder isn't encrypted and can hold private things. Keep it somewhere
only you can open.

## Look at it

```bash
python3 android-backup.py view my-tablet    # opens a page with every file, app and list
python3 android-backup.py check my-tablet   # are all files still intact?
```

The files are ordinary files in `my-tablet/files/`, so any file manager works too.

## Put it on a device

```bash
python3 android-backup.py restore my-tablet --serial <serial>
```

It works on the same device after a wipe, or on another one. It asks first, copies
the files, installs the apps and checks that everything arrived.

- `--files` or `--apps` does only that part.
- A different file with the same name is left alone. `--overwrite` replaces it.
- An app that is already installed is left alone. An app made for another kind of
  processor or a newer Android fails, and the list at the end says so.
- SD card files go to the new device's SD card. Without one they go into a
  `Restored SD card` folder.
- Set the device up first if it needs a device owner app (such as Spare Key).
  Restore after that.
