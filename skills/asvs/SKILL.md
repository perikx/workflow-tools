---
name: asvs
description: Review code, design, or config against the OWASP Application Security Verification Standard (ASVS 5.0), or build a feature so that it meets ASVS requirements. Use for security reviews of web apps, APIs, auth, sessions, access control, crypto, file upload, OAuth/OIDC, logging, and when the user says ASVS, OWASP, L1/L2/L3, or "security requirements".
---

# OWASP ASVS 5.0

ASVS is a list of testable security requirements for applications. Each requirement has an ID (for example `6.2.1`) and a level (1, 2, or 3). The full text is in `references/`.

## Step 1: Set the level and scope

1. Ask for the target level if the user did not name one. Default to **L2** for apps with user accounts or personal data. Use **L1** for low-risk apps. Use **L3** only when the user asks for it.
2. A requirement at level N applies to the target level N and to all higher targets. Example: target L2 means check every requirement marked 1 and 2.
3. Choose the chapters that match the code. Do not load all chapters. Read `references/about-and-levels.md` only when the user asks how levels work.

| Chapter | File | Load when the code has |
| --- | --- | --- |
| V1 Encoding and Sanitization | `v1-encoding-and-sanitization.md` | SQL, shell, HTML output, templates, XML, LDAP, regex, deserialization |
| V2 Validation and Business Logic | `v2-validation-and-business-logic.md` | Input validation, workflows, rate and limit rules, anti-automation |
| V3 Web Frontend Security | `v3-web-frontend-security.md` | Browser code, cookies, CSP, headers, CORS, CSRF, DOM, third-party scripts |
| V4 API and Web Service | `v4-api-and-web-service.md` | REST, GraphQL, WebSocket, SOAP endpoints |
| V5 File Handling | `v5-file-handling.md` | Upload, download, file storage, archives |
| V6 Authentication | `v6-authentication.md` | Login, passwords, MFA, recovery, service auth |
| V7 Session Management | `v7-session-management.md` | Sessions, logout, timeouts, reauthentication |
| V8 Authorization | `v8-authorization.md` | Roles, permissions, object access, multi-tenant data |
| V9 Self-contained Tokens | `v9-self-contained-tokens.md` | JWT, signed tokens |
| V10 OAuth and OIDC | `v10-oauth-and-oidc.md` | OAuth or OIDC client, authorization server, resource server |
| V11 Cryptography | `v11-cryptography.md` | Encryption, hashing, keys, random values |
| V12 Secure Communication | `v12-secure-communication.md` | TLS, service-to-service traffic |
| V13 Configuration | `v13-configuration.md` | Secrets, config, dependencies, build and deploy settings, debug modes |
| V14 Data Protection | `v14-data-protection.md` | Sensitive data, caching, logging of data, client-side storage |
| V15 Secure Coding and Architecture | `v15-secure-coding-and-architecture.md` | Dependencies, dangerous functions, race conditions, trust boundaries |
| V16 Logging and Error Handling | `v16-security-logging-and-error-handling.md` | Audit logs, error responses, exception handling |
| V17 WebRTC | `v17-webrtc.md` | WebRTC, TURN, media |

Skip a chapter when the code does not use the feature. State which chapters you skipped and why.

## Step 2: Choose the mode

**Review mode** (the user says review, audit, check):
1. Read the matching chapter files.
2. Read the code. Find the code that implements each requirement. Do not judge from file names alone.
3. Give a verdict for each requirement that applies to the target level.
4. Report the result in the format below.

**Build mode** (the user says implement, add, fulfill):
1. Read the matching chapters before you write code.
2. Write code that meets every requirement at the target level for the feature.
3. Add a short note in the PR or commit text that lists the ASVS IDs the change covers.
4. Do a review-mode pass on your own change before you finish.

## Step 3: Verdicts

Use only these verdicts:

- **Pass**: The code meets the requirement. Cite `file:line` as evidence.
- **Fail**: The code breaks the requirement. Cite `file:line` and explain the attack or risk in one sentence.
- **Partial**: The code meets part of the requirement. Say which part is missing.
- **N/A**: The requirement does not apply. Say why in a few words.
- **Unverified**: You cannot decide from the code. Say what you need (runtime config, infrastructure, docs).

Do not mark Pass without evidence. Many ASVS items need runtime or infrastructure facts (TLS config, headers set by a proxy, secrets storage). Mark these Unverified, not Pass.

## Report format

1. One line: target level, chapters checked, chapters skipped.
2. **Fail and Partial** items first, ordered by risk. For each item: ID, requirement in your own short words, `file:line`, risk, fix.
3. **Unverified** items as a short list with what is needed to verify.
4. A count of Pass and N/A items. Do not list each Pass item unless the user asks.

Keep the output short. Do not copy the full requirement text into the report.

## Rules

- Quote requirement IDs exactly as in the reference files.
- Do not invent requirements. If an issue is real but not in ASVS, say it is outside ASVS.
- For tests of a running system, ASVS also expects a test. Say when a requirement needs a runtime test.
- Use the ASVS version in `references/` (5.0.0). Old 4.0 IDs differ. See `references/from-4.0.md` for the changes from 4.0.

## Source and licence

OWASP Application Security Verification Standard 5.0.0, https://github.com/OWASP/ASVS. Licensed under CC BY-SA 4.0. The files in `references/` are copied from the project without change.
