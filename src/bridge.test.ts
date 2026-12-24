import { afterEach, describe, expect, it } from 'bun:test'

import { TwirBridgeClient, buildSocketUrl } from './client.ts'
import { createSpicetifyAdapter, type SpicetifyGlobal } from './spotify.ts'
import { loadConfig, saveConfig, type StorageLike } from './storage.ts'

function createMemoryStorage(): StorageLike {
	const map = new Map<string, string>()
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => {
			map.set(key, value)
		},
	}
}

function createFakeSpicetify() {
	const queued: string[] = []
	const removed: string[] = []
	const notifications: string[] = []
	let skipped = 0
	let paused = false
	let progressMs = 42000
	const listeners = new Map<string, Set<(event?: any) => void>>()

	const sp: SpicetifyGlobal = {
		async addToQueue(tracks) {
			for (const t of tracks) queued.push(t.uri)
		},
		async removeFromQueue(tracks) {
			for (const t of tracks) removed.push(t.uri)
		},
		showNotification(msg) {
			notifications.push(msg)
		},
		Player: {
			data: {
				item: {
					uri: 'spotify:track:playing1',
					name: 'Current Song',
					artists: [{ name: 'Artist A' }],
					album: { name: 'Album A', images: [{ url: 'https://img/a.jpg' }] },
					duration: { milliseconds: 185000 },
				},
				isPaused: false,
			},
			getProgress: () => progressMs,
			next() {
				skipped += 1
			},
			pause() {
				paused = true
				if (sp.Player?.data) sp.Player.data.isPaused = true
			},
			play() {
				paused = false
				if (sp.Player?.data) sp.Player.data.isPaused = false
			},
			addEventListener(event, cb) {
				if (!listeners.has(event)) listeners.set(event, new Set())
				listeners.get(event)!.add(cb)
			},
			removeEventListener(event, cb) {
				listeners.get(event)?.delete(cb)
			},
		},
		Platform: {
			PlayerAPI: {
				async getQueue() {
					return {
						queued: queued.map((uri) => ({
							uri,
							name: `Track ${uri}`,
							artists: [{ name: 'Queue Artist' }],
							duration: { milliseconds: 200000 },
						})),
					}
				},
			},
			UserAPI: {
				async getUser() {
					return { displayName: 'Lanore' }
				},
			},
		},
		GraphQL: {
			Definitions: {},
			async Request(def: any, vars) {
				if (def.name === 'searchTracks') {
					return {
						data: {
							searchV2: {
								tracksV2: {
									items: [
										{
											item: {
												data: {
													id: '5PFT4URNOdk6z6H3wzuySZ',
													uri: 'spotify:track:5PFT4URNOdk6z6H3wzuySZ',
													name: `Found: ${vars.searchTerm}`,
													artists: { items: [{ profile: { name: 'Билборды' } }] },
													albumOfTrack: {
														name: 'Крылья',
														coverArt: { sources: [{ url: 'https://img/cover.jpg' }] },
													},
													duration: { totalMilliseconds: 192000 },
												},
											},
										},
									],
								},
							},
						},
					}
				}
				return {
					data: {
						trackUnion: {
							uri: vars.uri,
							name: 'Track By ID',
							firstArtist: { items: [{ profile: { name: 'Maphra' } }] },
							otherArtists: { items: [] },
							albumOfTrack: {
								name: 'Doomed',
								coverArt: { sources: [{ url: 'https://img/doomed.jpg' }] },
							},
							duration: { totalMilliseconds: 174000 },
						},
					},
				}
			},
		},
	}

	return {
		sp,
		queued,
		removed,
		notifications,
		get skipped() {
			return skipped
		},
		get paused() {
			return paused
		},
		setProgress(ms: number) {
			progressMs = ms
		},
		emit(event: string, data?: unknown) {
			for (const cb of listeners.get(event) ?? []) cb({ data })
		},
	}
}

describe('storage & url helpers', () => {
	it('persists and loads bridge configuration', () => {
		const storage = createMemoryStorage()
		expect(loadConfig(storage).apiKey).toBe('')
		saveConfig(
			{
				apiKey: '  secret-key  ',
				serverUrl: 'ws://localhost:3005/socket/spotify-bridge',
				deviceName: 'My Studio PC',
				notifications: false,
			},
			storage
		)
		expect(loadConfig(storage)).toEqual({
			apiKey: 'secret-key',
			serverUrl: 'ws://localhost:3005/socket/spotify-bridge',
			deviceName: 'My Studio PC',
			notifications: false,
		})
	})

	it('attaches apiKey query parameter cleanly', () => {
		expect(buildSocketUrl('wss://twir.app/socket/spotify-bridge', 'abc-123')).toBe(
			'wss://twir.app/socket/spotify-bridge?apiKey=abc-123'
		)
	})
})

describe('TwirBridgeClient end-to-end over real WebSocket', () => {
	let server: ReturnType<typeof Bun.serve> | null = null
	let client: TwirBridgeClient | null = null

	afterEach(() => {
		client?.disconnect()
		client = null
		server?.stop(true)
		server = null
	})

	it('handshakes, executes all commands, and streams state changes', async () => {
		const fake = createFakeSpicetify()
		const adapter = createSpicetifyAdapter(() => fake.sp)

		const receivedFrames: any[] = []
		let activeWs: any = null

		const waitForFrame = (predicate: (frame: any) => boolean) =>
			new Promise<any>((resolve, reject) => {
				const deadline = setTimeout(() => reject(new Error('timeout waiting for frame')), 3000)
				const check = () => {
					const found = receivedFrames.find(predicate)
					if (found) {
						clearTimeout(deadline)
						resolve(found)
						return
					}
					setTimeout(check, 10)
				}
				check()
			})

		server = Bun.serve({
			port: 0,
			fetch(req, srv) {
				const url = new URL(req.url)
				if (url.searchParams.get('apiKey') !== 'test-channel-key') {
					return new Response('Unauthorized', { status: 401 })
				}
				if (srv.upgrade(req, { data: undefined })) return undefined
				return new Response('Upgrade failed', { status: 500 })
			},
			websocket: {
				open(ws) {
					activeWs = ws
				},
				message(ws, raw) {
					const frame = JSON.parse(String(raw))
					receivedFrames.push(frame)
					if (frame.type === 'hello') {
						ws.send(
							JSON.stringify({
								type: 'welcome',
								channelId: '019eae6b-2bcc-786b-b961-a15abbd9360d',
								heartbeatIntervalMs: 60_000,
							})
						)
					}
				},
			},
		})

		client = new TwirBridgeClient(
			{
				apiKey: 'test-channel-key',
				serverUrl: `ws://127.0.0.1:${server.port}/socket/spotify-bridge`,
				deviceName: 'Lanore PC',
				notifications: true,
			},
			adapter
		)
		client.connect()

		const hello = await waitForFrame((f) => f.type === 'hello')
		expect(hello.deviceName).toBe('Lanore PC')
		expect(hello.spotifyUserName).toBe('Lanore')
		expect(hello.playback?.item?.name).toBe('Current Song')
		expect(hello.playback?.progressMs).toBe(42000)
		expect(hello.playback?.isPlaying).toBe(true)

		// Wait until welcome transitions state to connected.
		await new Promise((r) => setTimeout(r, 30))
		expect(client.getState().state).toBe('connected')

		const sendCommand = async (id: string, payload: Record<string, unknown>) => {
			activeWs.send(JSON.stringify({ type: 'command', id, ...payload }))
			return await waitForFrame((f) => f.type === 'result' && f.id === id)
		}

		const searchRes = await sendCommand('cmd-search', {
			action: 'searchTracks',
			query: 'билборды крылья',
			limit: 5,
		})
		expect(searchRes.ok).toBe(true)
		expect(searchRes.data[0].uri).toBe('spotify:track:5PFT4URNOdk6z6H3wzuySZ')
		expect(searchRes.data[0].artistName).toBe('Билборды')

		const trackRes = await sendCommand('cmd-track', {
			action: 'trackById',
			trackId: '6uG3lOMamTpecbrxkihC1j',
		})
		expect(trackRes.ok).toBe(true)
		expect(trackRes.data.artistName).toBe('Maphra')

		const addRes = await sendCommand('cmd-add', {
			action: 'addToQueue',
			trackUri: 'spotify:track:5PFT4URNOdk6z6H3wzuySZ',
		})
		expect(addRes.ok).toBe(true)
		expect(fake.queued).toEqual(['spotify:track:5PFT4URNOdk6z6H3wzuySZ'])
		expect(fake.notifications).toContain('Twir: track added to queue')

		const queueRes = await sendCommand('cmd-queue', { action: 'queue' })
		expect(queueRes.ok).toBe(true)
		expect(queueRes.data).toHaveLength(1)

		const playbackRes = await sendCommand('cmd-playback', { action: 'playback' })
		expect(playbackRes.ok).toBe(true)
		expect(playbackRes.data.item.name).toBe('Current Song')
		expect(playbackRes.data.isPlaying).toBe(true)

		await sendCommand('cmd-pause', { action: 'pause' })
		expect(fake.paused).toBe(true)

		await sendCommand('cmd-resume', { action: 'resume' })
		expect(fake.paused).toBe(false)

		await sendCommand('cmd-skip', { action: 'skipNext' })
		expect(fake.skipped).toBe(1)

		await sendCommand('cmd-remove', {
			action: 'removeFromQueue',
			trackUri: 'spotify:track:5PFT4URNOdk6z6H3wzuySZ',
		})
		expect(fake.removed).toEqual(['spotify:track:5PFT4URNOdk6z6H3wzuySZ'])

		// Player songchange event pushes the updated playback snapshot immediately.
		if (fake.sp.Player?.data?.item) {
			fake.sp.Player.data.item = {
				uri: 'spotify:track:next2',
				name: 'Next Song',
				artists: [{ name: 'Artist B' }],
				album: { name: 'Album B', images: [{ url: 'https://img/b.jpg' }] },
				duration: { milliseconds: 210000 },
			}
		}
		fake.setProgress(1000)
		fake.emit('songchange')
		const stateChanged = await waitForFrame(
			(f) => f.type === 'stateChanged' && f.playback?.item?.name === 'Next Song'
		)
		expect(stateChanged.playback.progressMs).toBe(1000)
		expect(stateChanged.playback.isPlaying).toBe(true)

		// Normal progress tick (< 1500ms drift) does not spam stateChanged.
		const countBeforeTick = receivedFrames.filter((f) => f.type === 'stateChanged').length
		fake.setProgress(1500)
		fake.emit('onprogress', 1500)
		await new Promise((r) => setTimeout(r, 40))
		expect(receivedFrames.filter((f) => f.type === 'stateChanged').length).toBe(countBeforeTick)

		// Seeking (> 1500ms jump) immediately pushes stateChanged with the new progressMs.
		fake.setProgress(95000)
		fake.emit('onprogress', 95000)
		const seekFrame = await waitForFrame(
			(f) => f.type === 'stateChanged' && f.playback?.progressMs === 95000
		)
		expect(seekFrame.playback.item.name).toBe('Next Song')

		// Play/pause toggle pushes paused state immediately.
		fake.sp.Player?.pause?.()
		fake.emit('onplaypause')
		const pauseFrame = await waitForFrame(
			(f) => f.type === 'stateChanged' && f.playback?.isPlaying === false
		)
		expect(pauseFrame.playback.isPlaying).toBe(false)

		// Delayed Player.data update after songchange is caught by the 100ms resync check.
		fake.sp.Player?.play?.()
		fake.emit('songchange')
		setTimeout(() => {
			if (fake.sp.Player?.data) {
				fake.sp.Player.data.item = {
					uri: 'spotify:track:delayed3',
					name: 'Delayed Song',
					artists: [{ name: 'Artist C' }],
					album: { name: 'Album C', images: [{ url: 'https://img/c.jpg' }] },
					duration: { milliseconds: 180000 },
				}
			}
			fake.setProgress(50)
		}, 30)
		const delayedFrame = await waitForFrame(
			(f) => f.type === 'stateChanged' && f.playback?.item?.uri === 'spotify:track:delayed3'
		)
		expect(delayedFrame.playback.item.name).toBe('Delayed Song')

		// Track URI change with small progress delta (< 1500ms) is still caught on onprogress.
		if (fake.sp.Player?.data) {
			fake.sp.Player.data.item = {
				uri: 'spotify:track:progress4',
				name: 'Caught On Progress',
				artists: [{ name: 'Artist D' }],
				album: { name: 'Album D', images: [{ url: 'https://img/d.jpg' }] },
				duration: { milliseconds: 190000 },
			}
		}
		fake.setProgress(200)
		fake.emit('onprogress', 200)
		const progressSwitchFrame = await waitForFrame(
			(f) => f.type === 'stateChanged' && f.playback?.item?.uri === 'spotify:track:progress4'
		)
		expect(progressSwitchFrame.playback.item.name).toBe('Caught On Progress')
	})
})
