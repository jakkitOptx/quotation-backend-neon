# Purchase request API

Base URL: `/api/purchase-requests`. All endpoints require `Authorization: Bearer <token>`.

The PDF is a form reference. Identity and approval rules follow the user's request.

## Create

`POST /api/purchase-requests` creates and submits a request (no draft stage).

```json
{
  "managerName": "Manager Fullname",
  "documentDate": "2026-11-25",
  "purchaseReason": "Other",
  "otherReason": "Equipment for a new employee",
  "assetCode": "",
  "urgency": "High",
  "requiredDate": "2026-12-01",
  "items": [
    { "quantity": 1, "description": "Laptop", "unitPrice": 30000, "note": "" }
  ]
}
```

Reasons: `Lost` (สูญหาย), `Damaged` (ชำรุด), `OutOfStock` (ขาดสต็อก), `Other` (อื่นๆ).
`Other` requires nonblank `otherReason`. Urgency: `High`, `Medium`, `Low`.
At least one item with positive quantity and description is required. Unit price is optional; if supplied it must be nonnegative. `assetCode` is optional as indicated in the form.

The server snapshots the authenticated creator's first/last name, position and department; client-supplied identity, status and approval steps are ignored.
The frontend sends `managerName` as a display label using its existing department-specific mapping. An empty name returns 400 when the flow has a supervisor (`manager`) step. The backend does not look up this name or either fixed name in User records when creating a request. The creator must have a configured, nonempty QT `ApproveFlow` with valid approver usernames/emails and levels. NEONWORKS creation also requires the `natorn@neonworks.co.th` account to exist.

Approval order:

OPTX:

1. All steps from the creator's QT flow, sorted by level, each reset to `Pending`. Assignees are the `approver` usernames/emails in that flow, not the names printed on the form.
2. An appended admin step as described below.

NEONWORKS (always three steps at most):

1. `manager` (หัวหน้างาน): the QT step with the level just before `natorn@neonworks.co.th` in the creator's flow. If Natorn is not in the flow, the last (highest-level) QT step is used. If Natorn is the first step, this step is omitted. Other QT steps are not used.
2. `approver`: always `natorn@neonworks.co.th`, bound to that account's `userId` (looked up by username when the request is created; 400 if the account does not exist). `level` is Natorn's QT level when he is in the flow.
3. `admin`: Sureerat, bound by `userId` as described below.

Example: level 4 team leads whose QT flow is Natorn (lv5) → lv6 get `approver` (Natorn) → `admin`; the lv6 step is not used.

Creator self-sign (both companies): any `manager`/`approver` step assigned to the creator is set to `Approved` on create and on resubmit, with `actedBy` = creator, `actedAt` = submit time, `autoSigned: true` and `reason: "Signed by creator on submit"`. So when Natorn opens a request his step is already signed and it goes straight to admin (request `status` starts as `Approved`). The `admin` step is never self-signed. Self-signed steps do not count as approval having started, so the creator can still edit/cancel until someone else acts.

`managerName` is required only when the flow has a `manager` step; otherwise it may be empty or omitted and is saved as `""` (print "-" on the PDF).

`documentNo` is the running document number for the PDF, `SR-yyyy-###` (e.g. `SR-2026-001`). The server assigns it on create from an atomic counter (`documentcounters` collection, one row per year such as `SR-2026`); `yyyy` is the AD year of `documentDate` in Asia/Bangkok and the number restarts at 001 each year. It cannot be set by the client and does not change on edit, resubmit or cancel. Numbers are not reused, so a failed save after numbering or a cancelled request leaves a gap. Requests created before this field existed get numbers from `node scripts/backfillPurchaseRequestDocumentNo.js --apply` (dry run without `--apply`).

Response fields for printing: `preparedBy`, `managerName`, `finalApproverName`, `adminName`. These labels do not override QT approver assignment. `approvalSteps` may have more than three entries depending on the QT flow. Its `name` is the flow email for QT steps; the admin name is uppercase. QT steps contain `approver` and `level`; `userId` is optional and is retained for old records. Changes to flow configuration do not rewrite existing requests.

Company is read from the authenticated creator, not the request body. `OPTX`/`OPTXFI` map to `OPTX`; `NEON`/`NEONWORKS` map to `NEONWORKS` (case-insensitive). For older accounts without a recognized company, an `@optx.` or `@optxfi.` username domain selects OPTX; otherwise NEONWORKS. The resolved `company` is saved on new requests.

| Company | `finalApproverName` | `adminName` | Admin authorization |
| --- | --- | --- | --- |
| NEONWORKS | NATORN MANEEKORN | SUREERAT JANHOM | Authenticated user `_id` equals `PURCHASE_REQUEST_ADMIN_USER_ID` (stored as the admin step's `userId`) |
| OPTX | CHAWACHAI WICHAIDIT | CHAWACHAI WICHAIDIT | Same username/email as the creator's QT level 5 approver |

OPTX flow must have exactly one level 5 entry (Chawachai's existing QT assignment); otherwise creation returns 400. NEONWORKS requires env `PURCHASE_REQUEST_ADMIN_USER_ID` set to Sureerat's User `_id`; if it is missing, invalid, or the account does not exist, creation returns 400. Names are never used for authorization because users can edit their own first/last name. Legacy NEONWORKS records whose admin step has `identityName: "sureerat janhom"` are authorized and readable only by that configured account ID. No fixed-name account lookup is performed. For OPTX, Chawachai approves the final QT step and then approves the admin step separately; the first action leaves status `Approved`, and the admin action sets `Completed`. Existing documents retain the assignments captured when created.

To show approval buttons, find the first `Pending` step while the document is not `Rejected` or `Completed`. For QT steps compare `approver` with the signed-in user's username/email (case-insensitive). For steps with `userId` (NEONWORKS admin and older records) compare it with the signed-in user's `_id`. For legacy steps with only `identityName`, only the configured NEONWORKS admin account may act. The server enforces the same rules; client-supplied actor names/emails do not grant permission.

## Read

- `GET /api/purchase-requests?page=1&limit=20`: `{items,total,page,limit}`, max 100 per page.
- `GET /api/purchase-requests/:id`: full document including approval steps and timestamps.

Only the creator, assigned QT flow accounts, and the company-specific admin account may read a request. Other users receive 404 for individual documents.

## Edit / resubmit

`PATCH /api/purchase-requests/:id`

Only the creator may edit (others get 403; non-participants get 404). Allowed when nobody has acted yet (status `Pending` and every step `Pending`) or when the request is `Rejected`; otherwise 409.
Send any subset of `managerName`, `documentDate`, `purchaseReason`, `otherReason`, `assetCode`, `urgency`, `requiredDate`, `items` (`items` replaces the whole list). Other fields such as status, approval steps and creator are ignored. Same validation as create; an empty body returns 400.

Editing a `Rejected` request resubmits it: each rejected step is copied to `rejectionHistory` (`role`, `approver`, `name`, `reason`, `actedAt`, `actedBy`), all approval steps reset to `Pending`, status becomes `Pending`, `resubmittedAt` is set, and approval restarts from the first step with the same assignees captured at creation.

## Cancel (delete)

`DELETE /api/purchase-requests/:id`

Soft delete: sets status `Cancelled` and `cancelledAt`; the document is kept and still appears in lists. Same permission and state rules as edit (creator only; untouched or `Rejected`). A cancelled request cannot be approved, edited or cancelled again (409).

## Act

`PATCH /api/purchase-requests/:id/approval`

Manager/final approver: `{"status":"Approved"}` or `{"status":"Rejected","reason":"Over budget"}`.
Only the current pending assignee can act. Rejection requires a reason and closes the request. Intermediate QT approvals keep status `Pending`; the last QT flow approval sets status `Approved`. Each action records `actedAt`, `actedBy` (authenticated username/email), and `reason`.

Admin after final QT approval: `{"status":"Approved"}`. This records the admin signature timestamp and sets the document status to `Completed`, with step status `Approved`. No delivery date is required. An optional `expectedDeliveryDate` may be included; if supplied, it must be a valid date. The previous `{"status":"Completed","expectedDeliveryDate":"2026-12-01"}` payload remains accepted. Admin may also reject with a nonblank reason.

400: invalid data or missing/invalid QT flow; 401/403: authentication or action denied; 404: missing/inaccessible request; 409: concurrent modification or request already closed. Creation no longer returns 409 for missing/duplicate display-name accounts.
Concurrent approval writes use Mongoose optimistic concurrency; reload after 409.

This module reuses the requester's QT flow configuration and has its own purchase-request approval records. QT approval endpoints remain specific to quotations; PDF export is done by the frontend.

## Notifications

Same channels as QT approvals: a bell `Notification` (`module: "purchase_request"`, `entityId` = request `_id`, `link: "/purchase-requests/:id"`), a socket push to room `neonworks:<email>` / `optx:<email>`, and email.

| When | Recipient | Event | Email |
| --- | --- | --- | --- |
| Create, or edit of a `Rejected` request (resubmit) | Current approver (first `Pending` step) | `request_pending` | Yes |
| Approve with a next step | Next approver | `request_pending` | Yes |
| Admin completes | Creator | `request_completed` | No |
| Reject | Creator, with the reason | `request_rejected` | No |
| Cancel | Nobody; open `request_pending` bells for the request are marked read | | |

After acting, the actor's own `request_pending` bell for that request is marked read. Recipients are the step `approver` email; steps bound by `userId` (Natorn, NEONWORKS admin) use that account's `username`. Email links use `FRONTEND_URL_NEON` / `FRONTEND_URL_OPTX` by the request `company`. Notification, socket or SMTP failures are logged and never fail the API call.

Verification: `node --test tests/purchase-request.js tests/purchase-request-notification.js tests/document-number.js`.
