# VoxCloud Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Verified Identity Gate**: Every read or write requires an authenticated user with `request.auth.token.email_verified == true`.
2. **No Self-Assigned Privilege Escalation**: A non-admin user creating their `/users/{uid}` profile can only assign `role == 'agent'` and cannot later mutate `role` without Super Admin privileges.
3. **PII Split Isolation**: User emails live exclusively under `/users/{uid}/private/info` and are strictly unreadable by other agents.
4. **Workspace Membership Boundary**: All workspace collections (`contacts`, `conversations`, `messages`, `call_logs`, `templates`, `campaigns`, `flows`, `settings`) enforce `request.auth.uid in resource.data.memberIds || isBootstrappedAdmin()` on `list` queries without expensive `get()` lookups.
5. **Relational Integrity**: A `conversation` requires an existing `contactId`; a `message` requires an existing `conversationId` accessible to the caller.
6. **Strict Timestamp & Immutability Integrity**: `createdAt` and `updatedAt` must equal `request.time`; `createdAt` and `ownerId` are immutable after creation.
7. **Secret Isolation**: Meta Cloud API `Access Token` and `App Secret` are never stored in Firestore `settings`.

## 2. The Dirty Dozen Adversarial Payloads
1. **Unverified Email Admin Spoof**: `email == 'abhishek69924@gmail.com'`, `email_verified == false` -> DENIED.
2. **Self-Role Escalation on Create**: Non-admin creates `/users/{uid}` with `role: 'super_admin'` -> DENIED.
3. **Shadow Field Injection**: Creating a contact with extra field `isAdminBypass: true` -> DENIED (`hasOnly`).
4. **Cross-User PII Read**: Agent B attempts `get` on `/users/agentA/private/info` -> DENIED.
5. **Unbounded List Query Scrape**: Listing `/conversations` without matching `memberIds` -> DENIED.
6. **ID Poisoning**: Creating `/contacts/a...1500_chars...` or invalid symbols `../hack` -> DENIED (`isValidId`).
7. **Orphaned Message Write**: Creating `/messages/msg1` referencing non-existent `conversationId` -> DENIED (`exists`).
8. **Client Timestamp Forgery**: Creating `/messages/msg2` with backdated client `createdAt` != `request.time` -> DENIED.
9. **Immutable Owner Tampering**: Updating `/contacts/c1` changing `ownerId` -> DENIED.
10. **Terminal Call Status Mutation**: Non-admin modifying an already `ended` call log -> DENIED.
11. **Array Flood / Poisoning**: Uploading `tags` with 50 items or non-string element -> DENIED (`size() <= 15`).
12. **Non-Admin Settings Overwrite**: Regular agent modifying `/settings/workspace` -> DENIED.
