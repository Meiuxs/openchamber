---
name: corp-index
description: Use when a request names an intranet system and you need to find which per-system skill to load, or when asking which systems corpctl can currently reach. Indexes registered systems; it does not document how to use them.
---

# Corporate system index

## When to use

- A request mentions an intranet system (CMDB, GitLab, Jira, a wiki, and so on) and you need the matching per-system skill.
- You need the current list of systems an agent can reach through `corpctl`.
- You are unsure whether a capability is already integrated.

Not for executing operations. Once the system is identified, load its per-system skill; that skill owns commands, fields, and safety rules.

## Indexed systems

| System | Skill | Notes |
| --- | --- | --- |
| `cmdb` | `cmdb` | Configuration items and asset ownership. |
| `gitlab` | `gitlab` | Repositories, merge requests, pipelines. |

These rows are examples shipped with the registry template. The authoritative list is the user's registry: a system is available only when it loads without error. The `skill` field on each system points at the skill that documents it.

If the requested system is not listed, run `corpctl health` to see whether the registry loaded, then `corpctl <system> describe` to confirm the id. Do not guess a resource or endpoint.

## Discovering capabilities

Use the CLI to discover what an integration supports instead of copying its details here:

- `corpctl <system> describe` lists resources, verbs, scopes, and whether each resource is `readOnly`. This does not need a credential.
- `corpctl <system> health` checks credential presence and upstream reachability for that system.
- `corpctl health` checks the local CLI, registry, and audit directory only; it does not contact upstream systems.

Read `describe` output first, then load the system's skill for usage details and run bounded reads with `--limit`.

## Maintenance

- When a system is registered, add one row linking the registry system id to its `skill`. Keep the skill name identical to the registry `skill` field.
- When a system is removed or marked invalid, remove its row.
- Do not copy per-system command details into this index. Each system's operations, fields, scopes, and write rules belong in that system's own skill; this file only routes to it.
- Keep the table small. If it grows past a screen, group by domain and keep the same two columns.
