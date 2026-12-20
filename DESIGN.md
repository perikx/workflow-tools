# Build pool

The dashboard is a local read-only view. Operators check worker availability, compare free memory, identify a failed revision, compare run times and inspect the queue. No button starts a job or changes Git.

Use the tokens in [dashboard.html](tools/pool/dashboard.html). Inter or Manrope if installed, with system fallback. Use ink on white, muted headers, teal for running, green for passed and red for failed. Keep the table heading visible and use the same table renderer for all three sections. Each refresh keeps the scroll position.

Check the dashboard at 390 px and desktop width with an empty queue, a long branch name, an unavailable worker and both failed and passing jobs. The mobile view prioritizes results and memory. The timestamp shows the last successful refresh. A connection error keeps the previous snapshot visible.
