# Berry review roles

Choose Claude Code, Codex or both in `workflow.cmd setup` and enable **Berry review team**. Use **Manage sign-in** if your client needs a login. Start in a trusted Git project with a clean working tree and at least one commit. Choose **Start a review task** in `workflow.cmd`, or use these commands.

```powershell
workflow.cmd berry check
workflow.cmd berry run "Handle an empty input file"
```

The local runner uses the Berry review routine directly in Node. It starts a fresh CLI process for each role. It needs no WSL installation. The check reads account status without a model call. A run requires confirmation. The CLI uses its own provider settings. Providers can receive project data and charge for calls. The runner stops if the login check reports API credentials. It does not verify your plan or billing.

With both agents, Claude Code writes code, verifies results and fixes defects. Codex writes tests and looks for bugs. Select **Choose each role** to change this. One agent can take all five roles. [Memory access](../../docs/setup.md#agent-memory) applies to each selected client.

1. **Implement** changes the source.
2. **Tests** adds and runs tests.
3. **Hunt** reads the change without shell or file edit tools. It suggests defects.
4. **Verify** runs checks and tries to reproduce the defects. It has a shell. The role instructions do not isolate the workspace.
5. **Fix** addresses confirmed failures. Tests, Hunt and Verify run again after each fix, for up to two fixes.

Review the files and evidence. You can approve a passing report, stop or request another review with feedback. Agent reports are not proof that all checks ran. Review the output before approval. The workflow has no commit, push or merge step. Stopping leaves edits in the working tree.

## Existing Berry installation

If you already use a Berry provider in WSL, setup lets you keep it or switch to the selected local agents. Without Claude Code or Codex the team requires Berry in the default WSL distribution. The login shell must find `berry` and run Git for Windows. This mode uses Berry's provider, session storage and text prompts. Local roles and memory connections do not apply. The check validates the package only.
