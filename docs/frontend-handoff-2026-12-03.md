# API changes for the frontend, 2026-12-03

Covers PRs [#77](https://github.com/rawinan-soma/twhp-api/pull/77), [#79](https://github.com/rawinan-soma/twhp-api/pull/79), [#81](https://github.com/rawinan-soma/twhp-api/pull/81), and [#83](https://github.com/rawinan-soma/twhp-api/pull/83), all merged into `staging` between 30 Nov and 2 Dec 2026.
All paths are under `/twhp/api`. Bodies are written as TypeScript-style types, and `?` marks an optional field.

- **New endpoints:** none.
- **Removed endpoints:** none.
- **Endpoints whose OpenAPI schema changed:** 12 of 60, listed under [Changed endpoints](#changed-endpoints).
- **Changes that the OpenAPI document does not show:** the closed-year rule (§ 3), access to the question list (§ 4), and `GET /factories/enrolls` (§ 1).

**Branch:** `staging` @ `e00de1a` · **Generated:** 3 Dec 2026 · **Follows:** [frontend handoff, 2026-11-09](frontend-handoff-2026-11-09.md)

This handoff describes the code on `staging`. Ask the backend team which environments run it before you release against it.

## Reference files

| File | Use |
|---|---|
| `docs/api/2026-12-03/openapi.json` | OpenAPI spec, for generating the client |
| `docs/api/2026-12-03/API.md` | Per-endpoint reference (60 operations) |
| `docs/api/2026-12-03/index.html` | Scalar viewer, opens in a browser. It loads Scalar from a CDN, so it needs internet access. |

Use this set instead of `docs/api/2026-11-09/` and the files directly under `docs/api/`.

The counts above compare `e00de1a` with the commit before #77. If you compare this spec with `docs/api/2026-11-09/openapi.json` instead, you also see changes made between 9 and 11 Nov, including 6 new invitation and staff endpoints. Those are in [frontend-handoff.md](frontend-handoff.md) § 7–13 and the [frontend invitation workflow](frontend-invitation-workflow.md).

---

## § 1 — `evalDohId`, `evalOdpcId`, and `evalMentalId` can be `null` (BREAKING, type) — #83

These three Enrollment fields change from `integer` to `integer | null`.

- A new Enrollment always has `null` in all three. The backend no longer fills them.
- An Enrollment created before this change keeps its ids. There is no backfill, so the UI receives both kinds.
- These ids do not decide who may review a Cover. Review access is unchanged.

| Endpoint | Where the fields are |
|---|---|
| `GET /{admins,evaluators,provincialOfficers}/enrolls` | `items[]` |
| `GET /{admins,evaluators,provincialOfficers}/enrolls/{id}` | response |
| `GET /factories/enrolls` | response. **The OpenAPI document has no response schema for this endpoint**, so a regenerated client does not show the change. Update this type by hand. |

`POST /factories/enrolls` no longer fails because of the Evaluators in the Factory's region:

- `400 { "message": "evaluators not found" }` is gone. Remove any handling of it.
- A region that lacked one Evaluator level returned `500`. That no longer happens.
- The request body and the other `400` responses do not change.

## § 2 — `consecutiveYears` on `consec-gold` awards (ADDITIVE) — #81

`consecutiveYears: number | null` says how many consecutive years a `consec-gold` award covers. Use it to show "โล่ทองต่อเนื่อง N ปี". The result email already uses this label.

| Endpoint | Where the field is |
|---|---|
| `POST /{admins,evaluators}/covers/{coverId}/finalize` | response |
| `GET /{admins,evaluators,provincialOfficers}/score` | `items[]` |
| `GET /factories/assessments/score` | response |

The value is `null` in these cases:

- The grade is not `consec-gold`, or there is no grade because the Cover is not `finished`.
- The `consec-gold` award was stored before this change. There is no backfill. Show the label without a number.

The backend counts 3 years for each earlier gold-tier award (`gold` or `consec-gold`) in an unbroken run, 3 fiscal years apart. For example, `gold` in FY2570 and `consec-gold` in FY2573 give `3`. A further `consec-gold` in FY2576 gives `6`. A gap ends the run. The backend stores the count at finalize and never recalculates it, so do not calculate it in the UI.

**Generated type:** the spec declares this field as `string | integer | null`, because of how the backend's schema library describes integers. The service returns a number or `null`. The spec also marks it optional on the four `score` endpoints and required on the two `finalize` endpoints.

## § 3 — A closed year is now closed to ODPC too (BREAKING, behaviour) — #79

When the evaluation period of a fiscal year ends, only DOED may write to that year. Before this change, an ODPC Evaluator could write to a closed year with no deadline.

These endpoints apply the rule:

- `POST /{admins,evaluators}/covers/{coverId}/answers/{answerId}/verdict`
- `POST /{admins,evaluators}/covers/{coverId}/finalize`

| Caller | Year that just ended, during its evaluation period | Any closed year after that |
|---|---|---|
| DOED | verdict save and finalize | verdict save and finalize, no deadline |
| Evaluator, `ODPC` | verdict save and finalize, in its own region | **`403` (changed)** |
| Evaluator, `Mental` or `DOH` | verdict save only | `403` (new message) |

Writes to the current fiscal year do not change. Hard rejects are still refused with `400` during the evaluation period ([2026-11-09 handoff](frontend-handoff-2026-11-09.md), § 3).

The `403` message changed for every refused level:

```diff
- fiscal year 2026 is closed; only ODPC may write to it
+ fiscal year 2026 is closed; only DOED may write to it
```

The year in the message is the Common Era fiscal year of the Cover. The status code is the same. If the UI matches the old text, update it. Preferably, display the message as received.

**When this applies:**

- **FY2569 (CE 2026):** ODPC can write through 31 Dec 2026. The `403` starts at `2027-01-01T00:00:00+07:00`. This date depends on the backend setting `EVALUATION_PERIOD_END`. Without that setting, the period ended on 31 Oct 2026.
- **Other years:** the default period ends on 31 Oct. For FY2570, the `403` starts on 1 Nov 2027 00:00 Bangkok time.

The end date can differ from year to year, so do not hardcode it in the UI. A Cover that ODPC does not finalize in time must be finalized by DOED.

`finalize` still returns `403 { "message": "finalize is restricted to ODPC" }` to `Mental` and `DOH` in every year. That check runs before the closed-year check.

## § 4 — Every signed-in role can read the question list (FIX) — #77

`GET /factories/assessments/questions` now accepts `Factory`, `Provincial`, `Evaluator`, and `DOED`. Before this change, every role except `Factory` received `403 forbidden`, which broke the staff review page.

- The URL, method, and response do not change. Staff pages call the same `/factories/...` path.
- A caller without a session still receives `401`.
- This is the only `/factories/**` route that other roles can call. The rest still return `403` to them.
- The response is the fixed question list. It holds no Factory or answer data. Match a question's `id` to the `questionId` in the staff answer view to show the question text and choices.

---

## Frontend checklist

- [ ] Regenerate the client from `docs/api/2026-12-03/openapi.json`
- [ ] Handle `null` in `evalDohId`, `evalOdpcId`, and `evalMentalId`, and update the `GET /factories/enrolls` type by hand
- [ ] Remove the handling of `evaluators not found` on enrolment
- [ ] Show `consecutiveYears` with `consec-gold`, and the plain label when it is `null`
- [ ] Treat `consecutiveYears` as `number | null`, even if the generated type includes `string`
- [ ] Replace any match on `only ODPC may write to it`
- [ ] Handle the closed-year `403` for ODPC on verdict save and finalize
- [ ] Load the question list on the staff review pages from `GET /factories/assessments/questions`

---

## Changed endpoints

These are all the endpoints whose OpenAPI schema differs between the commit before #77 and `e00de1a`. Every change is in the `200` response. Full schemas are in `docs/api/2026-12-03/API.md` and `openapi.json`.

| # | Endpoint | What changed |
|---|---|---|
| 1 | `POST /admins/covers/{coverId}/finalize` | new `consecutiveYears` |
| 2 | `GET /admins/enrolls` | `items[]`: three evaluator ids nullable |
| 3 | `GET /admins/enrolls/{id}` | three evaluator ids nullable |
| 4 | `GET /admins/score` | `items[]`: new `consecutiveYears` |
| 5 | `POST /evaluators/covers/{coverId}/finalize` | new `consecutiveYears` |
| 6 | `GET /evaluators/enrolls` | `items[]`: three evaluator ids nullable |
| 7 | `GET /evaluators/enrolls/{id}` | three evaluator ids nullable |
| 8 | `GET /evaluators/score` | `items[]`: new `consecutiveYears` |
| 9 | `GET /factories/assessments/score` | new `consecutiveYears` |
| 10 | `GET /provincialOfficers/enrolls` | `items[]`: three evaluator ids nullable |
| 11 | `GET /provincialOfficers/enrolls/{id}` | three evaluator ids nullable |
| 12 | `GET /provincialOfficers/score` | `items[]`: new `consecutiveYears` |

### Enrollment reads

```ts
{
  // other fields unchanged
  evalDohId: integer | null;     // was integer
  evalMentalId: integer | null;  // was integer
  evalOdpcId: integer | null;    // was integer
}
```

### Finalize

```ts
{
  consecutiveYears: integer | null;  // new
  coverStatus: string;
  grade: "consec-gold" | "gold" | "silver" | "certificate" | "joined" | null;
  message: string /* e.g. "cover finalized" */;
}
```

### Score Reports

```ts
{
  // other fields unchanged
  consecutiveYears?: integer | null;  // new
  grade?: "consec-gold" | "gold" | "silver" | "certificate" | "joined" | null;
}
```
