# Berry review roles

Use a trusted Git project with a clean working tree and at least one commit. On Windows, install and configure Berry in your default WSL distribution first. The WSL login shell must find `berry` and be able to run Git for Windows. Select **Berry review roles** in `workflow.cmd setup`.

```powershell
workflow.cmd berry check
workflow.cmd berry run "Handle an empty input file"
```

The check validates the package without a model. The run asks for confirmation. Berry uses your provider, which can charge for calls and receive project data. Berry saves the session. Setup does not select a provider or sign in.

1. **Implement** changes the source.
2. **Tests** adds and runs tests.
3. **Hunt** reads the change without shell or file edit tools. It suggests defects.
4. **Verify** runs checks and tries to reproduce the defects. It has a shell. The role instructions do not isolate the workspace.
5. **Fix** addresses confirmed failures. Tests, Hunt and Verify run again after each fix, for up to two fixes.

Review the files and evidence. Reply `approve` to accept a passing report, `reject` to end the session or send feedback for a new review. Approval records your decision. The workflow has no commit, push or merge step. Rejection leaves edits in the working tree.
