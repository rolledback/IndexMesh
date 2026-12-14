.PHONY: dev debug web test test-browser test-gameplay

dev: web
	cd backend && go run ./cmd/indexmesh -config ../config -static ../frontend $(ARGS)

frontend/node_modules/.package-lock.json: frontend/package.json frontend/package-lock.json
	npm --prefix frontend ci

web: frontend/node_modules/.package-lock.json
	npm --prefix frontend run build

debug: frontend/node_modules/.package-lock.json
	npm --prefix frontend run debug
	cd backend && go run -tags adventuredev ./cmd/indexmesh -config ../config -static ../frontend $(ARGS)

test:
	npm --prefix e2e test -- $(ARGS)

test-browser: web
	npm --prefix e2e run test:browser -- $(ARGS)

test-gameplay: web
	npm --prefix e2e run test:gameplay -- $(ARGS)
