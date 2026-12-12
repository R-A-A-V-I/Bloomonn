# Platform modules

All 34 modules are in final scope. Roles below are illustrative; access also requires tenant, object, field and purpose checks. Dependencies refer to logical capabilities, not necessarily separate services.

## 01. People & Core HR
- Capabilities: Employee records, directory, custom fields, history, dependents, documents, transfers, promotions.
- Primary roles: HR, employee.
- Dependencies: Organization.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 02. Organization Management
- Capabilities: Legal entities, branches, departments, teams, grades, reporting lines, cost centers.
- Primary roles: HR admin.
- Dependencies: Foundation.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 03. Time & Attendance
- Capabilities: Clock events, biometric integration, geofencing, breaks, overtime, regularization.
- Primary roles: Employee, manager, HR.
- Dependencies: People, shifts.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 04. Leave & Absence
- Capabilities: Accrual, carry-forward, encashment, holidays, compensatory leave, approvals.
- Primary roles: Employee, manager, HR.
- Dependencies: People, policies.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 05. Shift & Roster
- Capabilities: Rotations, schedules, swaps, staffing and conflicts.
- Primary roles: Scheduler, manager.
- Dependencies: People, organization.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 06. Payroll & Compensation
- Capabilities: Salary structures, earnings, deductions, arrears, bonuses, payslips, bank exports, settlements.
- Primary roles: Payroll maker/checker.
- Dependencies: People, time, leave, regional rules.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 07. Employee Benefits
- Capabilities: Insurance, retirement, allowances, loans, enrollment.
- Primary roles: Benefits admin, employee.
- Dependencies: People, payroll.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 08. Expenses & Reimbursements
- Capabilities: Receipts, travel, mileage, advances, claims, finance exports.
- Primary roles: Employee, finance.
- Dependencies: People, workflows.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 09. Recruitment & ATS
- Capabilities: Requisitions, careers, candidates, resume parsing, interviews, assessments, offers.
- Primary roles: Recruiter, hiring manager, candidate.
- Dependencies: Organization.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 10. Onboarding & Offboarding
- Capabilities: Preboarding, documents, signatures, probation, exits, clearance.
- Primary roles: HR, manager, employee.
- Dependencies: People, ATS, assets.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 11. Performance Management
- Capabilities: OKRs, KPIs, reviews, 360 feedback, calibration, PIPs.
- Primary roles: Employee, manager, HR.
- Dependencies: People.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 12. Learning & Development
- Capabilities: Courses, paths, quizzes, certifications, training budgets.
- Primary roles: Learner, trainer.
- Dependencies: People.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 13. Career & Succession
- Capabilities: Skills, competency frameworks, mobility, succession, talent reviews.
- Primary roles: HR, manager.
- Dependencies: Performance, learning.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 14. Employee Engagement
- Capabilities: Pulse surveys, eNPS, anonymous feedback.
- Primary roles: HR, employee.
- Dependencies: People.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 15. Rewards & Recognition
- Capabilities: Peer recognition, milestones, awards, points.
- Primary roles: Employee, HR.
- Dependencies: People.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 16. Employee Self-Service
- Capabilities: Profile, payslips, leave, attendance, documents, requests.
- Primary roles: Employee.
- Dependencies: Core modules.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 17. Manager Self-Service
- Capabilities: Team overview, approvals, performance, insights.
- Primary roles: Manager.
- Dependencies: Core modules.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 18. HR Helpdesk
- Capabilities: Tickets, service catalog, SLAs, escalation, knowledge base.
- Primary roles: Employee, agent.
- Dependencies: People, workflows.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 19. Workplace Communication
- Capabilities: Announcements, feed, events, birthdays, anniversaries.
- Primary roles: Employee, communications admin.
- Dependencies: People.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 20. Asset Management
- Capabilities: Inventory, assignment, maintenance, return.
- Primary roles: Asset admin, employee.
- Dependencies: People.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 21. Timesheets & Projects
- Capabilities: Project hours, billable time, utilization, approvals.
- Primary roles: Employee, project manager.
- Dependencies: People, time.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 22. Employee Relations
- Capabilities: Grievances, confidential cases, investigations, discipline.
- Primary roles: Restricted case worker.
- Dependencies: People, security.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 23. Documents & Policies
- Capabilities: Vault, templates, versioning, acknowledgments, signatures.
- Primary roles: HR, employee.
- Dependencies: Storage, identity.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 24. Workplace Management
- Capabilities: Desks, rooms, visitors, resources.
- Primary roles: Facilities, employee.
- Dependencies: Organization.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 25. Employee Wellbeing
- Capabilities: Voluntary surveys, initiatives, wellness benefits.
- Primary roles: Employee, restricted admin.
- Dependencies: People, privacy.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 26. Compliance Management
- Capabilities: Obligations, calendars, evidence, statutory reports.
- Primary roles: Compliance officer.
- Dependencies: Regional packs.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 27. People Analytics
- Capabilities: Headcount, attrition, absence, retention, diversity.
- Primary roles: Authorized analyst.
- Dependencies: Domain events.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 28. Workforce Planning
- Capabilities: Headcount budgets, capacity, hiring forecasts, scenarios.
- Primary roles: HR, finance.
- Dependencies: Organization, analytics.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 29. Workflow Automation
- Capabilities: Triggers, conditions, actions, approvals.
- Primary roles: Workflow admin.
- Dependencies: Shared workflow service.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 30. Forms & Custom Objects
- Capabilities: Dynamic forms, custom fields, relationships, validation.
- Primary roles: Tenant admin.
- Dependencies: Metadata service.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 31. Contractor Management
- Capabilities: Contracts, consultants, timesheets, payments.
- Primary roles: HR, finance.
- Dependencies: People, timesheets.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 32. Global Workforce
- Capabilities: Countries, currencies, languages, time zones, policies.
- Primary roles: Global HR.
- Dependencies: Regional packs.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 33. Reporting Studio
- Capabilities: Custom reports, calculated fields, schedules, exports.
- Primary roles: Authorized analyst.
- Dependencies: Analytics.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## 34. Integration Marketplace
- Capabilities: Apps, APIs, webhooks, automation connectors.
- Primary roles: Integration admin.
- Dependencies: API gateway.
- Acceptance: authorized users can complete the applicable lifecycle with validation, audit history, accessible UI, error handling and tenant isolation; unauthorized access is rejected.

## Control plane (Bloomonn team only)
Tenant management and onboarding; plans, subscriptions, billing and regional pricing; entitlements and feature flags; usage metering; global configuration; customer support with controlled access; system monitoring; security center; release management; platform analytics. Provisioning is idempotent and resumable; suspension and deletion are separate audited operations.

## Workspaces
Control plane, organization workspace, employee workspace, talent/candidate workspace. Manager views are permission-scoped within the organization workspace.

## AI agents
HR Copilot (policy-grounded answers), Recruitment (candidate evidence and coordination), Payroll (anomaly explanations), Attendance (exceptions), Performance (feedback summaries), Learning (recommendations), Employee Support (requests), People Analytics (authorized queries), Compliance (configured deadlines), Automation (approved workflows). No autonomous adverse employment decisions; no cross-tenant retrieval; cite evidence and record tool actions.

## Packs
Regional: India, US, UK, UAE, Singapore, EU (country-specific rules required). India candidate scope: PF, ESI, TDS, professional tax, gratuity and holidays, subject to legal validation. Industry: IT/software, manufacturing, healthcare, retail, logistics, education. Packs provide versioned policies, templates and configuration, not forks of core services.
