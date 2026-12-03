# Multiplayer server

This server provides quick-match and room-code matchmaking for human 1v1 and 2v2 games.

## Run locally

1. In `server`, install dependencies with `npm.cmd install`.
2. Start the match server with `npm.cmd run dev` (default port `2567`).
3. In a second terminal, start the existing Vite client from `client` with `npm.cmd run dev`.
4. Open the client in two or four browser windows. Choose the same mode and server URL. Use Auto balance for quick match, or share the room code and select teams for a private room.

The health endpoint is `http://localhost:2567/health`. The WebSocket endpoint is `ws://localhost:2567/multiplayer`.

## Deployment

Run this as a persistent Node service with WebSocket upgrades enabled. The browser client can point at a separate public `wss://` address in the Operations menu. Room and player data currently live in memory, so restarting the process ends active matches.

## Current networking boundary

The server owns room membership, team assignment, player movement, shell cooldown/ammo, projectile intersections, and damage. It uses the same graphics-free damage rules as the client. Browsers render the Tigers and projectile visuals. This is an early multiplayer build: there is no account authentication, rating system, reconnect recovery, or hardened anti-cheat, and room state is lost when the server restarts.
