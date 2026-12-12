# Security Specification — Correção & Prova Flash

## 1. Data Invariants
1. **Identity Integrity**: Every `Exam` and `ExamResult` must carry an `ownerId` strictly equal to the authenticated user's `request.auth.uid` on creation, and `ownerId` is immutable on update.
2. **Parent-Child Consistency**: An `ExamResult` under `/exams/{examId}/results/{resultId}` cannot exist without a valid parent `/exams/{examId}` owned by the same `ownerId` (`exists()` + `get()` Master Gate).
3. **Path-Payload Binding**: Document `id` and `examId` fields must match the path variables `{examId}` and `{resultId}` and conform to `^[a-zA-Z0-9_\-]+$` (max 128 chars).
4. **Volumetric & Array Bounds**: Strings have strict `.size()` upper bounds, numbers have range checks (`totalScore` 1..100, `score` 0..1000), and `questions` / `answers` lists are strictly bounded to `1..30` items.
5. **Temporal Integrity**: `createdAt` and `updatedAt` must equal `request.time` on creation, `createdAt` is immutable on update, and `updatedAt` must equal `request.time` on update.
6. **Strict Allowlisted Keys**: Both `create` (`hasAll` + `hasOnly`) and `update` (`affectedKeys().hasOnly(...)`) reject any shadow/ghost fields.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Write**: Creating `/exams/PRV-12345` with `request.auth == null`.
2. **Cross-Owner Exam Read**: User B attempting to `get` `/exams/{userAExam}`.
3. **Identity Spoofing on Exam**: Creating `/exams/PRV-12345` with `ownerId: "attacker_uid" != request.auth.uid`.
4. **Shadow/Ghost Field on Create**: Creating `/exams/PRV-12345` with extra field `isAdmin: true`.
5. **ID Poisoning**: Creating `/exams/invalid$id!` or a 500-char `{examId}`.
6. **Unbounded Array / DoW Attack**: Creating `/exams/PRV-12345` with `questions` of length 31 or 0.
7. **Forged Timestamp**: Creating `/exams/PRV-12345` with client-supplied `createdAt` not equal to `request.time`.
8. **Immutable Field Mutation**: Updating `/exams/PRV-12345` to change `ownerId` or `createdAt`.
9. **Orphaned Result Write**: Creating `/exams/NONEXISTENT/results/res1` where parent exam does not exist.
10. **Cross-Owner Result Hijack**: User B attempting to create/read/list/delete `/exams/{userAExam}/results/{resId}`.
11. **Blanket List Scraping**: Listing `/exams` without filtering `where('ownerId', '==', uid)`.
12. **Type Poisoning on Update**: Updating `/exams/PRV-12345` with `totalScore: "ten"` or `title` > 120 chars.
