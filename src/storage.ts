import { DEFAULT_DEVICE_NAME, DEFAULT_SERVER_URL } from './protocol.ts'

const PREFIX = 'twir-spotify-bridge:'

export interface BridgeConfig {
	apiKey: string
	serverUrl: string
	deviceName: string
	notifications: boolean
}

export interface StorageLike {
	getItem(key: string): string | null
	setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
	if (typeof globalThis.localStorage !== 'undefined') {
		return globalThis.localStorage
	}
	return null
}

export function loadConfig(storage: StorageLike | null = defaultStorage()): BridgeConfig {
	const rawNotifications = storage?.getItem(`${PREFIX}notifications`)
	return {
		apiKey: storage?.getItem(`${PREFIX}apiKey`)?.trim() ?? '',
		serverUrl: storage?.getItem(`${PREFIX}serverUrl`)?.trim() || DEFAULT_SERVER_URL,
		deviceName: storage?.getItem(`${PREFIX}deviceName`)?.trim() || DEFAULT_DEVICE_NAME,
		notifications: rawNotifications === null || rawNotifications === undefined ? true : rawNotifications === 'true',
	}
}

export function saveConfig(
	config: BridgeConfig,
	storage: StorageLike | null = defaultStorage()
): void {
	if (!storage) return
	storage.setItem(`${PREFIX}apiKey`, config.apiKey.trim())
	storage.setItem(`${PREFIX}serverUrl`, config.serverUrl.trim() || DEFAULT_SERVER_URL)
	storage.setItem(`${PREFIX}deviceName`, config.deviceName.trim() || DEFAULT_DEVICE_NAME)
	storage.setItem(`${PREFIX}notifications`, String(config.notifications))
}
