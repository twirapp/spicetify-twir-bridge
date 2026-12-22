export const EXTENSION_VERSION = '1.1.0'
export const DEFAULT_SERVER_URL = 'wss://twir.app/socket/spotify-bridge'
export const DEFAULT_DEVICE_NAME = 'Spicetify Desktop'

export interface BridgeTrack {
	id: string
	uri: string
	name: string
	artistName: string
	albumName: string
	durationMs: number
	imageUrl: string
	kind: string
}

export interface BridgePlayback {
	currentlyPlayingType: string
	item: BridgeTrack | null
	isPlaying: boolean
	progressMs: number
	deviceName?: string
}

export type BridgeCommand =
	| { action: 'searchTracks'; query: string; limit: number }
	| { action: 'trackById'; trackId: string }
	| { action: 'addToQueue'; trackUri: string }
	| { action: 'removeFromQueue'; trackUri: string }
	| { action: 'skipNext' }
	| { action: 'pause' }
	| { action: 'resume' }
	| { action: 'playback' }
	| { action: 'queue' }

export type ServerFrame =
	| { type: 'welcome'; channelId: string; heartbeatIntervalMs: number }
	| { type: 'pong' }
	| ({ type: 'command'; id: string } & BridgeCommand)
	| { type: 'error'; message: string }

export type ClientFrame =
	| {
			type: 'hello'
			clientVersion: string
			deviceName: string
			spotifyUserName?: string
			playback?: BridgePlayback | null
	  }
	| { type: 'heartbeat'; playback?: BridgePlayback | null }
	| { type: 'result'; id: string; ok: true; data: unknown }
	| { type: 'result'; id: string; ok: false; error: string }
	| { type: 'stateChanged'; playback: BridgePlayback | null }
