import type { BridgeStateSnapshot, TwirBridgeClient } from './client.ts'
import { DEFAULT_DEVICE_NAME, DEFAULT_SERVER_URL, EXTENSION_VERSION } from './protocol.ts'
import type { SpicetifyGlobal } from './spotify.ts'
import { saveConfig } from './storage.ts'

const BRIDGE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`

function formatStatus(snapshot: BridgeStateSnapshot): { text: string; color: string } {
	switch (snapshot.state) {
		case 'connected':
			return { text: 'Connected to Twir', color: '#1db954' }
		case 'connecting':
			return { text: 'Connecting...', color: '#f59e0b' }
		case 'auth_error':
			return { text: 'Invalid Channel API Key', color: '#ef4444' }
		case 'error':
			return { text: snapshot.lastError ?? 'Connection error (retrying...)', color: '#ef4444' }
		default:
			return { text: 'Disconnected', color: '#9ca3af' }
	}
}

function renderModalContent(client: TwirBridgeClient, sp: SpicetifyGlobal): HTMLElement {
	const root = document.createElement('div')
	root.style.cssText = 'display:flex;flex-direction:column;gap:14px;padding:4px 0;color:var(--spice-text);font-size:14px;'

	const statusBox = document.createElement('div')
	statusBox.style.cssText =
		'display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:8px;background:rgba(255,255,255,0.06);'
	const statusDot = document.createElement('span')
	statusDot.style.cssText = 'width:10px;height:10px;border-radius:999px;flex-shrink:0;'
	const statusText = document.createElement('span')
	statusText.style.cssText = 'font-weight:600;font-size:13px;'
	statusBox.append(statusDot, statusText)
	root.appendChild(statusBox)

	const config = client.getConfig()

	const makeField = (labelText: string, value: string, type: string, placeholder: string) => {
		const wrapper = document.createElement('label')
		wrapper.style.cssText = 'display:flex;flex-direction:column;gap:6px;'
		const label = document.createElement('span')
		label.textContent = labelText
		label.style.cssText = 'font-size:12px;font-weight:600;opacity:0.85;'
		const input = document.createElement('input')
		input.type = type
		input.value = value
		input.placeholder = placeholder
		input.style.cssText =
			'width:100%;box-sizing:border-box;padding:8px 10px;border-radius:6px;border:1px solid rgba(255,255,255,0.16);background:rgba(0,0,0,0.28);color:var(--spice-text);font-size:13px;'
		wrapper.append(label, input)
		return { wrapper, input }
	}

	const apiKeyField = makeField(
		'Twir Channel API Key (Dashboard → Integrations → Spotify)',
		config.apiKey,
		'password',
		'Paste your Channel API Key'
	)
	const deviceField = makeField(
		'Device Display Name',
		config.deviceName,
		'text',
		DEFAULT_DEVICE_NAME
	)
	const serverField = makeField(
		'Twir Bridge WebSocket URL',
		config.serverUrl,
		'text',
		DEFAULT_SERVER_URL
	)

	const notifRow = document.createElement('label')
	notifRow.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;'
	const notifCheckbox = document.createElement('input')
	notifCheckbox.type = 'checkbox'
	notifCheckbox.checked = config.notifications
	const notifLabel = document.createElement('span')
	notifLabel.textContent = 'Show Spotify notification when a song is queued'
	notifRow.append(notifCheckbox, notifLabel)

	const buttonsRow = document.createElement('div')
	buttonsRow.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:4px;'

	const makeButton = (text: string, primary: boolean) => {
		const btn = document.createElement('button')
		btn.type = 'button'
		btn.textContent = text
		btn.style.cssText = primary
			? 'padding:8px 16px;border-radius:999px;border:none;cursor:pointer;font-weight:700;font-size:13px;background:#1db954;color:#000;'
			: 'padding:8px 14px;border-radius:999px;border:1px solid rgba(255,255,255,0.2);cursor:pointer;font-weight:600;font-size:13px;background:transparent;color:var(--spice-text);'
		return btn
	}

	const disconnectBtn = makeButton('Disconnect', false)
	const connectBtn = makeButton('Save & Connect', true)
	buttonsRow.append(disconnectBtn, connectBtn)

	const footer = document.createElement('div')
	footer.style.cssText = 'font-size:11px;opacity:0.6;display:flex;justify-content:space-between;'
	footer.textContent = `Twir Spotify Bridge v${EXTENSION_VERSION}`

	root.append(
		apiKeyField.wrapper,
		deviceField.wrapper,
		serverField.wrapper,
		notifRow,
		buttonsRow,
		footer
	)

	const syncStatus = (snapshot: BridgeStateSnapshot) => {
		const { text, color } = formatStatus(snapshot)
		statusDot.style.background = color
		statusText.textContent = text
		disconnectBtn.disabled = snapshot.state === 'disconnected'
		disconnectBtn.style.opacity = disconnectBtn.disabled ? '0.45' : '1'
	}

	const unsubscribe = client.subscribe(syncStatus)

	connectBtn.addEventListener('click', () => {
		const nextConfig = {
			apiKey: apiKeyField.input.value.trim(),
			deviceName: deviceField.input.value.trim() || DEFAULT_DEVICE_NAME,
			serverUrl: serverField.input.value.trim() || DEFAULT_SERVER_URL,
			notifications: notifCheckbox.checked,
		}
		saveConfig(nextConfig)
		client.updateConfig(nextConfig)
		client.connect()
		sp.showNotification?.('Twir Bridge settings saved')
	})

	disconnectBtn.addEventListener('click', () => {
		client.disconnect()
		sp.showNotification?.('Disconnected from Twir Bridge')
	})

	// Clean up status subscription when PopupModal removes the content node.
	const observer = new MutationObserver(() => {
		if (!root.isConnected) {
			unsubscribe()
			observer.disconnect()
		}
	})
	observer.observe(document.body, { childList: true, subtree: true })

	return root
}

export function registerMenu(client: TwirBridgeClient, sp: SpicetifyGlobal): void {
	if (!sp.Menu?.Item || !sp.PopupModal?.display) return

	const item = new sp.Menu.Item(
		'Twir Spotify Bridge',
		false,
		() => {
			sp.PopupModal?.display({
				title: 'Twir Spotify Bridge',
				content: renderModalContent(client, sp),
				isLarge: false,
			})
		},
		BRIDGE_ICON
	)
	item.register()

	client.subscribe((snapshot) => {
		item.setState?.(snapshot.state === 'connected')
	})
}
