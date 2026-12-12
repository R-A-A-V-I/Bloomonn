# Security and privacy baseline

## Threat model
Protect against cross-tenant IDOR, privilege escalation, malicious uploads, compromised integrations, insider misuse, payroll fraud, prompt injection, data exfiltration and supply-chain compromise.

## Controls
- OIDC/OAuth2, MFA for privileged users, SAML federation, short-lived sessions, rotation and revocation. SCIM provisioning is a proposed enterprise capability.
- Deny by default; RBAC plus contextual/field authorization. Employees see own permitted data; managers see authorized reporting scope; payroll and confidential case roles are segregated. Enforce maker/checker for payroll and sensitive changes.
- Control-plane support access is time-limited, reason-bound, approved and audited; no unrestricted impersonation. Break-glass access alerts security.
- TLS, encryption at rest, managed keys/secrets, rotation, least-privilege service identities and network segmentation. Validate all inputs; rate-limit; protect against CSRF, SSRF, XSS and injection.
- Quarantine uploads; scan malware; restrict types and size; signed URLs after authorization. Never expose public employee storage.
- Audit actor, tenant, action, target, outcome and correlation ID; redact sensitive values; tamper-resistant retention with restricted access.
- Data minimization, configurable retention, legal holds, export/deletion workflows and residency controls. Biometric/geolocation collection requires necessity and applicable legal review. Anonymous survey reporting must prevent small-group reidentification.
- AI: no training on tenant data by default, vendor retention review, tenant-scoped retrieval, tool allowlists, injection defense, human approval, fairness evaluation; no autonomous hiring/firing/pay decisions.

## Verification gates
Unit and integration authorization tests; cross-tenant tests for APIs, cache, search, jobs, exports and sockets; SAST, dependency and secret scanning, container/IaC scanning, DAST, penetration testing, backup restore and incident exercises. Block release on unresolved critical findings. Document incident ownership, notification obligations and response playbooks.

Compliance targets such as GDPR, India DPDP, SOC 2 or ISO 27001 require applicability assessment and evidence; this document does not establish certification or legal compliance.
