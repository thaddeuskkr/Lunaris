.PHONY: build cli frontend test browser
frontend:
	cd web && npm ci && npm run build

build: frontend
	CGO_ENABLED=0 go build -trimpath -o lunaris .

cli:
	CGO_ENABLED=0 go build -trimpath -o lunarisctl ./cmd/lunarisctl

test: build
	go vet ./...
	go test ./...

browser: build
	cd web && npm test
