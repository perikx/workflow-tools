# test-guard

The rules say: never remove, weaken or skip a failing test to get a change through. When an agent merges with your account, branch protection and CODEOWNERS cannot stop it. This check can. Run it before a merge, in a local gate or in CI.

```bash
node tools/test-guard/test-guard.mjs [--repo <dir>] [--base <ref>] [--head <ref>]
```

The default base is `origin/HEAD`, the default head is `HEAD`. It compares the head with the merge base and exits 1 when the branch, without a reason:

- deletes a test file, or moves it to a path that is not a test,
- removes more lines from a test file than it adds,
- adds a call to `it.skip(`, `test.only(`, `xit(`, `@pytest.mark.skip`, `t.Skip`, `#[ignore]`, `-Skip`, `continue-on-error: true` or `|| true` to a test or gate file,
- removes or changes a line in a gate file: test runner configs, lint configs, `scripts/ci-*`, `check.sh`, `.github/workflows`, `.githooks`, `.husky`,
- removes or changes a `test`, `lint`, `typecheck`, `check`, `ci`, `verify`, `e2e` or `gate` script in a `package.json`.

A conditional skip such as `config.enabled ? describe : describe.skip` is not a skip marker.

A reason is a commit trailer in any commit of the branch. One reason covers all violations of the branch. An empty reason and the placeholder `<reason>` do not count.

```bash
git commit --allow-empty -m "test: explain the test change" -m "Test-Change: the old test checked the removed v1 API"
```

Only a trailer paragraph at the end of the commit message counts. A `Test-Change:` line in the middle of the text does not.

Not seen: an edit that keeps the line count but weakens an assertion, and snapshots, fixtures and docs in test folders.

Tests: `node --test tools/test-guard/*.test.mjs`
