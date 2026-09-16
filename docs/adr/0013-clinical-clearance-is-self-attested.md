# 0013 — Clinical clearance is self-attested, and says so
2026-09-16 · Accepted

## Context
The jump and running gates (document 08 §4) exist because they want a professional's opinion: LSI symmetry,
a pain-free bilateral landing, no effusion. Three of those come out of a clinic, not a gym. But `users` has no
role and `PATCH /athletes/:id` only checks ownership, so the same token that reads the plan writes
`clinicianClearance: ['jumping']`. The app has one user, who is also the person deciding when to see a
physiotherapist.

## Options
- Leave it and write the assumption down
- Record who attested each clearance and when, without a role
- Add a clinician role and a separate account, so only that account may write a clearance

## Decision
The second. Every clearance carries an entry in `profile.clearanceTrail`: when it was written, by which user,
and `source: SELF | CLINICIAN`. Nothing today writes `CLINICIAN` — the field exists so the day a clinician
account arrives, the same shape carries their name and old entries stay honest about what they were.

An open gate whose criteria include `clinicianClearance` says it out loud: *„Svi uslovi ispunjeni. Saglasnost —
jumping: samopotvrda (2026-09-16)."* A clearance with no entry reads „bez zapisa o tome ko je upisao".

## Consequences
The gate stays a real gate — it still refuses to open without the clearance — but it no longer looks stricter
than it is. The cost is one field and a sentence; the alternative (a role, an invite flow, a second account)
is a ticket of its own, and it would ask the athlete to play clinician for himself anyway. When a real
physiotherapist ever gets an account, the trail is the migration path: their entries arrive as `CLINICIAN`,
the old ones stay `SELF`, and no gate has to be re-decided.
