# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## About This Project

Grain Bites is a web implementation of the 2-player postcard dice-dueling game by Ian Howard. It's a single-page app: play a heuristic computer opponent in the browser, or invite a friend by link (a small Node WebSocket server in `server/` holds the real game and rolls the dice).

## Tech Stack

- Language: TypeScript
- Framework / runtime: Vite (vanilla, no UI framework)
- Other key deps: Vitest for unit tests; `ws` + esbuild for the game server

## Project Structure

```
/
├── src/
│   ├── game/       # Framework-free game engine + AI, fully unit-tested
│   │   ├── types.ts
│   │   ├── rules.ts
│   │   ├── engine.ts     # GameEngine state machine
│   │   ├── ai.ts         # Computer opponent heuristics
│   │   └── aiDriver.ts   # Drives the AI's turns against the engine
│   ├── game/actions.ts  # Action type, input validation, applyAction (shared by client and server)
│   ├── main.ts     # DOM rendering + event wiring (menu, vs computer, invite-link games)
│   ├── net.ts / protocol.ts  # WebSocket client + message types
│   └── vendor/geebkit/  # copied by ../geebkit/sync.sh; don't edit here
│   └── style.css
├── server/         # authoritative game server (rooms, persistence, hub reporting)
├── deploy/grain-bites.service
├── index.html
└── grainbites.nginx.conf  # Reference nginx config for the VPS
```

## Build & Run

```bash
# Install dependencies
npm install

# Run dev server
npm run dev

# Build for production
npm run build   # outputs to dist/

# Run tests
npm test
```

## Deploy

- Source: `/home/gee/grain-bites/`
- Runs as `grain-bites.service` (Node on :8792, serves `dist/` + `/ws`; games saved in `/home/gee/grain-bites-data`); nginx proxies `grainbites.geeb.us` to it incl. websocket
- Domain: `grainbites.geeb.us`
- nginx config: `/home/gee/grain-bites/grainbites.nginx.conf` (copy to `/etc/nginx/sites-available/`)
- Deploy with: `git push` then `./deploy.sh grain-bites` from `~/Development` (pull, `npm ci`, build, restart the service)
- No sudo access in Claude sessions — user must run copy/nginx/certbot commands manually
- SSL: `certbot certonly --webroot -w /var/www/html/grainbites -d grainbites.geeb.us` (not `--nginx`)

## Conventions

- Game engine (`src/game/`) stays framework-free and DOM-free so it's unit-testable in isolation from rendering.

## Important Context

- No backend: all game state lives in the browser tab; refreshing resets the game.

- Online games: seat 0 is the "human" team slot, seat 1 the "ai" slot; online logs use `@human`/`@ai` markers that clients replace with names. Dice are rolled on the server only.
