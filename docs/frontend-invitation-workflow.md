# Staff invitations: frontend guide

This guide tells the frontend which pages to build and which endpoints to call for staff invitations. A DOED Admin invites an Evaluator or a Provincial Officer by email. The account exists only after the invited person opens the link, chooses a username and password, and gives their name and phone number.

All paths are under `/twhp/api`. The API uses session cookies, so send every authenticated request with `credentials: "include"`. The full schema is in `docs/api/openapi.json`.

## The flow

```mermaid
sequenceDiagram
    actor Admin
    actor Invitee
    participant FE as Frontend
    participant API
    participant Mail as Email

    Admin->>FE: Open the staff page
    FE->>API: GET /admins/staff
    Admin->>FE: Submit the invite form
    FE->>API: POST /admins/invitations
    API-->>FE: 201 { id, message }
    API->>Mail: Send the link
    Mail->>Invitee: /accept-invitation?token=...
    Invitee->>FE: Open the link and fill in the accept form
    FE->>API: POST /authentication/accept-invitation
    API-->>FE: 200, no cookies are set
    FE->>Invitee: Redirect to the login page
    Invitee->>FE: Log in with the chosen username and password
    FE->>API: POST /authentication/login
    API-->>FE: { twoFactorRequired, challengeId, email }
    Invitee->>FE: Enter the emailed OTP
    FE->>API: POST /authentication/login/verify-otp
    API-->>FE: 200, session cookies are set
```

## Pages to build

| Page | Who can open it | Purpose |
|---|---|---|
| Staff list | DOED only | Show staff and pending invitations, and start every Admin action |
| Invite form, as a page or a modal | DOED only | Create an invitation for either role |
| Correct email dialog | DOED only | Change the email of an unaccepted invitation |
| Cancel confirmation dialog | DOED only | Confirm before the invitation is deleted |
| Accept invitation, at `/accept-invitation` | Public | Let the invited person choose a username and password and give their name and phone number |

The invited person uses the existing login and OTP pages. No new login page is needed.

The email links to `${FRONTEND_URL}/accept-invitation?token=<token>`. The page must exist at that path. If the frontend needs a different path, tell the backend team, because the path is set in `src/worker/email.ts`.

## Admin: list staff

Call `GET /admins/staff` when the staff page opens, and again after every successful invite, resend, correction, or cancel.

The response is a plain array with no pagination, so search and filter on the client. Invitations come first, ordered by `invitationId`, and accounts follow, ordered by `accountId`. Use `status` to tell the entry types apart.

A pending invitation:

```json
{
  "status": "pending",
  "invitationId": 1,
  "role": "Evaluator",
  "email": "eval-new@example.go.th",
  "level": "ODPC",
  "region": 13,
  "provinceId": null,
  "provinceName": null
}
```

An accepted account:

```json
{
  "status": "accepted",
  "accountId": 119,
  "username": "prov.new",
  "role": "Provincial",
  "firstName": "Prov",
  "lastName": "New",
  "email": "prov-new@example.go.th",
  "phoneNumber": "0800000002",
  "level": null,
  "region": null,
  "provinceId": 10,
  "provinceName": "กรุงเทพมหานคร"
}
```

Show these actions for each status:

| `status` | Meaning | Resend | Correct email | Cancel |
|---|---|---|---|---|
| `pending` | The link is live | Yes | Yes | Yes |
| `expired` | The link is older than 24 hours | Yes | Yes | Yes |
| `accepted` | The account exists | No | No | No |

Use `invitationId` in every action URL. An accepted entry has no `invitationId`.

A `pending` or `expired` entry has no `firstName`, `lastName`, or `phoneNumber` keys, because nobody has given them yet. The keys are left out, not set to `null`. Show the email in place of a name. An `accepted` entry has the name, phone number, and username that the person gave when they accepted.

## Admin: invite someone

Call `POST /admins/invitations` when the Admin submits the form. Build the body for the selected role, and send only that role's fields.

Evaluator:

```json
{
  "role": "Evaluator",
  "email": "person@example.go.th",
  "level": "ODPC",
  "region": 13
}
```

Provincial Officer:

```json
{
  "role": "Provincial",
  "email": "person@example.go.th",
  "provinceId": 10
}
```

`level` is one of `Mental`, `DOH`, or `ODPC`. An Evaluator body that contains `provinceId` is refused, and a Provincial body that contains `level` or `region` is refused. A body of either role that contains `firstName`, `lastName`, or `phoneNumber` is refused: the invited person gives those when they accept. Do not show name or phone fields on the invite form.

Fill the dropdowns from `GET /location/provinces`, which is public. It returns `[{ "name_th": "กระบี่", "province_id": 81, "health_region": 11 }]`. Use `province_id` for `provinceId`. Build the region list from the distinct `health_region` values.

| Status | Body | Show the Admin |
|---|---|---|
| 201 | `{ "id": 1, "message": "invitation sent" }` | Success, then reload the list |
| 400 | `{ "message": "email already exists" }` | This email already has an account |
| 400 | `{ "message": "email already invited" }` | This email has an unaccepted invitation |
| 400 | `{ "message": "health region not found" }` | Choose a valid region |
| 400 | `{ "message": "province not found" }` | Choose a valid province |

The API stores the email in lowercase, so the list can differ in letter case from what the Admin typed. The email comparison ignores letter case.

## Admin: manage an unaccepted invitation

| When | Request | Success | Effect |
|---|---|---|---|
| The person lost the email or the link expired | `POST /admins/invitations/:id/resend` | 200 `{ "message": "invitation resent" }` | Sends a new link that is valid for 24 hours. The old link stops working. |
| The email address is wrong | `PATCH /admins/invitations/:id/email` with `{ "email": "new@example.go.th" }` | 200 `{ "message": "invitation email corrected" }` | Sends a new link to the new address. The old link stops working. |
| The Admin no longer wants to invite the person | `DELETE /admins/invitations/:id` | 200 `{ "message": "invitation cancelled" }` | Deletes the invitation and voids its link. The email can be invited again. |

The correction route also returns 400 with `email already exists` or `email already invited`.

All three routes return 404 `{ "message": "invitation not found" }` when the invitation is gone. This happens when another Admin cancelled it, or when the person accepted it while the page was open. On 404, reload the list.

Only the email can be corrected. To change the role, level, region, or province, cancel the invitation and send a new one.

## Invited person: accept the invitation

There is no endpoint that checks a token or returns invitation details. The page cannot know whether a link is valid before the person submits, and it cannot show the person's name or email.

1. Read `token` from the query string. If it is missing, show the invalid-link message and do not show the form.
2. Show these fields:
   - Username. Allow only lowercase letters `a`-`z`, digits, `.`, `_`, and `-`, from 4 to 32 characters (`^[a-z0-9._-]{4,32}$`). Do not lowercase or trim the value for the person: login compares usernames exactly, so the person must type at login what they typed here. A username cannot contain `@`, so it can never be an email.
   - Password and confirm password. Require at least 8 characters, and require that the two fields match. The API does not receive the confirm field.
   - First name, last name, and phone number. All are required.

   There is no email field. The account always uses the invited email, and the OTP codes go to it.
3. Call `POST /authentication/accept-invitation` without a session:

   ```json
   {
     "token": "<token from the URL>",
     "username": "somying.r",
     "password": "chosen-password",
     "firstName": "สมหญิง",
     "lastName": "รักงาน",
     "phoneNumber": "0899999999"
   }
   ```

4. Handle the response:

| Status | Body | Do |
|---|---|---|
| 200 | `{ "message": "invitation accepted" }` | Show success and redirect to the login page. The response sets no cookies, so the person is not logged in. |
| 400 | `{ "message": "invalid token" }` | Show one message: the link is invalid or expired, so ask the Admin for a new one. |
| 400 | `{ "message": "username already exists" }` | Ask the person to choose another username. Keep the other fields filled in. The link is still usable. |
| 400 | A validation body, as described in [Errors](#errors) | Show the username and password rules. The link is still usable. |

The API returns the same `invalid token` response for an unknown, expired, used, cancelled, or replaced link. The frontend cannot tell these cases apart, and it must not try.

## Invited person: first login

The person logs in with the username they chose. Show it on the success screen.

1. Call `POST /authentication/login` with `{ "username": "<chosen username>", "password": "<password>" }`.
2. An invited account always needs OTP, including at its first login. The response is `{ "twoFactorRequired": true, "challengeId": "...", "email": "<masked email>" }`.
3. Call `POST /authentication/login/verify-otp` with `{ "challengeId": "...", "code": "<OTP>" }`. Success sets the session cookies.

Do not send an invited person to the seeded first-login password page. `GET /authentication` returns `change_pw: true` for an invited account from the start, and the first-login password routes refuse it with 400.

## Errors

| Status | Body | Do |
|---|---|---|
| 400, business rule | JSON `{ "message": "..." }`, as listed in each section | Show the mapped message |
| 400, validation | JSON such as `{ "message": "Expected union value", "on": "body", "property": "root", "summary": "..." }` | Treat it as a form or client bug. Validate on the client so that users do not see it. |
| 401 | The session is missing or expired | Send the user to the login page |
| 403 | Plain text `forbidden`, not JSON | The account is not DOED. Hide the Admin pages for other roles. |
| 404 | JSON `{ "message": "invitation not found" }` | Reload the staff list |

Read 403 as text. A call to `response.json()` on it throws an error.

## What the API does not provide

- An endpoint to validate a token or preview an invitation.
- Pagination or server-side search on `GET /admins/staff`.
- Editing or deactivating an accepted account.
- Inviting another Admin.
