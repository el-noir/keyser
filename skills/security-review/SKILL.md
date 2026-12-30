---
name: security-review
description: Check a change or a piece of code for security holes, with a proof for each one found
---
Look for ways text or files from outside can make the program do something its author did not intend. Report only
what you can show.

1. **Find where outside data comes in**: request parameters, headers and bodies, uploaded files, command line
   arguments, environment variables, files the program reads from a folder a user controls, replies from other
   services.
2. **Follow each one to where it is used**, reading the code on the way. The places that matter:
   - a shell command or a program's arguments (command injection);
   - a database query built from text (injection);
   - a file path (reading or writing outside the intended folder, including through `..` and links);
   - a web request the server makes (reaching internal addresses);
   - HTML or a template (script injection);
   - a parser for a format that can run code or grow without limit;
   - a decision about who the user is or what they may do.
3. **Check who may do what.** For every action that reads or changes something owned by a user, find the line
   that checks the caller owns it. A missing check is the most common real finding.
4. **Check secrets**: keys or passwords in the code or its history, secrets written to logs, tokens compared with
   `==`, random values from a generator that is not meant for secrets.
5. **Prove each finding.** Write the smallest input that shows it, and run it against a local copy when you can.
   A finding you could not run is a lead: say so.

Report each finding with: where (file and line), what an attacker sends, what they get, the proof, and the fix.
Order by what an attacker gains, worst first. Leave out advice that is not a hole in this code.

Test only code and systems the user owns or has permission to test. Run proofs against a local copy, never against
a live service, unless the user has set a scope for it with `keyser scope`.
