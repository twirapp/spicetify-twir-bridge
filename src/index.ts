import { TwirBridgeClient } from './client.ts'
import { createSpicetifyAdapter, type SpicetifyGlobal } from './spotify.ts'
import { loadConfig } from './storage.ts'
import { registerMenu } from './ui.ts'

declare global {
	// Provided by the Spicetify desktop runtime.
	// eslint-disable-next-line no-var
	var Spicetify: SpicetifyGlobal | undefined
}

async function waitForSpicetify(): Promise<SpicetifyGlobal> {
	while (
		!globalThis.Spicetify?.Player ||
		!globalThis.Spicetify?.Platform ||
		!globalThis.Spicetify?.Menu ||
		!globalThis.Spicetify?.PopupModal
	) {
		await new Promise((resolve) => setTimeout(resolve, 250))
	}
	return globalThis.Spicetify
}

async function main(): Promise<void> {
	const sp = await waitForSpicetify()
	const config = loadConfig()
	const adapter = createSpicetifyAdapter(() => globalThis.Spicetify ?? sp)
	const client = new TwirBridgeClient(config, adapter)

	registerMenu(client, sp)

	if (config.apiKey) {
		client.connect()
	}
}

void main()
