import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = resolve('scripts/android-backup.py')
const INTERNAL = 'storage/emulated/0'

/** Stands in for adb: a "device" is a folder, and its commands run in this computer's shell. */
const FAKE_ADB = `#!/bin/bash
if [ "$1" = devices ]; then printf 'List of devices attached\\n'; for d in $DEVICES; do printf '%s\\tdevice\\n' "$d"; done; exit 0; fi
shift; root="$FAKE/$1"; shift; verb="$1"; shift
export root
pm() { [ "$1" = path ] && echo "package:/data/app/$3$2/base.apk"; [ "$1" = list ] && cat "$root/packages"; }
getprop() { echo "Fake Tab"; }
settings() { echo a=b; }
dumpsys() { echo "versionName=1.2"; }
content() { case "$3" in *call_log*) echo "Error while accessing provider:call_log" >&2;; *) echo "No result found.";; esac; }
export -f pm getprop settings dumpsys content
map() { sed -e "s#/storage#$root/storage#g" -e "s#/data/app#$root/data/app#g"; }
case "$verb" in
  exec-out|shell) bash -c "$(printf '%s' "$*" | map)" | sed "s#$root##g" ; exit 0 ;;
  pull) cp "$root$1" "$2" ;;
  push) last="\${!#}"; for f in "\${@:1:$#-1}"; do [ -n "$DROP" ] && case "$f" in *"$DROP") continue;; esac; cp -p "$f" "$root$last"; done ;;
  install) echo "package:$(basename "$(dirname "$1")")" >> "$root/packages"; echo Success ;;
esac
`

describe.runIf(process.platform === 'linux')('android-backup.py', () => {
  let dir = ''
  const put = (device: string, path: string, body: string) => {
    const file = join(dir, device, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
  const run = (args: string[], env: Record<string, string> = {}) => {
    const done = spawnSync('python3', ['-B', SCRIPT, ...args], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, FAKE: dir, DEVICES: 'old new', ...env },
    })
    return { code: done.status, out: done.stdout + done.stderr }
  }
  const backup = (env = {}) => run(['backup', 'copy', '--serial', 'old', '--adb', join(dir, 'adb')], env)
  const restore = (args: string[] = [], env = {}) => run(['restore', 'copy', '--serial', 'new', '--adb', join(dir, 'adb'), '--yes', ...args], env)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'android-backup-'))
    writeFileSync(join(dir, 'adb'), FAKE_ADB, { mode: 0o755 })
    put('old', `${INTERNAL}/DCIM/my photo.jpg`, 'photo')
    put('old', `${INTERNAL}/Documents/é & 'q'.txt`, 'note')
    put('old', `${INTERNAL}/Documents/what?.txt`, 'renamed here')
    put('old', `${INTERNAL}/Android/media/app/x.bin`, 'app file')
    put('old', 'storage/ABCD-1234/card.txt', 'card')
    put('old', 'data/app/com.example.app/base.apk', 'apk')
    put('old', 'packages', 'package:com.example.app\n')
    put('new', `${INTERNAL}/DCIM/other.jpg`, 'keep me')
    put('new', 'packages', '')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('backs up files, the SD card and apps, checks them, and restores onto another device', () => {
    const made = backup()
    expect(made.out).toContain('VERIFIED: every file')
    expect(made.out).toContain("wouldn't show adb its: calls")
    expect(made.code).toBe(0)
    expect(readFileSync(join(dir, 'copy/files/internal/Documents/what_.txt'), 'utf8')).toBe('renamed here')
    expect(readFileSync(join(dir, 'copy/index.html'), 'utf8')).toContain('é &amp; &#x27;q&#x27;.txt')
    expect(run(['check', 'copy']).code).toBe(0)

    const back = restore()
    expect(back.out).toContain('everything arrived')
    const at = (path: string) => readFileSync(join(dir, 'new', INTERNAL, path), 'utf8')
    expect(at('DCIM/my photo.jpg')).toBe('photo')
    expect(at("Documents/é & 'q'.txt")).toBe('note')
    expect(at('Documents/what?.txt')).toBe('renamed here')
    expect(at('Restored SD card/card.txt')).toBe('card')
    expect(at('DCIM/other.jpg')).toBe('keep me')
    // App folders belong to apps that may not be there.
    expect(existsSync(join(dir, 'new', INTERNAL, 'Android'))).toBe(false)
    expect(readFileSync(join(dir, 'new/packages'), 'utf8')).toContain('com.example.app')
  })

  it('never guesses between devices and never writes into a used folder', () => {
    const guess = run(['backup', 'copy', '--adb', join(dir, 'adb')])
    expect(guess.code).toBe(1)
    expect(guess.out).toContain('More than one device')
    expect(existsSync(join(dir, 'copy'))).toBe(false)
    put('copy', 'mine.txt', 'x')
    expect(backup().out).toContain('already has something in it')
  })

  it('keeps a different file on the device unless told to overwrite, and notices what did not arrive', () => {
    backup()
    put('new', `${INTERNAL}/DCIM/my photo.jpg`, 'newer photo')
    const kept = restore(['--files'])
    expect(kept.code).toBe(1)
    expect(kept.out).toContain('left alone')
    expect(readFileSync(join(dir, 'new', INTERNAL, 'DCIM/my photo.jpg'), 'utf8')).toBe('newer photo')
    expect(restore(['--files', '--overwrite'], { DROP: 'photo.jpg' }).out).toContain('did not arrive whole: DCIM/my photo.jpg')
    expect(restore(['--files', '--overwrite']).code).toBe(0)
  })

  it('notices a damaged backup, and refuses one that points outside itself', () => {
    backup()
    writeFileSync(join(dir, 'copy/files/internal/DCIM/my photo.jpg'), 'phot0')
    expect(run(['check', 'copy']).code).toBe(1)
    const manifest = join(dir, 'copy/backup.json')
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('DCIM/my photo.jpg", ', '../../../old/packages", ').replace('"path": "DCIM/my photo.jpg"', '"path": "../../../old/packages"'))
    expect(restore(['--files']).out).toContain('points outside the backup')
  })

  it('runs on a plain Python', () => {
    expect(execFileSync('python3', ['-B', SCRIPT, '--help'], { encoding: 'utf8' })).toContain('restore')
  })
})
