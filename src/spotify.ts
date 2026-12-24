import type { BridgePlayback, BridgeTrack } from './protocol.ts'

// Fallback persisted query definitions matching Spicetify's internal Spotify GraphQL queries.
const SEARCH_TRACKS_DEF = {
	name: 'searchTracks',
	operation: 'query',
	sha256Hash: 'bc1ca2fcd0ba1013a0fc88e6cc4f190af501851e3dafd3e1ef85840297694428',
	value: null,
}

const GET_TRACK_DEF = {
	name: 'getTrack',
	operation: 'query',
	sha256Hash: '612585ae06ba435ad26369870deaae23b5c8800a256cd8a57e08eddc25a37294',
	value: null,
}

export interface SpicetifyGlobal {
	addToQueue?: (tracks: Array<{ uri: string }>) => Promise<void>
	removeFromQueue?: (tracks: Array<{ uri: string }>) => Promise<void>
	showNotification?: (message: string, isError?: boolean, msTimeout?: number) => void
	Player?: {
		data?: {
			item?: Record<string, any> | null
			isPaused?: boolean
			isBuffering?: boolean
		} | null
		next?: () => void
		pause?: () => void
		play?: () => void
		getProgress?: () => number
		addEventListener?: (event: string, cb: () => void) => void
		removeEventListener?: (event: string, cb: () => void) => void
	}
	Platform?: {
		PlayerAPI?: {
			_state?: {
				item?: Record<string, any> | null
				isPaused?: boolean
			} | null
			_events?: {
				addListener?: (event: string, cb: () => void) => void
				removeListener?: (event: string, cb: () => void) => void
			}
			addToQueue?: (tracks: Array<{ uri: string }>) => Promise<void>
			removeFromQueue?: (tracks: Array<{ uri: string }>) => Promise<void>
			getQueue?: () => Promise<{
				current?: Record<string, any> | null
				queued?: Array<Record<string, any>>
				nextUp?: Array<Record<string, any>>
			}>
			skipToNext?: () => Promise<void>
			pause?: () => Promise<void>
			resume?: () => Promise<void>
		}
		UserAPI?: {
			getUser?: () => Promise<{ displayName?: string; username?: string } | null>
		}
	}
	GraphQL?: {
		Definitions?: Record<string, unknown>
		Request?: (def: unknown, variables: Record<string, unknown>) => Promise<any>
	}
	CosmosAsync?: {
		get: (url: string) => Promise<any>
	}
	Menu?: {
		Item: new (
			name: string,
			isEnabled: boolean,
			onClick: (item: any) => void,
			icon?: string
		) => {
			register(): void
			deregister?: () => void
			setName?: (name: string) => void
			setState?: (state: boolean) => void
		}
	}
	PopupModal?: {
		display: (opts: { title: string; content: HTMLElement | string; isLarge?: boolean }) => void
		hide: () => void
	}
}

export interface SpotifyAdapter {
	searchTracks(query: string, limit: number): Promise<BridgeTrack[]>
	trackById(trackId: string): Promise<BridgeTrack | null>
	addToQueue(trackUri: string): Promise<void>
	removeFromQueue(trackUri: string): Promise<void>
	skipNext(): Promise<void>
	pause(): Promise<void>
	resume(): Promise<void>
	playback(deviceName: string): Promise<BridgePlayback | null>
	currentStateKey(): string | null
	queue(): Promise<BridgeTrack[]>
	getUserName(): Promise<string | undefined>
	notify(message: string, isError?: boolean): void
	subscribePlaybackChanges(listener: () => void): () => void
	subscribeProgress(listener: (progressMs: number) => void): () => void
}

function trackIdFromUri(uri: string): string {
	const parts = uri.split(':')
	return parts[parts.length - 1] ?? ''
}

function mapGraphQLTrack(data: any): BridgeTrack | null {
	if (!data || typeof data.uri !== 'string' || !data.uri) return null
	const artistsList: any[] =
		data.artists?.items ??
		[...(data.firstArtist?.items ?? []), ...(data.otherArtists?.items ?? [])]
	const artistName = artistsList
		.map((a) => a?.profile?.name ?? a?.name ?? '')
		.filter(Boolean)
		.join(', ')
	const albumName = data.albumOfTrack?.name ?? data.album?.name ?? ''
	const imageUrl =
		data.albumOfTrack?.coverArt?.sources?.[0]?.url ??
		data.album?.images?.[0]?.url ??
		''
	const durationMs = Number(
		data.duration?.totalMilliseconds ?? data.duration_ms ?? data.duration ?? 0
	)
	return {
		id: typeof data.id === 'string' && data.id ? data.id : trackIdFromUri(data.uri),
		uri: data.uri,
		name: String(data.name ?? ''),
		artistName,
		albumName,
		durationMs: Number.isFinite(durationMs) ? Math.round(durationMs) : 0,
		imageUrl,
		kind: 'track',
	}
}

function mapWebApiTrack(item: any): BridgeTrack | null {
	if (!item || typeof item.uri !== 'string' || !item.uri) return null
	const artists = Array.isArray(item.artists)
		? item.artists.map((a: any) => a?.name ?? '').filter(Boolean).join(', ')
		: ''
	return {
		id: typeof item.id === 'string' && item.id ? item.id : trackIdFromUri(item.uri),
		uri: item.uri,
		name: String(item.name ?? ''),
		artistName: artists,
		albumName: String(item.album?.name ?? ''),
		durationMs: Number(item.duration_ms ?? 0) || 0,
		imageUrl: String(item.album?.images?.[0]?.url ?? ''),
		kind: String(item.type ?? 'track'),
	}
}

function mapPlayerItem(item: any): BridgeTrack | null {
	if (!item || typeof item.uri !== 'string' || !item.uri) return null
	const metadata = item.metadata ?? {}
	const artists = Array.isArray(item.artists)
		? item.artists.map((a: any) => a?.name ?? '').filter(Boolean).join(', ')
		: String(metadata.artist_name ?? '')
	const durationMs = Number(
		item.duration?.milliseconds ?? item.duration ?? metadata.duration ?? 0
	)
	const rawImage =
		item.images?.[0]?.url ??
		item.album?.images?.[0]?.url ??
		metadata.image_xlarge_url ??
		metadata.image_url ??
		''
	const imageUrl =
		typeof rawImage === 'string' && rawImage.startsWith('spotify:image:')
			? `https://i.scdn.co/image/${rawImage.slice('spotify:image:'.length)}`
			: String(rawImage ?? '')

	return {
		id: trackIdFromUri(item.uri),
		uri: item.uri,
		name: String(item.name ?? metadata.title ?? ''),
		artistName: artists,
		albumName: String(item.album?.name ?? metadata.album_title ?? ''),
		durationMs: Number.isFinite(durationMs) ? Math.round(durationMs) : 0,
		imageUrl,
		kind: item.uri.startsWith('spotify:episode:') ? 'episode' : 'track',
	}
}

export function createSpicetifyAdapter(getSpicetify: () => SpicetifyGlobal): SpotifyAdapter {
	return {
		async searchTracks(query: string, limit: number): Promise<BridgeTrack[]> {
			const sp = getSpicetify()
			const safeLimit = Math.max(1, Math.min(limit || 5, 20))

			// Prefer Spotify's internal GraphQL endpoint to avoid Web API 429 rate limits.
			if (sp.GraphQL?.Request) {
				try {
					const def = sp.GraphQL.Definitions?.searchTracks ?? SEARCH_TRACKS_DEF
					const res = await sp.GraphQL.Request(def, {
						searchTerm: query,
						limit: safeLimit,
						offset: 0,
						numberOfTopResults: safeLimit,
						includeAudiobooks: false,
						includeAuthors: false,
						includePreReleases: false,
					})
					const items: any[] = res?.data?.searchV2?.tracksV2?.items ?? []
					const tracks = items
						.map((entry) => mapGraphQLTrack(entry?.item?.data ?? entry?.item ?? entry))
						.filter((t): t is BridgeTrack => t !== null)
					if (tracks.length > 0) return tracks.slice(0, safeLimit)
				} catch {
					// Fall through to CosmosAsync Web API lookup.
				}
			}

			if (sp.CosmosAsync?.get) {
				const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=${safeLimit}`
				const res = await sp.CosmosAsync.get(url)
				const items: any[] = res?.tracks?.items ?? []
				return items
					.map(mapWebApiTrack)
					.filter((t): t is BridgeTrack => t !== null)
					.slice(0, safeLimit)
			}

			throw new Error('Spicetify search API is unavailable')
		},

		async trackById(trackId: string): Promise<BridgeTrack | null> {
			const sp = getSpicetify()
			const cleanId = trackId.trim()
			if (!cleanId) return null
			const uri = cleanId.startsWith('spotify:track:') ? cleanId : `spotify:track:${cleanId}`

			if (sp.GraphQL?.Request) {
				try {
					const def = sp.GraphQL.Definitions?.getTrack ?? GET_TRACK_DEF
					const res = await sp.GraphQL.Request(def, { uri })
					const mapped = mapGraphQLTrack(res?.data?.trackUnion)
					if (mapped) return mapped
				} catch {
					// Fall through to CosmosAsync.
				}
			}

			if (sp.CosmosAsync?.get) {
				const bareId = trackIdFromUri(uri)
				const res = await sp.CosmosAsync.get(
					`https://api.spotify.com/v1/tracks/${encodeURIComponent(bareId)}`
				)
				return mapWebApiTrack(res)
			}

			throw new Error('Spicetify track lookup API is unavailable')
		},

		async addToQueue(trackUri: string): Promise<void> {
			const sp = getSpicetify()
			if (sp.addToQueue) {
				await sp.addToQueue([{ uri: trackUri }])
				return
			}
			if (sp.Platform?.PlayerAPI?.addToQueue) {
				await sp.Platform.PlayerAPI.addToQueue([{ uri: trackUri }])
				return
			}
			throw new Error('Spicetify addToQueue API is unavailable')
		},

		async removeFromQueue(trackUri: string): Promise<void> {
			const sp = getSpicetify()
			if (sp.removeFromQueue) {
				await sp.removeFromQueue([{ uri: trackUri }])
				return
			}
			if (sp.Platform?.PlayerAPI?.removeFromQueue) {
				await sp.Platform.PlayerAPI.removeFromQueue([{ uri: trackUri }])
				return
			}
			throw new Error('Spicetify removeFromQueue API is unavailable')
		},

		async skipNext(): Promise<void> {
			const sp = getSpicetify()
			if (sp.Platform?.PlayerAPI?.skipToNext) {
				await sp.Platform.PlayerAPI.skipToNext()
				return
			}
			if (sp.Player?.next) {
				sp.Player.next()
				return
			}
			throw new Error('Spicetify skip API is unavailable')
		},

		async pause(): Promise<void> {
			const sp = getSpicetify()
			if (sp.Platform?.PlayerAPI?.pause) {
				await sp.Platform.PlayerAPI.pause()
				return
			}
			if (sp.Player?.pause) {
				sp.Player.pause()
				return
			}
			throw new Error('Spicetify pause API is unavailable')
		},

		async resume(): Promise<void> {
			const sp = getSpicetify()
			if (sp.Platform?.PlayerAPI?.resume) {
				await sp.Platform.PlayerAPI.resume()
				return
			}
			if (sp.Player?.play) {
				sp.Player.play()
				return
			}
			throw new Error('Spicetify resume API is unavailable')
		},

		async playback(deviceName: string): Promise<BridgePlayback | null> {
			const sp = getSpicetify()
			const data = sp.Player?.data?.item ? sp.Player.data : (sp.Platform?.PlayerAPI?._state ?? sp.Player?.data)
			if (!data || !data.item) return null
			const itemUri = String(data.item.uri ?? '')
			const isAd = itemUri.startsWith('spotify:ad:') || data.item.type === 'ad'
			const item = isAd ? null : mapPlayerItem(data.item)
			const progressMs = Math.max(0, Math.round(sp.Player?.getProgress?.() ?? 0))
			return {
				currentlyPlayingType: isAd ? 'ad' : (item?.kind ?? 'unknown'),
				item,
				isPlaying: !data.isPaused,
				progressMs,
				deviceName,
			}
		},

		currentStateKey(): string | null {
			const sp = getSpicetify()
			const data = sp.Player?.data?.item ? sp.Player.data : (sp.Platform?.PlayerAPI?._state ?? sp.Player?.data)
			if (!data || !data.item) return null
			const uri = String(data.item.uri ?? '')
			return `${uri}|${data.isPaused ? '0' : '1'}`
		},

		async queue(): Promise<BridgeTrack[]> {
			const sp = getSpicetify()
			const getQueue = sp.Platform?.PlayerAPI?.getQueue
			if (!getQueue) return []
			const res = await getQueue()
			const rawList = res?.queued ?? res?.nextUp ?? []
			return rawList
				.map(mapPlayerItem)
				.filter((t): t is BridgeTrack => t !== null)
		},

		async getUserName(): Promise<string | undefined> {
			try {
				const user = await getSpicetify().Platform?.UserAPI?.getUser?.()
				const name = user?.displayName?.trim() || user?.username?.trim()
				return name || undefined
			} catch {
				return undefined
			}
		},

		notify(message: string, isError = false): void {
			getSpicetify().showNotification?.(message, isError)
		},

		subscribePlaybackChanges(listener: () => void): () => void {
			const sp = getSpicetify()
			sp.Player?.addEventListener?.('songchange', listener)
			sp.Player?.addEventListener?.('onplaypause', listener)
			sp.Platform?.PlayerAPI?._events?.addListener?.('update', listener)
			return () => {
				sp.Player?.removeEventListener?.('songchange', listener)
				sp.Player?.removeEventListener?.('onplaypause', listener)
				sp.Platform?.PlayerAPI?._events?.removeListener?.('update', listener)
			}
		},

		subscribeProgress(listener: (progressMs: number) => void): () => void {
			const sp = getSpicetify()
			const handler = (event?: { data?: number }) => {
				const raw = typeof event?.data === 'number' ? event.data : sp.Player?.getProgress?.()
				if (typeof raw === 'number' && Number.isFinite(raw)) {
					listener(Math.max(0, Math.round(raw)))
				}
			}
			sp.Player?.addEventListener?.('onprogress', handler as () => void)
			return () => {
				sp.Player?.removeEventListener?.('onprogress', handler as () => void)
			}
		},
	}
}
