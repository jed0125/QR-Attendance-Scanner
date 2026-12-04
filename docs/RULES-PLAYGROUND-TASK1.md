# Rules Playground Test Cases — Task 1 (consentVersion)

These cases are for the Firebase Console → Firestore → Rules Playground.

## Setup
- Simulate an unauthenticated request (no auth) for create operations on `students/{studentId}`.
- Use a valid v4 UUID for the document ID, e.g. `550e8400-e29b-41d4-a716-446655440000`.

---

## Case 1: Valid registration WITHOUT consentVersion (backwards compatible)

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440000`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>"
}
```
**Expected:** ALLOW (existing students without consentVersion stay valid)

---

## Case 2: Valid registration WITH consentVersion

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440001`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440001",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>",
  "consentVersion": "2026-11-v1"
}
```
**Expected:** ALLOW

---

## Case 3: consentVersion is not a string

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440002`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440002",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>",
  "consentVersion": 12345
}
```
**Expected:** DENY (consentVersion must be a string)

---

## Case 4: consentVersion is an empty string

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440003`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440003",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>",
  "consentVersion": ""
}
```
**Expected:** DENY (consentVersion must be at least 1 character)

---

## Case 5: consentVersion is 41 characters

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440004`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440004",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>",
  "consentVersion": "2026-11-v1-2026-11-v1-2026-11-v1-2026-11-v1-X"
}
```
**Expected:** DENY (consentVersion must be at most 40 characters)

---

## Case 6: consentVersion is exactly 40 characters

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440005`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440005",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>",
  "consentVersion": "2026-11-v1-2026-11-v1-2026-11-v1-2026-11-v1"
}
```
**Expected:** ALLOW (exactly 40 characters is allowed)

---

## Case 7: Extra field not in hasOnly list

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440006`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440006",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": false,
  "consent": true,
  "createdAt": "<request.time>",
  "extraField": "not allowed"
}
```
**Expected:** DENY (extraField not in hasOnly list)

---

## Case 8: approved is true (must be false)

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440007`
**Auth:** None (unauthenticated)
**Request data:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440007",
  "studentName": "Alex Example",
  "guardianName": "Pat Example",
  "guardianEmail": "parent@example.com",
  "guardianPhone": "639000000000",
  "gradeSection": "Grade 7 - St. Francis",
  "approved": true,
  "consent": true,
  "createdAt": "<request.time>"
}
```
**Expected:** DENY (approved must be false)

---

## Case 9: Authenticated user tries public create

**Operation:** Create document at `students/550e8400-e29b-41d4-a716-446655440008`
**Auth:** Any authenticated user
**Request data:** Same as Case 1
**Expected:** DENY (request.auth == null fails)
