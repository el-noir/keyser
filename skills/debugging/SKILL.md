---
name: debugging
description: Find the real cause of a bug, a crash or a failing test before changing any code
---
A fix made before the cause is known usually moves the bug. Work in this order and do not skip ahead.

1. **See it fail.** Run the exact command, test or steps from the report and keep the output. If it does not fail
   here, find out what differs (version, input, environment, order of tests) before anything else.
2. **Make it small.** Cut the failing case down until removing anything more makes it pass. Run one test, not the
   suite. The smaller case is the one you will keep as a test.
3. **Read the failure.** The first error is the one that matters; later ones are often its echo. Read the code at
   every frame of the stack that belongs to this project.
4. **Say what you think is wrong, then test that one idea.** Print the value, add an assertion, or run the line in
   a script. One idea at a time. If the result does not fit, drop the idea; do not stretch it.
5. **If it worked before**, find where it broke: `git log -p` on the file, or `git bisect` with the small case.
6. **Stop when you can explain every symptom**, including the ones that looked unrelated. If one is left over, you
   have not found the cause yet.

Then fix the cause, not the place the error showed. Keep the small case as a test that fails without the fix and
passes with it. Remove every print and probe you added. Tell the user the cause in one sentence, what you changed,
and what you ran to check it.

If three ideas in a row were wrong, stop and write down what is known for certain. Check the things you assumed:
that the code you are reading is the code that runs, that the build is fresh, that the test reaches the line.
