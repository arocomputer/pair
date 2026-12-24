---
description: Run Mini's checks and fix what they find
---

Run `./x check` from the repository root. Fix every failure it reports, starting with the narrowest check (`./x fmt`, `./x types`, `./x lint`, `./x shell`, then `./x test <file>`). Keep the change focused on the failure. Rerun `./x check` when done and report what passed.
