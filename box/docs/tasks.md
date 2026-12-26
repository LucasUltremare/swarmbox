# The overview and the tasks

**Overview** (`Alt+O`, or its button in the sidebar) shows every agent as a card: its state, its repository and branch, what you last asked,
what it last said. A card whose agent waits on a permission has **Allow** and **Deny**, for agents that declare the keys of their dialog
(`ANSWER_ALLOW`, `docs/addons.md`); for the others it opens the terminal.

**Tasks**, its second tab, is a queue of requests you review later:

1. Write the request, choose the repository and the agent, add it to the queue. At most two run at once (change it next to the button, 1 to 8).
2. The agent runs in a tab of its own, in a new worktree, so nothing touches your checkout. It is asked to commit there and not to push.
3. When its turn ends the task is **to review**: what the agent says it did, and the diff of its commits.
4. **Approve** merges the branch into its base, locally, and removes the worktree. **Ask for changes** sends your words to the same agent.
   **Discard** deletes the worktree and its branch, commits included.

Approve refuses, and says why, when the agent left uncommitted changes, when there is nothing to merge, on a conflict, and when the commits
hold a secret (`secrets.md`). Nothing is pushed: that stays a separate step.

A task fails when its agent cannot start or its tab is closed before the end; the worktree is kept, and **Try again** starts over in a new one.
The queue survives a restart of the box (`~/.local/state/swarmbox/tasks.json`). A task knows its agent's state from what the agent reports
(OSC 7501), so an agent that reports none stays "running" until you look at its terminal.

## The timeline

The command palette's *Timeline* (and, in the Compact theme, a row of the sidebar) lays over the stage what happened in the box, newest
first, grouped by day, week or month: tasks queued, started, ready for review, approved or discarded; agents and shells opened; the
prompts you sent; what the Sysop did; and the commits of each project (`git log --all --no-merges` of the last 180 days, read at most
every 20 seconds). It is read-only and keeps nothing of its own: `GET /api/timeline` builds it from the task queue, the open tabs, the
prompt store, the Sysop's events and git. A row opens its tab when the tab is still there, or the task's review. `Esc` closes it.
