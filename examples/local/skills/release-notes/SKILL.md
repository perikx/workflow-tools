---
name: release-notes
description: Write the release notes for a version from the merged pull requests since the last tag. Use when the user asks for release notes or a changelog entry.
---

# Release notes

1. Find the last tag: `git describe --tags --abbrev=0`.
2. List the merged pull requests since that tag: `git log <tag>..HEAD --merges --oneline`.
3. Group them as Added, Changed and Fixed. Write one line for each change, from the point of view of the user.
4. Leave out changes that only affect tests, CI or refactoring.
