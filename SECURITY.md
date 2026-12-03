# Security

## Chrome extension

Moa sends account and trading requests from its Manifest V3 worker directly to the fixed Toss Securities API origin. Transport omits cookies, refuses redirects, uses bounded timeouts and never retries an order POST. Desk messages are accepted only from the packaged investment page. The Toss content script can synchronize tickers only. The extension declares no externally connectable pages or web-accessible resources.

Client credentials are verified with an account lookup, then sealed with AES-GCM and a non-extractable Web Crypto key in the extension origin’s IndexedDB. The key and ciphertext belong to the same profile. Anyone who controls that profile or runs code as the extension can use them. OAuth tokens live in memory and trusted extension session storage. Keys, tokens and account data must never appear in logs, issues or screenshots.

The worker serializes reservations in strict IndexedDB write transactions. Before posting each order it stores the child ID, payload and pending state. Accepted results and counters commit together. Reopening Chrome never replays a pending order. An ambiguous result blocks further submissions for the account. Stop controls prevent subsequent reservations. A request already in flight may still be accepted.

Use the same Chrome profile to review the history. Separate profiles, earlier Python installations and independent clients do not share these reservations. Never remove the extension or erase its records to retry an uncertain order.

## Optional Python library

The independent Python SDK and CLI keep their existing Windows credential and SQLite storage. Their settings do not configure the extension. Never commit real environment files, credentials, tokens, databases or portfolio screenshots.

## Reporting a vulnerability

Do not post credentials, account information or exploit details in a public issue. Use the repository's private vulnerability reporting channel when available. Include a minimal sanitized reproduction and affected version.
