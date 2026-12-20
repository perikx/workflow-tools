async function call(ctx, name, input, deny = []) {
  const result = await (await ctx.call(name, input, {deny})).wait();
  if (result.status !== "completed") throw Error(name + " did not complete.");
  return result.value;
}

async function git(ctx, task, args) {
  const result = await call(ctx, "computer_exec", {command:task.git, args});
  if (result.exitCode !== 0) throw Error("Use a Git working tree.");
  return result.stdout.trimEnd();
}

function changes(ctx, task) {
  return git(ctx, task, ["status", "--porcelain=v1", "--untracked-files=all"]);
}

const writes = ["files_edit", "files_write", "files_delete"];

async function review(ctx, task) {
  const input = {...task, changes:await changes(ctx, task),
    diff:await git(ctx, task, ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"])};
  const {candidates} = await call(ctx, "hunt", input, [...writes, "computer_exec"]);
  if (!Array.isArray(candidates)) throw Error("Missing bug report.");
  const report = await call(ctx, "verify", {...input, candidates}, writes);
  if (!Array.isArray(report.confirmed) || typeof report.passed !== "boolean" ||
      typeof report.evidence !== "string" || !report.evidence.trim())
    throw Error("Missing verification evidence.");
  return report;
}

export async function main(input, ctx) {
  const goal = (typeof input === "string" ? input : input?.goal)?.trim();
  if (!goal) throw Error("Provide a task.");
  const task = {goal, git:input.git ?? "git"};
  if (await changes(ctx, task)) throw Error("Start in a clean Git working tree.");
  return cycle(task, ctx);
}

async function cycle(task, ctx) {
  const summary = await call(ctx, "implement", task);
  for (let round = 0; ; round++) {
    await call(ctx, "tests", {...task, changes:await changes(ctx, task)});
    const report = await review(ctx, task);
    if (!report.confirmed.length || round === 2) {
      const files = await changes(ctx, task);
      const passed = Boolean(files) && report.passed && !report.confirmed.length;
      await ctx.io.write([
        passed ? "Ready for review" : "Checks incomplete",
        files || "No changes", report.evidence, ...report.confirmed,
        passed ? "Reply approve, reject or send feedback." : "Reply reject or send feedback.",
      ].join("\n"));
      return {
        resume:reviewed, state:{task, summary, files, report, passed},
        wait:{operation:"call", binding:"io_read", input:{}},
      };
    }
    await call(ctx, "fix", {...task, confirmed:report.confirmed});
  }
}

export async function reviewed(step, ctx) {
  if (step.outcome.status !== "completed") throw Error("Review interrupted.");
  const message = step.outcome.value;
  const reply = String(message.value ?? "").trim();
  const state = step.state;
  if (message.done || /^reject$/i.test(reply)) return {...state, status:"rejected"};
  if (/^approve$/i.test(reply) && state.passed) return {...state, status:"approved"};
  if (!reply || /^approve$/i.test(reply)) {
    await ctx.io.write("Send feedback or reject. Approval requires completed checks.");
    return {resume:reviewed, state, wait:{operation:"call", binding:"io_read", input:{}}};
  }
  return cycle({...state.task, goal:state.task.goal + "\nFeedback: " + reply}, ctx);
}
