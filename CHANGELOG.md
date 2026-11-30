# Changelog

## Unreleased

- Lazily load collector modules on first cost calculation instead of during extension startup, reducing extension load time while preventing stale async status updates after shutdown.
- Fix dynamic workflow run head collection when the configured workflow home or project directory has a symbolic-link alias, while rejecting symbolic links below those boundaries.
