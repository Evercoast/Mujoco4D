# Hosting

The downloaded ZIP is ready to serve with any static HTTP server. Its browser libraries and decoder workers are local. Run `python3 scripts/serve.py` from the extracted directory; it serves on 127.0.0.1:4173 (`--port`, `--bind`) and, unlike `python3 -m http.server`, answers byte-range requests, so ECZ captures can be served locally alongside the apps.

ECZ URLs must permit browser CORS access and byte-range requests. Local ECZ files chosen or dropped in the apps are read in the browser and need neither. Serve JavaScript as `text/javascript`, WASM as `application/wasm` and SVG as `image/svg+xml`. Keep the directory layout intact. No upload service, account or hosted backend is part of the integration.

For source builds, `npm run prepare:vendor` in `browser/` copies the pinned `@evercoast/three` WebSDK and the matching `@evercoast/workers` decoder workers from npm into `browser/vendor/`. The two packages must be the same version, 2.6.0 or later, for the snapshot API and its `gaussian_snapshot` worker. The ZIP's browser apps and the importer's ephemeral local server use the bundled workers.
