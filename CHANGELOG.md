# Changelog

## Unreleased

- Run startup status collection in the background, skip collection for unpersisted sessions, and use asynchronous I/O for standard Pi session discovery and reads.
- Lazily load collector modules on first cost calculation instead of during extension startup, reducing extension load time while preventing stale async status updates after shutdown.
- Fix dynamic workflow run head collection when the configured workflow home or project directory has a symbolic-link alias, while rejecting symbolic links below those boundaries.
- Break down `/cost` output into direct cost, included subagent and delegated cost, optional observational memory worker cost, and inclusive total.
- Include deduplicated observational memory (OM) worker costs and unknown-usage counts in `/cost` and statusline output.
