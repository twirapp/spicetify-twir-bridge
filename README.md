# Twir Spotify Bridge (Spicetify Extension)

Connects your local **Spotify Desktop** client directly to [Twir](https://twir.app) for **Spotify Song Requests** — works on **both Free and Premium** Spotify accounts without Spotify Web API `PREMIUM_REQUIRED` errors.

## Features

- **No Spotify Premium required:** queues and controls playback directly through the local Spotify Desktop client via Spicetify.
- **Real-time Now Playing & `!song` sync:** streams track switches, play/pause, and timeline seeks instantly to Twir's Now Playing overlay and chat commands without polling delays.
- **Real queue removal:** cancelling a queued song removes it directly from your Spotify queue instead of waiting to skip it when it starts playing.
- **Zero Web API rate limits:** track lookups use Spotify's desktop GraphQL client with automatic fallback.
- **Live dashboard status:** Twir Dashboard shows when your Spicetify Bridge is connected.
- **Simple setup:** paste your Twir Channel API Key once inside Spotify.

## Installation

### Option 1: Spicetify Marketplace (Recommended)

1. Install [Spicetify](https://spicetify.app/docs/getting-started) and **Spicetify Marketplace**.
2. Open **Spotify → Marketplace → Extensions**.
3. Search for **Twir Spotify Bridge** and click **Install**.

### Option 2: Manual Installation

#### Windows (PowerShell)

```powershell
$extDir = "$env:APPDATA\spicetify\Extensions"
New-Item -ItemType Directory -Force -Path $extDir | Out-Null
Invoke-WebRequest -Uri "https://raw.githubusercontent.com/twirapp/spicetify-twir-bridge/marketplace/twir-bridge.js" -OutFile "$extDir\twir-bridge.js"
spicetify config extensions twir-bridge.js
spicetify apply
```

#### Linux / macOS

```bash
EXT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/spicetify/Extensions"
mkdir -p "$EXT_DIR"
curl -fsSL "https://raw.githubusercontent.com/twirapp/spicetify-twir-bridge/marketplace/twir-bridge.js" -o "$EXT_DIR/twir-bridge.js"
spicetify config extensions twir-bridge.js
spicetify apply
```

## Setup

1. Open [Twir Dashboard](https://twir.app/dashboard/integrations) → **Integrations** → **Spotify** → **Spicetify Desktop Bridge**.
2. Copy your **Channel API Key**.
3. In Spotify Desktop, click your profile avatar (top-right menu) → **Twir Spotify Bridge**.
4. Paste your **Channel API Key** and click **Save & Connect**.
5. Switch **Song Requests** mode in Twir Dashboard to **Spotify** — you're ready!

## Development

```bash
bun install
bun test
bun run typecheck
bun run build
```

## License

MIT
