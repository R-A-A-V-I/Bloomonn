## Summary

What this change does and why. Link the module, phase and ADRs it relates to.

## Changes

-

## Migration and rollback

Schema or data changes, how to roll them back, or "None".

## Definition of done

From [Skills.md](../docs/engineering/Skills.md). Tick only what is actually true.

- [ ] Lint, typecheck, unit and integration tests run and pass (paste real results below)
- [ ] Tenant isolation and authorization tests cover new endpoints, jobs, events, cache keys and files
- [ ] Failure paths and permission-denied paths are tested
- [ ] API and events documented (protobuf, OpenAPI, event schemas)
- [ ] UI is accessible (keyboard, screen reader, contrast) and has loading, empty, error, denied and success states
- [ ] Audit events and observability added for new writes
- [ ] No secrets, employee documents or payroll payloads in logs, fixtures or code
- [ ] No unresolved critical security findings

## Test results

```
Paste the commands you ran and their output.
```
