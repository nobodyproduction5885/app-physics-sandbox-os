# Physics Sandbox · Current scope

Explore virtual physics scenarios and compare replay outcomes as you change inputs.

Use the physics and replay tests to explore how changes affect a scenario. Quantitative accuracy requires separate validation.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../src/App.shortcuts.test.tsx). Compare the observed result with the expected behavior before relying on it.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Test references

- [`src/App.shortcuts.test.tsx`](../src/App.shortcuts.test.tsx)
- [`src/catalog/scenarioCatalog.test.ts`](../src/catalog/scenarioCatalog.test.ts)
- [`src/catalog/scenarioCatalogOrganization.test.ts`](../src/catalog/scenarioCatalogOrganization.test.ts)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
