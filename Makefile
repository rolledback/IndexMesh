.PHONY: dev test

dev:
	cd backend && go run ./cmd/indexmesh -config ../config -static ../frontend $(ARGS)

test:
	npm --prefix e2e test -- $(ARGS)
