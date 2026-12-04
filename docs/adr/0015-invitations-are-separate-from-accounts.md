# ADR 0015: Invitations are separate from accounts

**Status:** Accepted (2026-11-09), amended 2026-12-04 (see the amendment at the end)

**Builds on:** [ADR-0002](0002-email-otp-2fa-for-staff.md). The first-login OTP exemption it records still applies to seeded accounts and does not apply to invited ones.

## Context

Evaluator and Provincial Officer accounts exist only because the seed created them. DOED needs to add reviewers without a developer. An Admin invites a person by email, and the person sets their own password.

A pending person must not be able to log in, and a Factory's enrollment must not record them. The seed-era first-login flow, where an account logs in without OTP and then supplies its real email and password, must keep working for existing accounts.

## Decision

An Invitation is its own row in the `Invitations` table. No `Accounts`, `Evaluators`, or `ProvincialOfficers` row exists until the person accepts.

- `POST /admins/invitations` invites an Evaluator or a Provincial Officer. It creates the row and queues an `invitation` email. The email carries the username, which is the lowercased invited email, and a link built on `FRONTEND_URL`. *(amended 2026-12-04, see below)*
- The link holds a random 256-bit token. The database stores only its SHA-256 hash and an expiry 10 minutes ahead. *(amended 2026-12-04, see below)*
- `POST /authentication/accept-invitation` takes the token and a password of at least 8 characters. One transaction deletes the Invitation, re-checks that the email is free, creates the account, and creates the role's profile row. *(amended 2026-12-04, see below)*
- The `DELETE` is the claim. Concurrent accepts serialize on the row lock, so exactly one gets the row.
- Every refusal returns the same `400 { "message": "invalid token" }`, whether the token is unknown, expired, used, voided, or cancelled, or the email was taken after the invite. A refusal after the claim rolls back, so the Invitation stays pending. *(amended 2026-12-04, see below)*
- Until acceptance, an Admin can resend the Invitation, correct its email, or cancel it. Resend and correction replace the token hash and expiry, which voids every earlier link. Only the email can be corrected. Any other mistake is fixed by cancelling and inviting again.
- `GET /admins/staff` lists Evaluators and Provincial Officers as `accepted` and each Invitation as `pending` or `expired`. An expired Invitation stays listed so it can be resent. The list stays a bare array, because the pagination envelope is scoped to the nine staff list endpoints (ADR-0007).
- An accepted or cancelled Invitation leaves no row. No history of who invited whom is kept, because DOED has one Admin.

**Invited accounts skip the seeded first-login step.** Acceptance creates the profile row with `isChangePassword = true`. The person has already given a real email and a password, so they get OTP from the first login and never reach `PATCH /evaluators/password` or `PATCH /provincialOfficers/password`.

Seeded accounts keep `isChangePassword = false` until they finish that step, as ADR-0002 records. Seeded accounts have placeholder emails, so an OTP sent to them would never arrive. That difference is why the two kinds of account behave differently at first login.

Each invitable role is one row in the `roleRules` registry in `src/service/invitation.ts` and one member of the target union. The `Invitations_role_target` CHECK constraint rejects a row whose columns do not match its role.

## Alternatives considered

**A pending flag on `Accounts`.** Every query that reads accounts or evaluators would need a filter. Login, enrollment, and region review would each be one missed filter away from treating a pending person as real. A separate table needs no filter, because a pending person has no row to read.

**Keeping accepted Invitations.** A history row would need a status column and would have to be excluded from the unique-email rule. Nothing reads that history, so `Invitations` holds pending rows only. Revisit this if DOED has several Admins.

## Consequences

- The email is checked twice, at invite and at accept, because an account can claim it in between. `Accounts` has no case-insensitive unique index, so the two checks use `lower(...)`. The unique indexes still catch an exact-case race at insert.
- The token is valid for 10 minutes. An Admin should warn the person just before sending. *(amended 2026-12-04, see below)*
- The acceptance link path `/accept-invitation` is a default that the frontend must agree to.
- Production does not run schema pushes, so `Invitations` must be created by hand before release. The worker image must be rebuilt and pushed, or Invitation emails are not delivered.

## Amendment — the invited person gives their own username and details

Decided by the maintainer on 2026-12-04. Before this change, the Admin typed the person's name and
phone number into the invitation, and the username was always the invited email. Now the Admin types
only what decides authority, and the invited person supplies the rest when they accept.

**What the Admin still decides.** `POST /admins/invitations` takes the email, the role, and the role's
scope: the level and region for an Evaluator, or the province for a Provincial Officer. The invited
person cannot change any of these. An ODPC Evaluator finalizes and overrides every category, so
anyone who received a forwarded link could otherwise give themselves that authority over any region.

**What the invited person supplies.** `POST /authentication/accept-invitation` takes the token, a
username, a password of at least 8 characters, a first name, a last name, and a phone number.

- The username must match `[a-z0-9._-]{4,32}`, so only lowercase letters are accepted. It is stored
  exactly as typed and never rewritten. It cannot contain `@`, so it can never equal an email, and
  the email checks above stay correct.
- The username must not match any existing `Accounts.username` when both are lowercased. If it does,
  the accept returns `400 { "message": "username already exists" }` and the transaction rolls back,
  so the Invitation stays pending and the person can choose another username. This is the one
  refusal that is not `invalid token`. It is sent only after the token has been verified, so it
  tells nothing to someone who does not hold a live link.
- The email is fixed by the Invitation. Opening the link proves the person controls that address,
  and every OTP goes to it. A wrong email is still fixed by the Admin's correction.
- The username cannot be changed after acceptance. That is out of scope for this change.

**Link lifetime.** The link expires 24 hours after it is issued, not 10 minutes. The acceptance form
is now longer, and the person may not open the email at once. The link still works once, and a
resend or correction still voids every earlier link.

**Staff list.** A pending or expired Invitation has no name until it is accepted, so
`GET /admins/staff` shows its invitation id, email, role, scope, and status only.

**Email.** The invitation email no longer shows a username, since the person chooses it.

**Rollout.** `Invitations` loses `first_name`, `last_name`, and `phone_number`. Every pending
Invitation is deleted at the migration, and the Admin invites those people again. Production does
not run schema pushes, so the migration is applied by hand. The worker image must be rebuilt and
pushed because the email template changed.

Unchanged: an Invitation is still its own row with no `Accounts` row until acceptance, the `DELETE`
is still the claim, every other refusal is still `400 invalid token`, and invited accounts still
receive OTP from their first login.
