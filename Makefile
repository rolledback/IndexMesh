.PHONY: dev web test test-browser

dev: web
	cd backend && go run ./cmd/indexmesh -config ../config -static ../frontend $(ARGS)

frontend/node_modules/.package-lock.json: frontend/package.json frontend/package-lock.json
	npm --prefix frontend ci

web: frontend/node_modules/.package-lock.json
	npm --prefix frontend run build

test:
	npm --prefix e2e test -- $(ARGS)

test-browser: web
	npm --prefix e2e run test:browser -- $(ARGS)
