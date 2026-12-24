import {
	EXTENSION_VERSION,
	type BridgeCommand,
	type ClientFrame,
	type ServerFrame,
} from './protocol.ts'
import type { SpotifyAdapter } from './spotify.ts'
import type { BridgeConfig } from './storage.ts'

export type BridgeConnectionState =
	| 'disconnected'
	| 'connecting'
	| 'connected'
	| 'auth_error'
	| 'error'

export interface BridgeStateSnapshot {
	state: BridgeConnectionState
	channelId: string | null
	lastError: string | null
}

type StateListener = (snapshot: BridgeStateSnapshot) => void
type WebSocketFactory = (url: string) => WebSocket

const INITIAL_RECONNECT_MS = 1_000
const MAX_RECONNECT_MS = 30_000
const DEFAULT_HEARTBEAT_MS = 10_000
/** Minimum unexpected progress jump (ms) treated as a user seek. */
const SEEK_DETECT_THRESHOLD_MS = 1_500
/** Throttle rapid seek pushes while dragging the progress bar. */
const SEEK_PUSH_THROTTLE_MS = 250
/** Short follow-up check after songchange/onplaypause in case Spicetify.Player.data updates 1 tick late. */
const STATE_RESYNC_DELAY_MS = 100

export function buildSocketUrl(serverUrl: string, apiKey: string): string {
	const url = new URL(serverUrl)
	url.searchParams.set('apiKey', apiKey.trim())
	return url.toString()
}

export class TwirBridgeClient {
	private ws: WebSocket | null = null
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null
	private reconnectDelayMs = INITIAL_RECONNECT_MS
	private shouldReconnect = false
	private unsubscribePlayback: (() => void) | null = null
	private unsubscribeProgress: (() => void) | null = null
	private stateResyncTimer: ReturnType<typeof setTimeout> | null = null
	private lastProgressMs: number | null = null
	private lastProgressAtMs = 0
	private lastProgressPlaying = false
	private lastPushedStateKey: string | null = null
	private lastSeekPushAtMs = 0
	private listeners = new Set<StateListener>()
	private snapshot: BridgeStateSnapshot = {
		state: 'disconnected',
		channelId: null,
		lastError: null,
	}

	constructor(
		private config: BridgeConfig,
		private readonly spotify: SpotifyAdapter,
		private readonly createSocket: WebSocketFactory = (url) => new WebSocket(url)
	) {}

	getState(): BridgeStateSnapshot {
		return { ...this.snapshot }
	}

	getConfig(): BridgeConfig {
		return { ...this.config }
	}

	updateConfig(config: BridgeConfig): void {
		this.config = { ...config }
	}

	subscribe(listener: StateListener): () => void {
		this.listeners.add(listener)
		listener(this.getState())
		return () => {
			this.listeners.delete(listener)
		}
	}

	connect(): void {
		const apiKey = this.config.apiKey.trim()
		if (!apiKey) {
			this.setState('disconnected', null, 'Channel API key is required')
			return
		}

		this.clearTimers()
		this.closeSocket()
		this.shouldReconnect = true
		this.setState('connecting', null, null)

		let targetUrl: string
		try {
			targetUrl = buildSocketUrl(this.config.serverUrl, apiKey)
		} catch (err) {
			this.shouldReconnect = false
			this.setState('error', null, `Invalid server URL: ${String(err)}`)
			return
		}

		const ws = this.createSocket(targetUrl)
		this.ws = ws

		ws.addEventListener('open', () => {
			if (this.ws !== ws) return
			this.reconnectDelayMs = INITIAL_RECONNECT_MS
			void this.sendHello(ws)
			this.startHeartbeat(DEFAULT_HEARTBEAT_MS)
			this.attachPlaybackListener()
		})

		ws.addEventListener('message', (event) => {
			if (this.ws !== ws) return
			const text = typeof event.data === 'string' ? event.data : ''
			if (!text) return
			void this.handleServerFrame(ws, text)
		})

		ws.addEventListener('close', (event) => {
			if (this.ws !== ws) return
			this.ws = null
			this.stopHeartbeat()
			this.detachPlaybackListener()

			if (!this.shouldReconnect) {
				this.setState('disconnected', null, null)
				return
			}

			// 1008 / 4001 indicate an invalid channel API key; avoid reconnect loops.
			if (event.code === 1008 || event.code === 4001) {
				this.shouldReconnect = false
				this.setState('auth_error', null, 'Invalid Channel API key')
				return
			}

			const reason = event.reason || `Disconnected (code ${event.code})`
			this.setState('error', null, reason)
			this.scheduleReconnect()
		})

		ws.addEventListener('error', () => {
			if (this.ws !== ws) return
			// The browser also fires 'close' after 'error', which handles reconnects.
			if (this.snapshot.state === 'connecting') {
				this.setState('error', null, 'Failed to connect (check API key and server URL)')
			}
		})
	}

	disconnect(): void {
		this.shouldReconnect = false
		this.clearTimers()
		this.detachPlaybackListener()
		this.closeSocket()
		this.setState('disconnected', null, null)
	}

	private async sendHello(ws: WebSocket): Promise<void> {
		const [spotifyUserName, playback] = await Promise.all([
			this.spotify.getUserName(),
			this.spotify.playback(this.config.deviceName).catch(() => null),
		])
		if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return
		this.recordProgressBaseline(playback)
		this.sendFrame(ws, {
			type: 'hello',
			clientVersion: EXTENSION_VERSION,
			deviceName: this.config.deviceName,
			...(spotifyUserName ? { spotifyUserName } : {}),
			playback,
		})
	}

	private async handleServerFrame(ws: WebSocket, raw: string): Promise<void> {
		let frame: ServerFrame
		try {
			frame = JSON.parse(raw) as ServerFrame
		} catch {
			return
		}

		switch (frame.type) {
			case 'welcome':
				this.setState('connected', frame.channelId, null)
				if (frame.heartbeatIntervalMs > 0) {
					this.startHeartbeat(frame.heartbeatIntervalMs)
				}
				return
			case 'pong':
				return
			case 'error':
				this.setState('error', this.snapshot.channelId, frame.message)
				return
			case 'command':
				await this.handleCommand(ws, frame.id, frame)
				return
		}
	}

	private async handleCommand(ws: WebSocket, id: string, command: BridgeCommand): Promise<void> {
		try {
			const data = await this.executeCommand(command)
			this.sendFrame(ws, { type: 'result', id, ok: true, data })
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err)
			this.sendFrame(ws, { type: 'result', id, ok: false, error: message })
		}
	}

	private async executeCommand(command: BridgeCommand): Promise<unknown> {
		switch (command.action) {
			case 'searchTracks':
				return await this.spotify.searchTracks(command.query, command.limit)
			case 'trackById':
				return await this.spotify.trackById(command.trackId)
			case 'addToQueue':
				await this.spotify.addToQueue(command.trackUri)
				if (this.config.notifications) {
					this.spotify.notify('Twir: track added to queue')
				}
				return null
			case 'removeFromQueue':
				await this.spotify.removeFromQueue(command.trackUri)
				return null
			case 'skipNext':
				await this.spotify.skipNext()
				return null
			case 'pause':
				await this.spotify.pause()
				return null
			case 'resume':
				await this.spotify.resume()
				return null
			case 'playback':
				return await this.spotify.playback(this.config.deviceName)
			case 'queue':
				return await this.spotify.queue()
		}
	}

	private sendFrame(ws: WebSocket, frame: ClientFrame): void {
		if (ws.readyState !== WebSocket.OPEN) return
		ws.send(JSON.stringify(frame))
	}

	private startHeartbeat(intervalMs: number): void {
		this.stopHeartbeat()
		this.heartbeatTimer = setInterval(() => {
			if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
			void this.sendHeartbeat(this.ws)
		}, intervalMs)
	}

	private async sendHeartbeat(ws: WebSocket): Promise<void> {
		const playback = await this.spotify.playback(this.config.deviceName).catch(() => null)
		if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return
		this.recordProgressBaseline(playback)
		this.sendFrame(ws, { type: 'heartbeat', playback })
	}

	private async pushStateChanged(ws: WebSocket): Promise<void> {
		const playback = await this.spotify.playback(this.config.deviceName).catch(() => null)
		if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return
		this.recordProgressBaseline(playback)
		this.sendFrame(ws, { type: 'stateChanged', playback })
	}

	private recordProgressBaseline(
		playback: { item?: { uri?: string } | null; isPlaying: boolean; progressMs: number } | null
	): void {
		this.lastProgressPlaying = Boolean(playback?.isPlaying)
		this.lastProgressMs = playback ? playback.progressMs : null
		this.lastProgressAtMs = Date.now()
		this.lastPushedStateKey = playback?.item?.uri
			? `${playback.item.uri}|${playback.isPlaying ? '1' : '0'}`
			: null
	}

	private stopHeartbeat(): void {
		if (this.heartbeatTimer !== null) {
			clearInterval(this.heartbeatTimer)
			this.heartbeatTimer = null
		}
	}

	private scheduleReconnect(): void {
		if (this.reconnectTimer !== null) return
		const delay = this.reconnectDelayMs
		this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS)
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null
			if (this.shouldReconnect) {
				this.connect()
			}
		}, delay)
	}

	private clearTimers(): void {
		this.stopHeartbeat()
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = null
		}
		if (this.stateResyncTimer !== null) {
			clearTimeout(this.stateResyncTimer)
			this.stateResyncTimer = null
		}
	}

	private closeSocket(): void {
		if (!this.ws) return
		const socket = this.ws
		this.ws = null
		try {
			socket.close(1000, 'Client disconnected')
		} catch {
			// Ignore close errors on already-closing sockets.
		}
	}

	private attachPlaybackListener(): void {
		this.detachPlaybackListener()
		this.unsubscribePlayback = this.spotify.subscribePlaybackChanges(() => {
			if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
			const ws = this.ws
			void this.pushStateChanged(ws)
			if (this.stateResyncTimer !== null) {
				clearTimeout(this.stateResyncTimer)
			}
			// Spicetify.Player.data occasionally lags one tick behind songchange on rapid next/prev.
			this.stateResyncTimer = setTimeout(() => {
				this.stateResyncTimer = null
				if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return
				const currentKey = this.spotify.currentStateKey()
				if (currentKey !== this.lastPushedStateKey) {
					void this.pushStateChanged(ws)
				}
			}, STATE_RESYNC_DELAY_MS)
		})
		this.unsubscribeProgress = this.spotify.subscribeProgress((progressMs) => {
			if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
			const currentKey = this.spotify.currentStateKey()
			if (currentKey !== this.lastPushedStateKey) {
				void this.pushStateChanged(this.ws)
				return
			}
			const now = Date.now()
			if (this.lastProgressMs === null) {
				this.lastProgressMs = progressMs
				this.lastProgressAtMs = now
				return
			}
			const elapsed = this.lastProgressPlaying ? Math.max(0, now - this.lastProgressAtMs) : 0
			const expected = this.lastProgressMs + elapsed
			const drift = Math.abs(progressMs - expected)

			this.lastProgressMs = progressMs
			this.lastProgressAtMs = now

			if (drift >= SEEK_DETECT_THRESHOLD_MS && now - this.lastSeekPushAtMs >= SEEK_PUSH_THROTTLE_MS) {
				this.lastSeekPushAtMs = now
				void this.pushStateChanged(this.ws)
			}
		})
	}

	private detachPlaybackListener(): void {
		this.unsubscribePlayback?.()
		this.unsubscribePlayback = null
		this.unsubscribeProgress?.()
		this.unsubscribeProgress = null
		if (this.stateResyncTimer !== null) {
			clearTimeout(this.stateResyncTimer)
			this.stateResyncTimer = null
		}
		this.lastProgressMs = null
		this.lastProgressPlaying = false
		this.lastPushedStateKey = null
	}

	private setState(
		state: BridgeConnectionState,
		channelId: string | null,
		lastError: string | null
	): void {
		this.snapshot = { state, channelId, lastError }
		for (const listener of this.listeners) {
			listener(this.getState())
		}
	}
}
