# Lunaris

Lunaris is a self-hosted file manager for existing directories. Browse private and shared drives, create public links and resume interrupted uploads from your browser. Your files stay in their original folders.

A single Go binary serves the web interface and [HTTP API](docs/API.md). SQLite stores accounts, permissions and transfer history.

## Quick start

If you have the binary, run `./lunaris` and go to [first sign-in](#first-sign-in). Otherwise, use Docker Compose or build from source in the repository root.

### Docker Compose

```sh
mkdir -p data storage
chmod 700 data
export LUNARIS_UID="$(id -u)" LUNARIS_GID="$(id -g)"
docker compose up -d --build
docker compose logs lunaris
```

The [Compose file](compose.yaml) mounts `./data` at `/app/data` and `./storage` at `/app/storage`.

### Build from source

Requires Go 1.27+, Node.js 24+, npm and Make.

```sh
make build
./lunaris
```

### First sign-in

Open [127.0.0.1:8080](http://127.0.0.1:8080) and enter the one-time setup token from the server logs. Choose local accounts, [OpenID Connect](docs/ADMINISTRATION.md#pocket-id-and-other-openid-connect-providers) or both. Add a shared directory or accept the default `./storage`, then finish setup and sign in.

Keep `./data` and the logs private. Run only one instance per data directory. See the [deployment guide](docs/DEPLOYMENT.md) before enabling remote access or [moving your data](docs/DEPLOYMENT.md#backup-and-restore).

## Documentation

- [Administration](docs/ADMINISTRATION.md) · [Drive rules and recovery](docs/DRIVES.md) · [Sharing](docs/SHARING.md)
- [File browser and transfers](docs/BROWSER.md) · [Organizing files](docs/ORGANIZING.md) · [Archives](docs/EXPORT.md)
- [Photos, music and video](docs/MEDIA.md) · [Text and Markdown](docs/TEXT.md)
- [Command-line client](docs/CLI.md) · [WebDAV and SFTP](docs/PROTOCOLS.md) · [Event hooks](docs/HOOKS.md)
- [Development and testing](docs/VERIFICATION.md) · [Third-party notices](THIRD_PARTY.md)
