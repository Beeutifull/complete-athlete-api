# 0014 — The athlete's state is its own document, next to the plan's
2026-09-16 · Accepted

## Context
Pain flags, red flags and skill levels lived in `program_assignments.state`, together with loads,
phase, deload and gates. A new assignment starts with an empty state, so starting a new program
cleared a knee that still hurt and sent the pull-up ladder back to the level the first assessment
derived. The same split showed up as a smaller bug: `answerPainQuestion` read the **active**
assignment while `reportPain` wrote the assignment the **workout** belonged to, and after a plan
change those were two different rows.

Nothing about that is a plan fact. A knee is a knee whatever program is running, a red flag is
cleared by a clinician and by nobody else (document 09 §5), and a skill ladder measures the athlete.

## Options
- Copy the three fields into the new assignment when a plan is created
- Move them to a state document on `athletes`, read merged and written split
- Give each of the three its own table

## Decision
The second. `athletes.state` (jsonb) holds `pain`, `redFlags` and `skills`, with `athletes.state_revision`
for the same compare-and-set `program_assignments` already has (COM-55). The engine keeps working on one
merged object, because a decision needs the load and the pain flag in the same place: `withCarry`
merges on read, `carryOf` and `planOf` split on write.

Copying on plan creation was rejected because it leaves two copies that can disagree, and the one
that would win is the newer plan — exactly the wrong one when the older flag is the safety fact.
Three tables were rejected because none of the three is ever queried across athletes; they are read
as a whole, on every resolve, and a document is what that is.

A request that changes both writes the athlete's half **first**. If the plan write then loses its
race, the repeat re-applies the same pain report — `reportId` makes it idempotent (COM-55) — and
recomputes the same skill result from the same sets. The other order could drop a pain flag and
never notice. A write that changes nothing is skipped, so the daily pass does not race a pain report
over a document neither of them is moving.

## Consequences
The API shape does not change: the app sees the same responses. The migration copies the three
fields from each athlete's newest assignment; the old copies stay in those documents until the next
write, and `withCarry` sets all three keys unconditionally, so a stale copy can never win.

`athletes.state` is deliberately not bumped into `updated_at`: the daily gate pass re-runs when the
profile changes (document 08 §4), and a pain write that moved `updated_at` would make every pass
trigger the next one.
