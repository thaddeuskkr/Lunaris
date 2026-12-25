.PHONY: build frontend test browser
frontend:
	cd web && npm ci && npm run build

build: frontend
	CGO_ENABLED=0 go build -trimpath -o lunaris .

test: build
	go vet ./...
	go test ./...

browser: build
	cd web && npm test
