# The budget of the panels backup's tests

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/backup/service.test.ts` | real git and local bare repositories, at the run's own priority | 20 s (about 3 s for its slowest case, a stalled push) |
