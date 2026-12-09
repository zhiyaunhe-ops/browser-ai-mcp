# Reconcile the installed Browser AI source with yoncode

The comparison uses the complete exported source of the installed diagnostics release captured on 2026-12-09 at 02:11 UTC, and the merged PR #44 source (`070e498ff22d81e6ef6a0af5d738b05299ef4e08`; merge `3bb96c5b813032c5832a23ef2173c483825b7f31`). The installed source archive contained 140 source/test/documentation/package files plus a checksum inventory and deployment metadata. Machine paths, profile data, credentials and databases are not part of this change.

| Installed difference | Decision | Reason |
| --- | --- | --- |
| `codeFile`, conditional summaries, conflict locators and evidence export | Use the merged PR #44 implementation | The installed implementations are already covered byte-for-byte or by line-ending normalization. No second implementation or overlay is retained. |
| Real Profile ID guidance and `EGO_PROFILE_NOT_FOUND` diagnostics | Keep in ordinary source | Actual IDs can differ from display names. Listing available IDs on a failed new-space lookup helps recovery without selecting another identity automatically. Existing historical alias handling remains compatible. |
| Existing TaskSpace with another requested Profile | Keep the mismatch check | Reusing a named space must not silently use another account. The check runs before claiming or taking over that space. |
| Cancelled template lookup before a write | Keep the cleanup correction | Ambiguous read-only lookups should start the existing continuation/cleanup window instead of leaving a space indefinitely retained. No write is replayed. |
| Employee menu/transaction snapshot lookup | Keep and validate through `run_begin` | The existing product catalog maps operations; it does not look up exported employee menu and transaction metadata. The optional snapshot helps locate an entry. Malformed/missing files return typed errors before creating a run; matches are exact, the route target participates in request identity, and results explicitly do not establish live access. |
| Four PowerShell line-ending differences | Use the tracked Git representation | There is no behavioral difference and no separate local variant is needed. |
| Installed README missing the PR #44 usage sections | Keep the newer GitHub documentation | The source release did not include the later documentation update; copying it back would remove current usage guidance. |
| Review documents absent from the restricted export | Keep the tracked documents | An export omission is not evidence that a tracked source file is obsolete. |

The retained functionality is now normal `src`, `scripts` and `tests` content on the `yoncode` line. The `main` product line is not overwritten or wholesale merged as part of this reconciliation. Deployment should use a clean checkout of one exact `yoncode` commit, with existing data/configuration kept outside the source directory; see [installation and updates](../../install.md).

## Validation scope

Tests cover the public MCP path using temporary SQLite data and an in-memory MCP transport, exact snapshot matches, invalid snapshots, no browser dispatch during lookup, and request identity. A generated Ego round runs in a controlled Node subprocess to check profile failure diagnostics. Existing template and TaskSpace tests exercise cleanup and account mismatch behavior. These are isolated software checks, not a claim of live ASP business acceptance.

- Targeted runtime checks: 20 passed, zero failures.
- Full `npm test`: 266 tests, 265 passed, one existing external-Toolkit skip, zero failures.
- `npm run check:docs`: 19 Markdown files and 63 local links passed.

## Related documents

- [Installation and updates](../../install.md)
- [Browser review index](README.md)
