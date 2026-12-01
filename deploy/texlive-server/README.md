# Teeex — Self-Hosted TeX Live Package Server (Option C)

This lightweight caching proxy eliminates the runtime dependency on the third-party `texlive2026.texlyre.org` server.

When documents use packages beyond `texlive-basic` (e.g. `\usepackage{tikz}`, `\usepackage{amsmath}`, IEEEtran, acmart), the TeX engine resolves those files on demand. This server caches all requested packages on disk and serves them with full CORS and immutable cache headers.

---

## $0 Production Default vs Optional Self-Hosting

### Default ($0/month, Zero Trial, Built-In): Cloudflare Pages Edge Proxy (`/api/texlive`)
Teeex already ships a same-origin Cloudflare Pages Function at `functions/api/texlive/[[path]].ts`.
When `VITE_TEXLIVE_REMOTE_ENDPOINT` is **left unset** in Cloudflare Pages Environment Variables, Teeex resolves packages automatically via:
1. Static bundled `/packages/*` (`169` essential files, unlimited `$0` CDN),
2. Same-origin `/api/texlive/*` Edge Cache proxy (`100,000` free req/day, no credit card, never expires, zero spin-down), and
3. Direct CORS fallback to `https://texlive2026.texlyre.org`.

No separate Railway/PaaS container is needed. The Node/Docker server in this directory is strictly optional if you want to mirror packages on your own Docker host, VPS, Koyeb, or Render.

### Option 1: Local or VPS Docker
```bash
cd deploy/texlive-server
docker compose up -d
```
Accessible locally at `http://localhost:8080`.

### Option 2: Koyeb Free Tier (No Credit Card, Docker)
1. Deploy `deploy/texlive-server` as a Docker service on Koyeb (free instance; sleeps after 1h idle).
2. Set `VITE_TEXLIVE_REMOTE_ENDPOINT=https://your-app.koyeb.app`.

### Option 3: Render.com Free Tier (No Credit Card, Docker)
1. Go to [render.com](https://render.com) -> **New Web Service** (`deploy/texlive-server`, Docker, Free plan; note free web services spin down after 15m idle).
2. Set `VITE_TEXLIVE_REMOTE_ENDPOINT=https://teeex-texlive.onrender.com`.

---

## Health Check
Verify your server is running:
```bash
curl https://your-server-url/health
# Returns: {"status":"healthy","service":"teeex-texlive-server","upstream":"https://texlive2026.texlyre.org"}
```

---

## Security & Deployment Constraints

The package proxy is hardened with defensive controls to protect host infrastructure and cached assets:
- **Method Whitelist**: Only `GET`, `HEAD`, and `OPTIONS` requests are accepted. All other methods return `405 Method Not Allowed` with an explicit `Allow` header.
- **Path Sanitization & Traversal Prevention**: Raw request URLs have query strings and fragments stripped before analysis. The path is inspected prior to normalisation to reject malformed percent-encodings (`%(?![0-9a-fA-F]{2})`), multi-layer encoded sequences (`%252e%252e`, `%252f`, `%255c`), direct/encoded directory traversals (`..`, `%2e%2e`), backslashes (`\`, `%5c`), NUL bytes (`%00`), and carriage returns/newlines (`\r`, `\n`). Resolved paths must stay strictly within the designated cache directory root, or return `400 Bad Request`.
- **HTTPS Upstream & Redirect Rejection**: The proxy strictly requires an HTTPS upstream URL (`UPSTREAM_URL`) to prevent insecure man-in-the-middle package substitution. Upstream redirects (`301`, `302`, `303`, `307`, `308`) are explicitly rejected with `502 Bad Gateway` to prevent SSRF and redirect hijacking.
- **Payload Limits, Timeouts & Streaming Backpressure**: Imposes a 15-second upstream request timeout and a 64 MiB maximum package size limit (enforced on advertised `Content-Length` and accumulated streaming chunks). Upstream streaming respects client socket backpressure by pausing reads when the downstream buffer is saturated and resuming on `drain`.
- **Client Disconnect & Cancellation**: If a downstream client terminates the connection prematurely (`req.on('close')`), the upstream request is aborted immediately and any in-flight temporary cache files are deleted.
- **Atomic Cache Writes & Resilience**: Cache misses are streamed directly to the client while writing to a uniquely named temporary file. The file is atomically renamed into the cache hierarchy only after a complete, verified write. Disk I/O failures are treated as best-effort so cache write issues do not drop a valid upstream response.
- **Security Headers**: All responses include `X-Content-Type-Options: nosniff` and `X-Cache: HIT` / `X-Cache: MISS` headers.

> [!CAUTION]
> **Deployment Boundary**:
> This service functions as a public package proxy, not an authenticated compilation service.
> - Always run behind an HTTPS-terminating reverse proxy (Cloudflare, Railway, Caddy, or Nginx) in production.
> - Permissive CORS headers (`Access-Control-Allow-Origin: *`) are designed for browser package downloads and do not provide access control or document security.

