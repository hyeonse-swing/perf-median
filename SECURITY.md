# Security Policy

## Supported Versions

Security fixes are released on the latest `0.x` line of `@ihyeon/perf-median`.

## Built-in Safeguards

- **Local Static Server (`--serve`):** Binds strictly to `127.0.0.1` and verifies canonical `realpath` containment under the served directory to block path traversal and symlink escapes.
- **XSS-Safe HTML Reports:** All dynamic strings (paths, warnings, budget violation messages) are HTML-escaped before rendering standalone HTML reports. No external scripts, fonts, or stylesheets are loaded.
- **No Telemetry or Remote Upload:** Measurements and comparisons stay strictly local on disk or stdout.

## Reporting a Vulnerability

Please report security issues privately via [GitHub Security Advisories](https://github.com/hyeonse-swing/perf-median/security/advisories/new).
