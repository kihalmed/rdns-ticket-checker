# rDNS Checker

## Setup

1. Run `npm install`.
2. Run `start.bat`.
3. Open http://localhost:3000.

## Usage

1. Choose All, Resolved, or Unresolved RDNS tickets.
2. Click **Open in Chrome**.
3. Log in to iTryio in the opened Chrome window.
4. Return to the app and click **Extract open tickets**.
5. Click **Check rDNS**.

## Project structure

- `server.js` - Node.js server and Playwright integration
- `public/` - Browser application files
- `node-v22.14.0-win-x64/` - Bundled Windows Node.js runtime
- `package.json` and `package-lock.json` - Node.js dependencies
- `start.bat` - Windows launcher

Generated folders such as `node_modules/`, `.browser-profile/`, and `.chrome-profile/` are excluded. Do not commit browser profiles because they may contain login session data.
