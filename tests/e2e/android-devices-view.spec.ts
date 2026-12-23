import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'
import { resolve } from 'node:path'

// A 2x4 PNG (portrait), so the screen keeps a phone's shape.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAAEklEQVR4nGNgYPj/H4QZsDEAvvAP8ZgCZ5UAAAAASUVORK5CYII=', 'base64')

const DEVICES = [
  { serial: 'emulator-5554', state: 'device', kind: 'emulator', model: 'sdk gphone64 x86 64', product: 'sdk', avd: 'Pixel_8_API_35' },
  { serial: '192.168.1.20:5555', state: 'device', kind: 'network', model: 'Pixel 7', product: 'panther' },
  { serial: 'R5CT1234ABC', state: 'unauthorized', kind: 'usb', model: '', product: '' },
  { serial: 'emulator-5564', state: 'device', kind: 'emulator', model: 'SM S908E', product: 'x', label: 'BlueStacks App Player', bluestacks: true },
]

interface SocketLog { events: Array<{ name: string; data: any }> }

/** Just enough of Engine.IO v4 / Socket.IO v5 for the `/android` namespace. */
function serveAndroidSocket(ws: WebSocketRoute, log: SocketLog, silent: (data: any) => boolean = () => false) {
  ws.send(`0${JSON.stringify({ sid: 'e2e', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1e6 })}`)
  ws.onMessage(message => {
    const text = String(message)
    if (text === '2') return ws.send('3')
    if (text.startsWith('40/android')) return ws.send('40/android,{"sid":"android-e2e"}')
    const event = /^42\/android,(\d*)(\[.*\])$/.exec(text)
    if (!event) return
    const [name, data] = JSON.parse(event[2])
    log.events.push({ name, data })
    if (event[1]) ws.send(`43/android,${event[1]}[{"ok":true}]`)
    if (name === 'screen.watch' && !silent(data)) {
      ws.send(`451-/android,["screen.frame",{"serial":${JSON.stringify(data.serial)},"mime":"image/png","width":2,"height":4,"source":"screencap","data":{"_placeholder":true,"num":0}}]`)
      ws.send(PNG)
    }
  })
}

async function openFixture(page: Page) {
  const requests: Array<{ method: string; path: string; body: any }> = []
  const socket: SocketLog = { events: [] }
  const errors: string[] = []
  let settings = { adbPath: '', sdkPath: '', streamWidth: 540, autoConnect: ['192.168.1.20:5555'], detectBlueStacks: true, adbServer: '' }
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => { localStorage.setItem('hermes_locale', 'en'); (window as any).__APP_VERSION__ = 'test' })
  await page.routeWebSocket('**/socket.io/**', ws => serveAndroidSocket(ws, socket))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET') requests.push({ method: request.method(), path: url.pathname, body: request.postDataJSON() })
    if (url.pathname === '/api/studio/android/settings') {
      settings = { ...settings, ...request.postDataJSON() }
      return route.fulfill({ json: { settings } })
    }
    if (url.pathname === '/api/studio/android') {
      return route.fulfill({ json: {
        adb: '/usr/bin/adb', adbVersion: '1.0.41', emulator: '/opt/android-sdk/emulator/emulator',
        settings,
        bluestacks: [
          { id: 'Pie64', name: 'BlueStacks App Player', port: 5565, adbEnabled: true, running: true },
          { id: 'Pie64_1', name: 'Testing', port: 5575, adbEnabled: false, running: false },
        ],
        devices: DEVICES,
        avds: [{ name: 'Pixel_8_API_35', running: true, serial: 'emulator-5554' }, { name: 'Tablet_API_34', running: false }],
      } })
    }
    if (url.pathname === '/api/studio/android/connect') return route.fulfill({ json: { serial: '10.0.0.5:5555', message: 'connected to 10.0.0.5:5555' } })
    return route.fulfill({ json: { ok: true } })
  })
  const entry = '/@fs/' + resolve('tests/e2e/fixtures/android-devices-view.ts').replaceAll('\\', '/').replace(/^\//, '')
  await page.route('**/__android_view__*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>` }))
  return { requests, socket, errors }
}

test('lists devices, streams the selected screen and sends taps and keys', async ({ page }) => {
  const { socket, errors } = await openFixture(page)
  await page.goto('/__android_view__')
  const list = page.getByTestId('android-devices')
  await expect(list.locator('.android-device')).toHaveCount(4)
  await expect(list.locator('.android-device').nth(2)).toBeDisabled()

  const screen = page.getByTestId('android-screen')
  await expect(screen).toBeVisible()
  await expect.poll(() => socket.events.find(e => e.name === 'screen.watch')?.data).toMatchObject({ serial: 'emulator-5554' })

  const box = (await screen.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4)
  await expect.poll(() => socket.events.find(e => e.name === 'input')?.data).toMatchObject({
    serial: 'emulator-5554', gesture: { type: 'tap', x: expect.closeTo(0.5, 1), y: expect.closeTo(0.25, 1) },
  })

  await page.getByRole('button', { name: 'Home' }).click()
  await expect.poll(() => socket.events.filter(e => e.name === 'input').map(e => e.data.gesture)).toContainEqual({ type: 'key', key: 'home' })

  // Picking the wireless phone moves the stream to it.
  await list.locator('.android-device').nth(1).click()
  await expect.poll(() => socket.events.filter(e => e.name === 'screen.unwatch').map(e => e.data.serial)).toEqual(['emulator-5554'])
  await expect.poll(() => socket.events.filter(e => e.name === 'screen.watch').map(e => e.data.serial)).toContain('192.168.1.20:5555')
  expect(errors).toEqual([])
})

test('plays live video on a canvas, and goes back to screenshots when the browser gives up', async ({ page }) => {
  // The test browser may have no H.264, so the decoder is a stand-in that draws one green frame per packet.
  await page.addInitScript(() => {
    ;(window as any).decoded = []
    ;(window as any).EncodedVideoChunk = class { constructor(init: object) { Object.assign(this, init) } }
    ;(window as any).VideoDecoder = class {
      static async isConfigSupported() { return { supported: true } }
      state = 'unconfigured'
      hooks: any
      constructor(hooks: any) { this.hooks = hooks }
      configure(config: any) { this.state = 'configured'; (window as any).decoded.push(config.codec) }
      decode(chunk: any) {
        if (chunk.timestamp === 99) return this.hooks.error(new Error('broken'))
        const canvas = new OffscreenCanvas(40, 80)
        const context = canvas.getContext('2d')!
        context.fillStyle = 'rgb(0, 200, 0)'
        context.fillRect(0, 0, 40, 80)
        this.hooks.output(new VideoFrame(canvas, { timestamp: chunk.timestamp }))
      }
      close() { this.state = 'closed' }
    }
  })
  const { socket, errors } = await openFixture(page)
  let push = (_pts: number, _config: boolean, _key: boolean) => {}
  await page.routeWebSocket('**/socket.io/**', ws => {
    serveAndroidSocket(ws, socket, data => data.video === true)
    push = (pts, config, key) => {
      ws.send(`451-/android,["screen.video",{"serial":"emulator-5554","config":${config},"key":${key},"pts":${pts},"data":{"_placeholder":true,"num":0}}]`)
      ws.send(config ? Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0xda]) : Buffer.from([0, 0, 0, 1, key ? 0x65 : 0x41, 1]))
    }
  })
  await page.goto('/__android_view__')
  await expect.poll(() => socket.events.find(e => e.name === 'screen.watch')?.data).toEqual({ serial: 'emulator-5554', video: true })
  push(0, true, false)
  push(1, false, false) // before the first key frame: skipped
  push(2, false, true)
  push(3, false, false)
  const video = page.getByTestId('android-video')
  await expect(video).toBeVisible()
  await expect(page.getByTestId('android-view')).toContainText('Live video')
  await expect.poll(() => video.evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height, canvas.getContext('2d')!.getImageData(20, 40, 1, 1).data[1] > 150])).toEqual([40, 80, true])
  expect(await page.evaluate(() => (window as any).decoded)).toEqual(['avc1.42c01f'])

  const box = (await video.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4)
  await expect.poll(() => socket.events.find(e => e.name === 'input')?.data.gesture).toMatchObject({ type: 'tap', x: expect.closeTo(0.5, 1), y: expect.closeTo(0.25, 1) })

  push(99, false, false)
  await expect(page.getByTestId('android-screen')).toBeVisible()
  await expect(video).toHaveCount(0)
  expect(socket.events.filter(e => e.name === 'screen.watch').at(-1)?.data).toEqual({ serial: 'emulator-5554', video: false })
  expect(errors).toEqual([])
})

test('connects a network device such as BlueStacks and starts an emulator', async ({ page }) => {
  const { requests, errors } = await openFixture(page)
  await page.goto('/__android_view__')
  await page.getByTestId('android-connect-endpoint').locator('input').fill('10.0.0.5')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect.poll(() => requests.find(r => r.path === '/api/studio/android/connect')?.body).toEqual({ endpoint: '10.0.0.5' })
  await page.getByRole('button', { name: 'Start' }).click()
  await expect.poll(() => requests.some(r => r.path === '/api/studio/android/avds/Tablet_API_34/start')).toBe(true)
  expect(errors).toEqual([])
})

test('shows BlueStacks instances and manages remembered devices', async ({ page }) => {
  const { requests, errors } = await openFixture(page)
  await page.goto('/__android_view__')
  await expect(page.getByTestId('android-devices')).toContainText('BlueStacks App Player')
  const bluestacks = page.getByTestId('android-bluestacks')
  await expect(bluestacks).toContainText('Running · port 5565')
  await expect(bluestacks).toContainText('Not running')
  await expect(bluestacks).toContainText('Turn on ADB in BlueStacks')
  await page.getByTestId('android-detect-bluestacks').click()
  await expect.poll(() => requests.find(r => r.path === '/api/studio/android/settings')?.body).toEqual({ detectBlueStacks: false })
  await page.getByTestId('android-remembered').getByRole('button', { name: 'Forget' }).click()
  await expect.poll(() => requests.filter(r => r.path === '/api/studio/android/settings').at(-1)?.body).toEqual({ autoConnect: [] })
  await expect(page.getByTestId('android-remembered').locator('li')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('uses devices from another computer through its adb server', async ({ page }) => {
  const { requests, errors } = await openFixture(page)
  await page.goto('/__android_view__')
  await page.getByTestId('android-adb-server').locator('input').fill('192.168.1.30')
  await page.getByTestId('android-settings').getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => requests.find(r => r.path === '/api/studio/android/settings')?.body).toEqual({ adbServer: '192.168.1.30' })
  await expect(page.getByTestId('android-view')).toContainText('Devices from 192.168.1.30')
  expect(errors).toEqual([])
})

test('inside the Studio Own app, This phone opens the native Omi and phone AI panel', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = []
    ;(window as any).studioOwnCalls = calls
    ;(window as any).StudioOwn = { isTermuxInstalled: () => true, runInTermux: () => calls.push('termux'), openOmiPanel: () => calls.push('omi') }
  })
  const { errors } = await openFixture(page)
  await page.goto('/__android_view__')
  await page.getByTestId('android-this-phone').getByRole('button', { name: 'Omi and phone AI' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).studioOwnCalls)).toEqual(['omi'])
  expect(errors).toEqual([])
})

test('an older Studio Own app without the Omi panel shows no Omi button', async ({ page }) => {
  await page.addInitScript(() => { (window as any).StudioOwn = { isTermuxInstalled: () => true, runInTermux: () => {} } })
  await openFixture(page)
  await page.goto('/__android_view__')
  await expect(page.getByTestId('android-this-phone')).toBeVisible()
  await expect(page.getByTestId('android-omi-panel')).toHaveCount(0)
})
