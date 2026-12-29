# Physics Sandbox

**Fun project · Creative sandbox** · Source under review

Explore virtual physics scenarios and compare replay outcomes as you change inputs.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`src/App.shortcuts.test.tsx`](src/App.shortcuts.test.tsx).

Choose a scenario, record the starting parameters and replay it without changing them. Compare a second run with one changed value. Numerical results depend on the simulation model.

## Scope and data

Use the physics and replay tests to explore how changes affect a scenario. Quantitative accuracy requires separate validation.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the full command list. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run build
```

Use `npm run test:ci` to discover tests in the checkout. Run `npm run test:report-layouts` for row limits, ordering and saved layout integrity. The `test:recovery`, `test:diagnostics` and `test:productization` scripts also exercise backup validation, reset controls and the local support preview in a simulated browser.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
