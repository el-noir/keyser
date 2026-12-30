# Private held-out tasks

This folder is the suite that decides whether a harness change is real. Public
benchmarks leak into training data and get tuned against. These do not.

## Rules

1. Write tasks from your own repositories: a bug you fixed, a feature you added,
   a refactor that took thought.
2. Never tune the agent while looking at these tasks. Tune on `smoke` and
   public suites, then run this one to confirm.
3. Aim for 20 to 30 tasks. Fewer than that and one task moves the score by
   several points.
4. Every task needs a verifier that fails before the fix and passes after it.
   Prove both with the commands below before trusting the task.

## Adding a task

Copy `../smoke/fix-off-by-one` and change four things:

- `instruction.md`: what you would tell a colleague. State the goal, not the steps.
- `environment/Dockerfile`: the repository at the commit before the fix.
- `tests/test.sh`: writes `1` or `0` to `/logs/verifier/reward.txt`.
- `solution/solve.sh`: applies the known-good fix.

## Proving a task is sound

```sh
uv run rig run --suite private --agents oracle --model none/none -k 1 --task my-task   # must pass
uv run rig run --suite private --agents nop    --model none/none -k 1 --task my-task   # must fail
```
